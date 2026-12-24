/**
 * The database driver's store: the app's SQL database through MikroORM (PostgreSQL, MySQL 8,
 * MariaDB 10.6+, SQLite). Every state change is one conditional `update` that checks the state
 * it expects, so two processes can never both win: a claim counts only when its update changed
 * the row, and every later write of a claim names its claim token (fencing).
 *
 * PostgreSQL and SQLite claim in one `update … returning` statement (PostgreSQL picks with
 * `for update skip locked`, so workers don't queue behind each other's rows; SQLite has one
 * writer at a time). MySQL and MariaDB pick with `for update skip locked` in a READ COMMITTED
 * transaction, then update with the claim token and read the claimed rows back by it.
 */
import type { MikroORM } from '@mikro-orm/core';
import { sqlDialect, type SqlDialect } from '../../../orm/sqlSchema.js';
import { newClaimToken } from '../../ids.js';
import type { ClaimedJob, JobRecord, JobState, NewJob } from '../../types.js';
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

const PRUNE_BATCH = 500;
const PRUNE_MAX_BATCHES = 20;
/** Unique keys held by a window: kept when the job finishes (they expire by time). */
/**
 * Back to queued, unless a cancel was asked for meanwhile: then cancelled (its key freed unless it
 * holds a window). Takes `now` (for finished_at) as its one parameter. No assignment reads `state`,
 * so MySQL's left-to-right SET is safe.
 */
const CANCEL_WINS =
	"state = case when cancel_requested = 1 then 'cancelled' else 'queued' end, " +
	'finished_at = case when cancel_requested = 1 then ? else finished_at end, ' +
	"unique_key = case when cancel_requested = 1 and (unique_while is null or unique_while <> 'window') then null else unique_key end, ";
const KEEP_WINDOW_KEY = `unique_key = case when unique_while = 'window' then unique_key else null end`;

type Em = any;

function num(value: unknown): number {
	return typeof value === 'number' ? value : Number(value);
}

function date(value: unknown): Date | null {
	return value === null || value === undefined ? null : new Date(num(value));
}

function rowToRecord(row: Record<string, any>): JobRecord {
	return {
		id: row.id,
		name: row.name,
		queue: row.queue,
		state: row.state,
		data: row.data === null || row.data === undefined ? null : JSON.parse(row.data),
		priority: num(row.priority),
		attempts: num(row.attempts),
		maxAttempts: num(row.max_attempts),
		releases: num(row.releases),
		runAt: date(row.run_at)!,
		createdAt: date(row.created_at)!,
		startedAt: date(row.started_at),
		finishedAt: date(row.finished_at),
		leaseUntil: date(row.lease_until),
		workerId: row.worker_id ?? null,
		uniqueKey: row.unique_key ?? null,
		uniqueUntil: date(row.unique_until),
		uniqueWhile: row.unique_while ?? null,
		cancelRequested: num(row.cancel_requested) === 1,
		locale: row.locale ?? null,
		schedule: row.schedule ?? null,
		errorName: row.error_name ?? null,
		errorMessage: row.error_message ?? null,
		giveUpAt: date(row.give_up_at),
		description: row.description ?? null,
	};
}

function scheduleRow(row: Record<string, any>): StoredSchedule {
	return {
		name: row.name,
		job: row.job,
		spec: row.spec,
		nextRunAt: num(row.next_run_at),
		lastRunAt: row.last_run_at === null ? null : num(row.last_run_at),
		lastJobId: row.last_job_id ?? null,
		paused: num(row.paused) === 1,
		version: num(row.version),
	};
}

const LOST_MESSAGE = 'The worker running this job stopped before it finished.';

function affected(result: any): number {
	return num(result?.affectedRows ?? 0);
}

export class SqlJobStore implements JobStore {
	readonly driver = 'database' as const;
	private dialectCache?: SqlDialect;
	private skipLocked = true;

	constructor(private readonly getOrm: () => MikroORM) {}

	private em(): Em {
		return this.getOrm().em.fork({ clear: true, useContext: false });
	}

	private get dialect(): SqlDialect {
		this.dialectCache ??= sqlDialect(this.getOrm().em.getPlatform());
		return this.dialectCache;
	}

	private placeholders(count: number): string {
		return new Array(count).fill('?').join(', ');
	}

	private lockClause(): string {
		return this.dialect !== 'sqlite' && this.skipLocked ? ' for update skip locked' : '';
	}

	private async selectLocked(em: Em, sql: string, params: unknown[]): Promise<any[]> {
		try {
			return await em.execute(sql + this.lockClause(), params);
		} catch (error) {
			// MySQL before 8.0.1 and MariaDB before 10.6 have no SKIP LOCKED: the conditional
			// updates still let one worker win each job, only with more contention
			if (this.skipLocked && /skip|syntax/i.test(String((error as Error)?.message))) {
				this.skipLocked = false;
				return em.execute(sql, params);
			}
			throw error;
		}
	}

	async now(): Promise<number> {
		const em = this.em();
		const sql =
			this.dialect === 'postgresql'
				? `select (extract(epoch from clock_timestamp()) * 1000)::bigint as now`
				: this.dialect === 'mysql'
					? // UTC wall time to epoch without the session time zone (unix_timestamp(now()) repeats an hour at DST fall-back)
						`select timestampdiff(microsecond, '1970-01-01 00:00:00', utc_timestamp(6)) div 1000 as now`
					: `select cast((julianday('now') - 2440587.5) * 86400000 as integer) as now`;
		const row = await em.execute(sql, [], 'get');
		return num(row.now);
	}

	async close(): Promise<void> {}

	// --- dispatch ---------------------------------------------------------------------

	private insertSql(): string {
		const columns = [
			'id',
			'name',
			'queue',
			'state',
			'data',
			'description',
			'priority',
			'attempts',
			'max_attempts',
			'releases',
			'run_at',
			'created_at',
			'unique_key',
			'unique_until',
			'unique_while',
			'cancel_requested',
			'locale',
			'schedule',
			'give_up_at',
		];
		const insert = `insert into kratos_jobs (${columns.join(', ')}) values (${this.placeholders(columns.length)})`;
		// A held unique key adds nothing and never aborts the caller's transaction
		return this.dialect === 'mysql'
			? `${insert} on duplicate key update id = id`
			: `${insert} on conflict do nothing`;
	}

	private insertParams(job: NewJob): unknown[] {
		return [
			job.id,
			job.name,
			job.queue,
			'queued',
			JSON.stringify(job.data ?? null),
			job.description ?? null,
			job.priority,
			0,
			job.maxAttempts,
			0,
			job.runAt.getTime(),
			job.createdAt.getTime(),
			job.uniqueKey,
			job.uniqueUntil?.getTime() ?? null,
			job.uniqueWhile,
			0,
			job.locale,
			job.schedule,
			job.giveUpAt?.getTime() ?? null,
		];
	}

	async enqueue(
		job: NewJob,
		now: number,
		options: { em?: unknown } = {},
	): Promise<{ id: string; duplicate: boolean }> {
		const em: Em = options.em ?? this.em();
		for (let attempt = 0; attempt < 5; attempt++) {
			const result = await em.execute(this.insertSql(), this.insertParams(job), 'run');
			// MySQL counts the matched row of `on duplicate key update` too: read our own id back
			const inserted =
				this.dialect === 'mysql'
					? !!(await em.execute('select id from kratos_jobs where id = ?', [job.id], 'get'))
					: affected(result) === 1;
			if (inserted) return { id: job.id, duplicate: false };
			if (!job.uniqueKey) throw new Error(`[kratosjs] Job ${job.id} could not be stored (id already taken)`);
			// A locking read sees the holder even when it committed after this transaction began
			const holder = await em.execute(
				`select id, unique_until from kratos_jobs where unique_key = ?${this.dialect === 'mysql' ? ' lock in share mode' : ''}`,
				[job.uniqueKey],
				'get',
			);
			if (!holder) continue; // released in between: insert again
			if (holder.unique_until !== null && num(holder.unique_until) <= now) {
				// A time window that ended: free the key, then insert again
				await em.execute(
					'update kratos_jobs set unique_key = null where id = ? and unique_until is not null and unique_until <= ?',
					[holder.id, now],
					'run',
				);
				continue;
			}
			return { id: holder.id, duplicate: true };
		}
		throw new Error(`[kratosjs] Job ${job.name}: its unique key kept changing hands; try again`);
	}

	// --- claiming ---------------------------------------------------------------------

	async claim(
		workerId: string,
		queues: readonly string[],
		limit: number,
		now: number,
		leaseMs: number,
		token = newClaimToken(),
	): Promise<ClaimedJob[]> {
		if (queues.length === 0 || limit < 1) return [];
		const inQueues = `queue in (${this.placeholders(queues.length)})`;
		const pick =
			`select id from kratos_jobs where state = 'queued' and run_at <= ? and ${inQueues} ` +
			`order by priority desc, run_at asc, id asc limit ?`;
		const set =
			`state = 'running', attempts = attempts + 1, claim_token = ?, worker_id = ?, started_at = ?, lease_until = ?, ` +
			`unique_key = case when unique_while = 'queued' then null else unique_key end`;
		const setParams = [token, workerId, now, now + leaseMs];
		let rows: any[];
		if (this.dialect === 'mysql') {
			rows = await this.em().transactional(
				async (tx: Em) => {
					const ids = (await this.selectLocked(tx, pick, [now, ...queues, limit])).map((r: any) => r.id);
					if (ids.length === 0) return [];
					await tx.execute(
						`update kratos_jobs set ${set} where id in (${this.placeholders(ids.length)}) and state = 'queued' and run_at <= ?`,
						[...setParams, ...ids, now],
						'run',
					);
					return tx.execute('select * from kratos_jobs where claim_token = ?', [token]);
				},
				{ isolationLevel: 'read committed' },
			);
		} else if (this.dialect === 'postgresql') {
			// A materialized CTE: an `in (select … limit n for update skip locked)` subquery can run
			// more than once and claim more than n rows
			rows = await this.em().execute(
				`with picked as materialized (${pick} for update skip locked) ` +
					`update kratos_jobs set ${set} from picked where kratos_jobs.id = picked.id returning kratos_jobs.*`,
				[now, ...queues, limit, ...setParams],
			);
		} else {
			// SQLite: one writer at a time, so one statement claims atomically
			rows = await this.em().execute(
				`update kratos_jobs set ${set} where id in (${pick}) and state = 'queued' and run_at <= ? returning *`,
				[...setParams, now, ...queues, limit, now],
			);
		}
		return rows
			.map(row => ({ ...rowToRecord(row), claimToken: row.claim_token as string }))
			.sort((a, b) => b.priority - a.priority || a.runAt.getTime() - b.runAt.getTime() || (a.id < b.id ? -1 : 1));
	}

	async unclaim(workerId: string, token: string, now: number): Promise<number> {
		const result = await this.em().execute(
			`update kratos_jobs set ${CANCEL_WINS}lease_until = null, claim_token = null, ` +
				`attempts = case when attempts > 0 then attempts - 1 else 0 end ` +
				`where state = 'running' and worker_id = ? and claim_token = ?`,
			[now, workerId, token],
			'run',
		);
		return affected(result);
	}

	async reap(now: number, retryDelay: (job: JobRecord) => number): Promise<ReapedJob[]> {
		const em = this.em();
		const rows = await em.execute(
			`select * from kratos_jobs where state = 'running' and lease_until <= ? order by lease_until asc limit 50`,
			[now],
		);
		const reaped: ReapedJob[] = [];
		for (const row of rows) {
			const job = rowToRecord(row);
			const fence = `where id = ? and claim_token = ? and state = 'running' and lease_until <= ?`;
			const fenceParams = [row.id, row.claim_token, now];
			let outcome: ReapedJob['outcome'];
			let result: any;
			if (job.cancelRequested) {
				outcome = 'cancelled';
				result = await em.execute(
					`update kratos_jobs set state = 'cancelled', finished_at = ?, lease_until = null, claim_token = null, ${KEEP_WINDOW_KEY} ${fence}`,
					[now, ...fenceParams],
					'run',
				);
			} else if (job.attempts >= job.maxAttempts || (job.giveUpAt && job.giveUpAt.getTime() <= now)) {
				outcome = 'failed';
				result = await em.execute(
					`update kratos_jobs set state = 'failed', finished_at = ?, lease_until = null, claim_token = null, ` +
						`error_name = 'WorkerLost', error_message = ?, ${KEEP_WINDOW_KEY} ${fence}`,
					[now, LOST_MESSAGE, ...fenceParams],
					'run',
				);
			} else {
				outcome = 'retrying';
				result = await em.execute(
					`update kratos_jobs set state = 'queued', run_at = ?, lease_until = null, claim_token = null, ` +
						`error_name = 'WorkerLost', error_message = ? ${fence}`,
					[now + retryDelay(job), LOST_MESSAGE, ...fenceParams],
					'run',
				);
			}
			if (affected(result) === 1) {
				const after = await em.execute('select * from kratos_jobs where id = ?', [row.id], 'get');
				reaped.push({ job: rowToRecord(after), outcome });
			}
		}
		return reaped;
	}

	// --- fenced writes ----------------------------------------------------------------

	private async fencedUpdate(set: string, params: unknown[], id: string, token: string): Promise<Fenced> {
		const result = await this.em().execute(
			`update kratos_jobs set ${set} where id = ? and claim_token = ? and state = 'running'`,
			[...params, id, token],
			'run',
		);
		return affected(result) === 1;
	}

	async heartbeat(
		workerId: string,
		claims: ReadonlyArray<{ id: string; token: string }>,
		now: number,
		leaseMs: number,
	): Promise<Map<string, HeartbeatResult>> {
		const result = new Map<string, HeartbeatResult>();
		if (claims.length === 0) return result;
		const ids = claims.map(c => c.id);
		const tokens = [...new Set(claims.map(c => c.token))];
		const em = this.em();
		// One statement for all of a worker's claims; a claim another worker took has another token
		await em.execute(
			`update kratos_jobs set lease_until = ? where worker_id = ? and state = 'running' ` +
				`and id in (${this.placeholders(ids.length)}) and claim_token in (${this.placeholders(tokens.length)})`,
			[now + leaseMs, workerId, ...ids, ...tokens],
			'run',
		);
		const rows = await em.execute(
			`select id, state, claim_token, lease_until, cancel_requested from kratos_jobs where id in (${this.placeholders(ids.length)})`,
			ids,
		);
		const byId = new Map(rows.map((r: any) => [r.id, r]));
		for (const { id, token } of claims) {
			const row: any = byId.get(id);
			// `>=`: another renewal of the same claim (ctx.heartbeat() beside the worker's) may have
			// written a later lease between this update and this read
			const held =
				!!row && row.state === 'running' && row.claim_token === token && num(row.lease_until) >= now + leaseMs;
			result.set(id, { held, cancelRequested: row ? num(row.cancel_requested) === 1 : false });
		}
		return result;
	}

	async complete(id: string, token: string, now: number): Promise<Fenced> {
		return this.fencedUpdate(
			`state = 'completed', finished_at = ?, lease_until = null, claim_token = null, error_name = null, error_message = null, ${KEEP_WINDOW_KEY}`,
			[now],
			id,
			token,
		);
	}

	async fail(
		id: string,
		token: string,
		now: number,
		error: { name: string; message: string },
		retryAt: number | null,
	): Promise<Fenced> {
		if (retryAt === null) {
			return this.fencedUpdate(
				`state = 'failed', finished_at = ?, lease_until = null, claim_token = null, error_name = ?, error_message = ?, ${KEEP_WINDOW_KEY}`,
				[now, error.name, error.message],
				id,
				token,
			);
		}
		// A cancel asked for during this try wins over the retry
		return this.fencedUpdate(
			`${CANCEL_WINS}run_at = ?, lease_until = null, claim_token = null, error_name = ?, error_message = ?`,
			[now, retryAt, error.name, error.message],
			id,
			token,
		);
	}

	async release(
		id: string,
		token: string,
		now: number,
		runAt: number,
		refund: boolean,
		countRelease: boolean,
	): Promise<Fenced> {
		return this.fencedUpdate(
			`${CANCEL_WINS}run_at = ?, lease_until = null, claim_token = null, ` +
				`attempts = case when attempts > 0 then attempts - ? else 0 end, releases = releases + ?`,
			[now, runAt, refund ? 1 : 0, countRelease ? 1 : 0],
			id,
			token,
		);
	}

	async finishCancelled(id: string, token: string, now: number): Promise<Fenced> {
		return this.fencedUpdate(
			`state = 'cancelled', finished_at = ?, lease_until = null, claim_token = null, ${KEEP_WINDOW_KEY}`,
			[now],
			id,
			token,
		);
	}

	// --- admin ------------------------------------------------------------------------

	async cancel(id: string, now: number): Promise<JobState | null> {
		const em = this.em();
		// One statement: a job moving between queued and running meanwhile can't slip past both cases.
		// Assignments read the old `state`: it is assigned last (MySQL evaluates SET left to right).
		await em.execute(
			`update kratos_jobs set ` +
				`cancel_requested = case when state = 'running' then 1 else cancel_requested end, ` +
				`finished_at = case when state = 'queued' then ? else finished_at end, ` +
				`unique_key = case when state = 'queued' and (unique_while is null or unique_while <> 'window') then null else unique_key end, ` +
				`state = case when state = 'queued' then 'cancelled' else state end ` +
				`where id = ? and state in ('queued', 'running')`,
			[now, id],
			'run',
		);
		const row = await em.execute('select state from kratos_jobs where id = ?', [id], 'get');
		return row ? row.state : null;
	}

	async retry(id: string, now: number): Promise<boolean> {
		const result = await this.em().execute(
			`update kratos_jobs set state = 'queued', attempts = 0, releases = 0, run_at = ?, started_at = null, finished_at = null, ` +
				`cancel_requested = 0, give_up_at = null, worker_id = null where id = ? and state in ('failed', 'cancelled')`,
			[now, id],
			'run',
		);
		return affected(result) === 1;
	}

	async get(id: string): Promise<JobRecord | null> {
		const row = await this.em().execute('select * from kratos_jobs where id = ?', [id], 'get');
		return row ? rowToRecord(row) : null;
	}

	async list(filter: JobListFilter, page: JobListPage): Promise<{ jobs: JobRecord[]; total: number }> {
		const where: string[] = [];
		const params: unknown[] = [];
		for (const [column, value] of [
			['state', filter.state],
			['name', filter.name],
			['queue', filter.queue],
			['schedule', filter.schedule],
		] as const) {
			if (value !== undefined) {
				where.push(`${column} = ?`);
				params.push(value);
			}
		}
		if (filter.search) {
			where.push(`lower(name) like ? escape '!'`);
			params.push(`%${filter.search.toLowerCase().replace(/[!%_]/g, c => `!${c}`)}%`);
		}
		const clause = where.length ? ` where ${where.join(' and ')}` : '';
		const sortColumn = { createdAt: 'created_at', runAt: 'run_at', finishedAt: 'finished_at' }[
			page.sort ?? 'createdAt'
		];
		const direction = page.direction === 'asc' ? 'asc' : 'desc';
		const em = this.em();
		const total = await em.execute(`select count(*) as n from kratos_jobs${clause}`, params, 'get');
		const rows = await em.execute(
			`select * from kratos_jobs${clause} order by ${sortColumn} ${direction}, id ${direction} limit ? offset ?`,
			[...params, Math.max(0, Math.floor(page.limit)), Math.max(0, Math.floor(page.offset))],
		);
		return { jobs: rows.map(rowToRecord), total: num(total.n) };
	}

	async counts(): Promise<Record<JobState, number>> {
		const rows = await this.em().execute('select state, count(*) as n from kratos_jobs group by state');
		const counts = { queued: 0, running: 0, completed: 0, failed: 0, cancelled: 0 };
		for (const row of rows) if (row.state in counts) counts[row.state as JobState] = num(row.n);
		return counts;
	}

	// --- schedules --------------------------------------------------------------------

	async scheduleActive(schedule: string): Promise<boolean> {
		const row = await this.em().execute(
			`select id from kratos_jobs where schedule = ? and state in ('queued', 'running') limit 1`,
			[schedule],
			'get',
		);
		return !!row;
	}

	async syncSchedules(
		schedules: Array<{ name: string; job: string; spec: string; nextRunAt: number }>,
		now: number,
		options: { onlyMissing?: boolean } = {},
	): Promise<void> {
		const em = this.em();
		const conflict = this.dialect === 'mysql' ? 'on duplicate key update name = name' : 'on conflict do nothing';
		for (const s of schedules) {
			await em.execute(
				`insert into kratos_job_schedules (name, job, spec, next_run_at, last_run_at, last_job_id, paused, version, updated_at) values (?, ?, ?, ?, null, null, 0, 0, ?) ${conflict}`,
				[s.name, s.job, s.spec, s.nextRunAt, now],
				'run',
			);
			if (options.onlyMissing) continue;
			// A changed schedule in code starts over from its new spec
			await em.execute(
				`update kratos_job_schedules set spec = ?, job = ?, next_run_at = ?, updated_at = ?, version = version + 1 where name = ? and (spec <> ? or job <> ?)`,
				[s.spec, s.job, s.nextRunAt, now, s.name, s.spec, s.job],
				'run',
			);
		}
	}

	async listSchedules(): Promise<StoredSchedule[]> {
		const rows = await this.em().execute('select * from kratos_job_schedules order by name asc');
		return rows.map(scheduleRow);
	}

	async dueSchedules(now: number): Promise<StoredSchedule[]> {
		const rows = await this.em().execute(
			'select * from kratos_job_schedules where paused = 0 and next_run_at <= ? order by next_run_at asc',
			[now],
		);
		return rows.map(scheduleRow);
	}

	async fireSchedule(
		name: string,
		version: number,
		spec: string,
		next: number,
		job: NewJob | null,
		now: number,
	): Promise<{ fired: boolean; jobId: string | null }> {
		return this.em().transactional(async (tx: Em) => {
			const result = await tx.execute(
				'update kratos_job_schedules set next_run_at = ?, last_run_at = ?, updated_at = ?, version = version + 1 ' +
					'where name = ? and version = ? and spec = ? and paused = 0',
				[next, now, now, name, version, spec],
				'run',
			);
			if (affected(result) !== 1) return { fired: false, jobId: null };
			if (!job) return { fired: true, jobId: null };
			const { id } = await this.enqueue(job, now, { em: tx });
			await tx.execute('update kratos_job_schedules set last_job_id = ? where name = ?', [id, name], 'run');
			return { fired: true, jobId: id };
		});
	}

	async setSchedulePaused(name: string, paused: boolean, now: number): Promise<boolean> {
		const result = await this.em().execute(
			'update kratos_job_schedules set paused = ?, updated_at = ?, version = version + 1 where name = ?',
			[paused ? 1 : 0, now, name],
			'run',
		);
		return affected(result) === 1;
	}

	async runScheduleNow(name: string, now: number): Promise<boolean> {
		const result = await this.em().execute(
			'update kratos_job_schedules set next_run_at = ?, updated_at = ?, version = version + 1 where name = ? and paused = 0',
			[now, now, name],
			'run',
		);
		return affected(result) === 1;
	}

	// --- workers ----------------------------------------------------------------------

	async touchWorker(worker: WorkerInfo): Promise<void> {
		const columns = '(id, host, pid, queues, concurrency, started_at, last_seen_at) values (?, ?, ?, ?, ?, ?, ?)';
		const upsert =
			this.dialect === 'mysql'
				? 'on duplicate key update last_seen_at = values(last_seen_at)'
				: 'on conflict (id) do update set last_seen_at = excluded.last_seen_at';
		await this.em().execute(
			`insert into kratos_job_workers ${columns} ${upsert}`,
			[
				worker.id,
				worker.host,
				worker.pid,
				JSON.stringify(worker.queues),
				worker.concurrency,
				worker.startedAt,
				worker.lastSeenAt,
			],
			'run',
		);
	}

	async removeWorker(id: string): Promise<void> {
		await this.em().execute('delete from kratos_job_workers where id = ?', [id], 'run');
	}

	async listWorkers(): Promise<WorkerInfo[]> {
		const rows = await this.em().execute('select * from kratos_job_workers order by started_at asc');
		return rows.map((r: any) => ({
			id: r.id,
			host: r.host,
			pid: num(r.pid),
			queues: JSON.parse(r.queues),
			concurrency: num(r.concurrency),
			startedAt: num(r.started_at),
			lastSeenAt: num(r.last_seen_at),
		}));
	}

	// --- pruning ----------------------------------------------------------------------

	async prune(policy: PrunePolicy, now: number): Promise<number> {
		const em = this.em();
		let removed = 0;
		// A job whose unique window is still open keeps its row: the row holds the key
		const windowClosed = '(unique_key is null or unique_until is null or unique_until <= ?)';
		for (const state of ['completed', 'cancelled', 'failed'] as const) {
			const before = now - policy[state];
			for (let batch = 0; batch < PRUNE_MAX_BATCHES; batch++) {
				const rows = await em.execute(
					`select id from kratos_jobs where state = ? and finished_at <= ? and ${windowClosed} limit ${PRUNE_BATCH}`,
					[state, before, now],
				);
				if (rows.length === 0) break;
				const ids = rows.map((r: any) => r.id);
				const result = await em.execute(
					`delete from kratos_jobs where id in (${this.placeholders(ids.length)}) and state = ? and finished_at <= ? and ${windowClosed}`,
					[...ids, state, before, now],
					'run',
				);
				removed += affected(result);
				if (rows.length < PRUNE_BATCH) break;
			}
		}
		await em.execute('delete from kratos_job_workers where last_seen_at <= ?', [now - policy.workers], 'run');
		return removed;
	}
}
