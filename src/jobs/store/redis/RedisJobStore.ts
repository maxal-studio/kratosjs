/**
 * The Redis job store (`jobs({ driver: { driver: 'redis', url } })`), on `@redis/client` (an
 * optional peer, loaded only by this driver). Same behaviour as the database store: every state
 * change is one Lua script (see `scripts.ts`), so claims, leases, tries, unique keys and
 * schedules hold across any number of processes.
 *
 * Differences, documented in the guide: lists sort by creation time only and search scans the
 * newest 10,000 jobs; jobs dispatched inside a database transaction go through the outbox table.
 */
import { createHash } from 'node:crypto';
import { newClaimToken } from '../../ids.js';
import { storableText } from '../../text.js';
import type { ClaimedJob, JobRecord, JobState, NewJob } from '../../types.js';
import { JOB_STATES } from '../../types.js';
import type {
	Fenced,
	HeartbeatResult,
	JobListFilter,
	JobListPage,
	JobStore,
	PrunePolicy,
	ReapedJob,
	StoredSchedule,
	WorkerInfo,
} from '../JobStore.js';
import * as S from './scripts.js';

/** What the store needs of a Redis client (`@redis/client`'s `createClient()`). */
export interface RedisCommander {
	sendCommand<T = unknown>(args: ReadonlyArray<string>): Promise<T>;
	close?(): Promise<void>;
	quit?(): Promise<unknown>;
}

const SCAN_LIMIT = 10_000;
const PRUNE_BATCH = 500;
const PRUNE_MAX_BATCHES = 20;
/** Rounds of 1000 delayed jobs made ready before a claim takes jobs anyway. */
const CLAIM_MAX_ROUNDS = 100;

type Meta = Omit<
	JobRecord,
	'data' | 'runAt' | 'createdAt' | 'startedAt' | 'finishedAt' | 'leaseUntil' | 'uniqueUntil' | 'giveUpAt'
> & {
	runAt: number;
	createdAt: number;
	startedAt: number | null;
	finishedAt: number | null;
	leaseUntil: number | null;
	uniqueUntil: number | null;
	giveUpAt: number | null;
};

const ms = (d: Date | null | undefined) => (d ? d.getTime() : null);
const dt = (n: number | null | undefined) => (n === null || n === undefined ? null : new Date(Number(n)));

function newMeta(job: NewJob): Meta {
	return {
		id: job.id,
		name: job.name,
		queue: job.queue,
		state: 'queued',
		priority: job.priority,
		attempts: 0,
		maxAttempts: job.maxAttempts,
		releases: 0,
		runAt: job.runAt.getTime(),
		createdAt: job.createdAt.getTime(),
		startedAt: null,
		finishedAt: null,
		leaseUntil: null,
		workerId: null,
		uniqueKey: job.uniqueKey,
		uniqueUntil: ms(job.uniqueUntil),
		uniqueWhile: job.uniqueWhile,
		cancelRequested: false,
		locale: job.locale,
		schedule: job.schedule,
		errorName: null,
		errorMessage: null,
		giveUpAt: ms(job.giveUpAt),
		description: job.description ?? null,
	};
}

function toRecord(m: string, d: string | null): JobRecord {
	const meta = JSON.parse(m) as Partial<Meta>;
	const nul = <T>(x: T | undefined) => (x === undefined ? null : x);
	return {
		id: meta.id!,
		name: meta.name!,
		queue: meta.queue!,
		state: meta.state as JobState,
		data: d === null || d === undefined ? null : JSON.parse(d),
		priority: Number(meta.priority ?? 0),
		attempts: Number(meta.attempts ?? 0),
		maxAttempts: Number(meta.maxAttempts ?? 1),
		releases: Number(meta.releases ?? 0),
		runAt: dt(meta.runAt)!,
		createdAt: dt(meta.createdAt)!,
		startedAt: dt(meta.startedAt),
		finishedAt: dt(meta.finishedAt),
		leaseUntil: dt(meta.leaseUntil),
		workerId: nul(meta.workerId),
		uniqueKey: nul(meta.uniqueKey),
		uniqueUntil: dt(meta.uniqueUntil),
		uniqueWhile: nul(meta.uniqueWhile),
		cancelRequested: meta.cancelRequested === true,
		locale: nul(meta.locale),
		schedule: nul(meta.schedule),
		errorName: nul(meta.errorName),
		errorMessage: nul(meta.errorMessage),
		giveUpAt: dt(meta.giveUpAt),
		description: nul(meta.description),
	};
}

function dataJson(data: unknown): string {
	return JSON.stringify(data === undefined ? null : data);
}

function sha1(text: string): string {
	return createHash('sha1').update(text).digest('hex');
}

export class RedisJobStore implements JobStore {
	readonly driver = 'redis' as const;
	private readonly base: string;
	private readonly shas = new Map<string, string>();
	private readonly pruneBatch: number;

	constructor(
		private readonly client: RedisCommander,
		options: { prefix?: string; /** @internal tests */ pruneBatch?: number } = {},
	) {
		const prefix = options.prefix ?? 'kratos:jobs';
		this.pruneBatch = options.pruneBatch ?? PRUNE_BATCH;
		if (/[{}]/.test(prefix)) throw new Error('[kratosjs] jobs redis prefix must not contain { or }');
		this.base = `{${prefix}}`;
	}

	/** Run a script by its SHA (loaded on first NOSCRIPT). */
	private async run<T>(script: string, args: Array<string | number>): Promise<T> {
		let sha = this.shas.get(script);
		if (!sha) this.shas.set(script, (sha = sha1(script)));
		const argv = [this.base, ...args.map(String)];
		try {
			return await this.client.sendCommand<T>(['EVALSHA', sha, '1', this.base, ...argv]);
		} catch (error) {
			if (!String((error as Error)?.message ?? error).includes('NOSCRIPT')) throw error;
			return this.client.sendCommand<T>(['EVAL', script, '1', this.base, ...argv]);
		}
	}

	private cmd<T>(...args: Array<string | number>): Promise<T> {
		return this.client.sendCommand<T>(args.map(String));
	}

	async now(): Promise<number> {
		const [sec, usec] = await this.cmd<[string, string]>('TIME');
		return Number(sec) * 1000 + Math.floor(Number(usec) / 1000);
	}

	async close(): Promise<void> {
		if (this.client.close) await this.client.close();
		else await this.client.quit?.();
	}

	/** Enqueue; `seen`: an outbox job (enqueued at most once, even after it was pruned). */
	async enqueue(job: NewJob, now: number, options: { em?: unknown; seen?: boolean } = {}) {
		const [id, duplicate] = await this.run<[string, number]>(S.ENQUEUE, [
			now,
			options.seen ? '1' : '0',
			// Lua decodes this, and refuses half a surrogate pair
			JSON.stringify(newMeta(job), (_key, value) => (typeof value === 'string' ? storableText(value) : value)),
			dataJson(job.data),
		]);
		return { id, duplicate: Number(duplicate) === 1 };
	}

	async claim(
		workerId: string,
		queues: readonly string[],
		limit: number,
		now: number,
		leaseMs: number,
		token = newClaimToken(),
	): Promise<ClaimedJob[]> {
		if (limit < 1 || queues.length === 0) return [];
		for (let round = 0; ; round++) {
			const force = round >= CLAIM_MAX_ROUNDS;
			const [more, rows] = await this.run<[number, Array<[string, string, string]>]>(S.CLAIM, [
				now,
				limit,
				leaseMs,
				workerId,
				token,
				force ? '1' : '0',
				queues.length,
				...queues,
			]);
			if (Number(more) === 1) continue;
			return (rows ?? []).map(([m, d, t]) => ({ ...toRecord(m, d), claimToken: t }));
		}
	}

	async unclaim(workerId: string, token: string, now: number): Promise<number> {
		return Number(await this.run<number>(S.UNCLAIM, [now, workerId, token]));
	}

	async reap(now: number, retryDelay: (job: JobRecord) => number): Promise<ReapedJob[]> {
		const expired = await this.run<Array<[string, string, string]>>(S.EXPIRED, [now, 50]);
		const reaped: ReapedJob[] = [];
		for (const [m, d, token] of expired ?? []) {
			const job = toRecord(m, d);
			const result = await this.run<[string, string] | null>(S.REAP_ONE, [now, job.id, token, retryDelay(job)]);
			if (!result) continue;
			reaped.push({ job: toRecord(result[1], d), outcome: result[0] as ReapedJob['outcome'] });
		}
		return reaped;
	}

	async heartbeat(
		workerId: string,
		claims: ReadonlyArray<{ id: string; token: string }>,
		now: number,
		leaseMs: number,
	): Promise<Map<string, HeartbeatResult>> {
		const result = new Map<string, HeartbeatResult>();
		if (claims.length === 0) return result;
		const replies = await this.run<Array<[number, number]>>(S.HEARTBEAT, [
			now,
			leaseMs,
			workerId,
			claims.length,
			...claims.flatMap(c => [c.id, c.token]),
		]);
		claims.forEach((c, i) => {
			const [held, cancel] = replies[i] ?? [0, 0];
			result.set(c.id, { held: Number(held) === 1, cancelRequested: Number(cancel) === 1 });
		});
		return result;
	}

	private async settle(
		id: string,
		token: string,
		now: number,
		kind: string,
		...rest: Array<string | number>
	): Promise<Fenced> {
		return Number(await this.run<number>(S.SETTLE, [now, id, token, kind, ...rest])) === 1;
	}

	complete(id: string, token: string, now: number): Promise<Fenced> {
		return this.settle(id, token, now, 'complete');
	}

	fail(
		id: string,
		token: string,
		now: number,
		error: { name: string; message: string },
		retryAt: number | null,
	): Promise<Fenced> {
		return this.settle(id, token, now, 'fail', error.name, error.message, retryAt === null ? '' : retryAt);
	}

	release(
		id: string,
		token: string,
		now: number,
		runAt: number,
		refund: boolean,
		countRelease: boolean,
	): Promise<Fenced> {
		return this.settle(id, token, now, 'release', runAt, refund ? '1' : '0', countRelease ? '1' : '0');
	}

	finishCancelled(id: string, token: string, now: number): Promise<Fenced> {
		return this.settle(id, token, now, 'cancelled');
	}

	async cancel(id: string, now: number): Promise<JobState | null> {
		return ((await this.run<string | null>(S.CANCEL, [now, id])) as JobState | null) ?? null;
	}

	async retry(id: string, now: number): Promise<boolean> {
		return Number(await this.run<number>(S.RETRY, [now, id])) === 1;
	}

	async get(id: string): Promise<JobRecord | null> {
		const [m, d] = await this.cmd<[string | null, string | null]>('HMGET', `${this.base}:j:${id}`, 'm', 'd');
		return m ? toRecord(m, d) : null;
	}

	private async load(ids: string[]): Promise<JobRecord[]> {
		const rows = await Promise.all(
			ids.map(id => this.cmd<[string | null, string | null]>('HMGET', `${this.base}:j:${id}`, 'm', 'd')),
		);
		return rows.filter(([m]) => m).map(([m, d]) => toRecord(m!, d));
	}

	/**
	 * Lists sort by creation time (`sort` is ignored); with a name, queue, schedule or search
	 * filter the newest 10,000 jobs of the state are scanned.
	 */
	async list(filter: JobListFilter, page: JobListPage): Promise<{ jobs: JobRecord[]; total: number }> {
		const key = `${this.base}:s:${filter.state ?? 'all'}`;
		const desc = (page.direction ?? 'desc') === 'desc';
		const range = (start: number, stop: number) =>
			this.cmd<string[]>('ZRANGE', key, start, stop, ...(desc ? ['REV'] : []));
		const filtered = filter.name || filter.queue || filter.schedule || filter.search;
		if (!filtered) {
			const [ids, total] = await Promise.all([
				range(page.offset, page.offset + page.limit - 1),
				this.cmd<number>('ZCARD', key),
			]);
			return { jobs: await this.load(ids), total: Number(total) };
		}
		const search = filter.search?.toLowerCase();
		const matches: JobRecord[] = [];
		for (let start = 0; start < SCAN_LIMIT; start += 500) {
			const ids = await range(start, start + 499);
			for (const job of await this.load(ids)) {
				if (
					(!filter.name || job.name === filter.name) &&
					(!filter.queue || job.queue === filter.queue) &&
					(!filter.schedule || job.schedule === filter.schedule) &&
					(!search || job.name.toLowerCase().includes(search))
				) {
					matches.push(job);
				}
			}
			if (ids.length < 500) break;
		}
		return { jobs: matches.slice(page.offset, page.offset + page.limit), total: matches.length };
	}

	async counts(): Promise<Record<JobState, number>> {
		const values = await Promise.all(JOB_STATES.map(state => this.cmd<number>('ZCARD', `${this.base}:s:${state}`)));
		return Object.fromEntries(JOB_STATES.map((state, i) => [state, Number(values[i])])) as Record<JobState, number>;
	}

	async scheduleActive(schedule: string): Promise<boolean> {
		return Number(await this.run<number>(S.SCHEDULE_ACTIVE, [schedule])) > 0;
	}

	async syncSchedules(
		schedules: Array<{ name: string; job: string; spec: string; nextRunAt: number }>,
		now: number,
		options: { onlyMissing?: boolean } = {},
	): Promise<void> {
		if (schedules.length === 0) return;
		await this.run(S.SYNC_SCHEDULES, [
			now,
			schedules.length,
			options.onlyMissing ? '1' : '0',
			...schedules.flatMap(s => [s.name, s.job, s.spec, s.nextRunAt]),
		]);
	}

	async listSchedules(): Promise<StoredSchedule[]> {
		const values = await this.cmd<string[]>('HVALS', `${this.base}:sched`);
		return values
			.map(raw => {
				const s = JSON.parse(raw);
				return {
					name: s.name,
					job: s.job,
					spec: s.spec,
					nextRunAt: Number(s.nextRunAt),
					lastRunAt: s.lastRunAt === null || s.lastRunAt === undefined ? null : Number(s.lastRunAt),
					lastJobId: s.lastJobId ?? null,
					paused: s.paused === true,
					version: Number(s.version),
				};
			})
			.sort((a, b) => (a.name < b.name ? -1 : 1));
	}

	async dueSchedules(now: number): Promise<StoredSchedule[]> {
		return (await this.listSchedules()).filter(s => !s.paused && s.nextRunAt <= now);
	}

	async fireSchedule(name: string, version: number, spec: string, next: number, job: NewJob | null, now: number) {
		const [fired, jobId] = await this.run<[number, string | null]>(S.FIRE_SCHEDULE, [
			now,
			name,
			version,
			spec,
			next,
			job ? JSON.stringify(newMeta(job)) : '',
			job ? dataJson(job.data) : '',
		]);
		return { fired: Number(fired) === 1, jobId: jobId || null };
	}

	async setSchedulePaused(name: string, paused: boolean, now: number): Promise<boolean> {
		return Number(await this.run<number>(S.SCHEDULE_UPDATE, [now, name, paused ? 'pause' : 'resume'])) === 1;
	}

	async runScheduleNow(name: string, now: number): Promise<boolean> {
		return Number(await this.run<number>(S.SCHEDULE_UPDATE, [now, name, 'now'])) === 1;
	}

	async touchWorker(worker: WorkerInfo): Promise<void> {
		await this.run(S.TOUCH_WORKER, [worker.id, JSON.stringify(worker)]);
	}

	async removeWorker(id: string): Promise<void> {
		await this.cmd('HDEL', `${this.base}:workers`, id);
	}

	async listWorkers(): Promise<WorkerInfo[]> {
		const values = await this.cmd<string[]>('HVALS', `${this.base}:workers`);
		return values.map(raw => JSON.parse(raw) as WorkerInfo).sort((a, b) => a.startedAt - b.startedAt);
	}

	async prune(policy: PrunePolicy, now: number): Promise<number> {
		let removed = 0;
		for (const state of ['completed', 'cancelled', 'failed'] as const) {
			// Kept entries (open unique windows) stay at the front: skip past them, or they would
			// stop every later batch
			let skip = 0;
			for (let batch = 0; batch < PRUNE_MAX_BATCHES; batch++) {
				const [gone, scanned, kept] = await this.run<[number, number, number]>(S.PRUNE, [
					now,
					state,
					now - policy[state],
					this.pruneBatch,
					skip,
				]);
				removed += Number(gone);
				skip += Number(kept);
				if (Number(scanned) < this.pruneBatch) break;
			}
		}
		for (const worker of await this.listWorkers()) {
			if (worker.lastSeenAt <= now - policy.workers) await this.removeWorker(worker.id);
		}
		return removed;
	}
}
