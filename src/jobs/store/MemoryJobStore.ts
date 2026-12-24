import { newClaimToken } from '../ids.js';
import type { ClaimedJob, JobRecord, JobState, NewJob } from '../types.js';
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
} from './JobStore.js';

interface Row extends JobRecord {
	claimToken: string | null;
}

const clone = <T>(value: T): T => structuredClone(value);

function toRecord(row: Row): JobRecord {
	const { claimToken: _token, ...record } = row;
	return clone(record);
}

/**
 * Jobs in this process's memory: the reference implementation of {@link JobStore}, used by the
 * `sync` driver and tests. Not shared between processes.
 */
export class MemoryJobStore implements JobStore {
	readonly driver = 'memory' as const;
	private readonly rows = new Map<string, Row>();
	private readonly unique = new Map<string, string>();
	private readonly schedules = new Map<string, StoredSchedule>();
	private readonly workers = new Map<string, WorkerInfo>();

	async now(): Promise<number> {
		return Date.now();
	}

	async close(): Promise<void> {}

	private releaseUnique(row: Row): void {
		if (row.uniqueKey && this.unique.get(row.uniqueKey) === row.id) this.unique.delete(row.uniqueKey);
		row.uniqueKey = null;
	}

	private holder(key: string, now: number): Row | undefined {
		const id = this.unique.get(key);
		if (!id) return undefined;
		const row = this.rows.get(id);
		if (!row || (row.uniqueUntil !== null && row.uniqueUntil.getTime() <= now)) {
			this.unique.delete(key);
			if (row) row.uniqueKey = null;
			return undefined;
		}
		return row;
	}

	async enqueue(job: NewJob, now: number): Promise<{ id: string; duplicate: boolean }> {
		if (job.uniqueKey) {
			const holder = this.holder(job.uniqueKey, now);
			if (holder) return { id: holder.id, duplicate: true };
			this.unique.set(job.uniqueKey, job.id);
		}
		this.rows.set(job.id, {
			...clone(job),
			state: 'queued',
			attempts: 0,
			releases: 0,
			startedAt: null,
			finishedAt: null,
			leaseUntil: null,
			workerId: null,
			cancelRequested: false,
			errorName: null,
			errorMessage: null,
			claimToken: null,
		});
		return { id: job.id, duplicate: false };
	}

	async claim(
		workerId: string,
		queues: readonly string[],
		limit: number,
		now: number,
		leaseMs: number,
		token = newClaimToken(),
	): Promise<ClaimedJob[]> {
		const candidates = [...this.rows.values()]
			.filter(row => queues.includes(row.queue) && row.state === 'queued' && row.runAt.getTime() <= now)
			.sort((a, b) => b.priority - a.priority || a.runAt.getTime() - b.runAt.getTime() || (a.id < b.id ? -1 : 1))
			.slice(0, limit);
		const jobs: ClaimedJob[] = [];
		for (const row of candidates) {
			row.state = 'running';
			row.attempts += 1;
			row.claimToken = token;
			row.workerId = workerId;
			row.startedAt = new Date(now);
			row.leaseUntil = new Date(now + leaseMs);
			if (row.uniqueWhile === 'queued') this.releaseUnique(row);
			jobs.push({ ...toRecord(row), claimToken: row.claimToken });
		}
		return jobs;
	}

	async unclaim(workerId: string, token: string, now: number): Promise<number> {
		const lost = [...this.rows.values()].filter(r => r.workerId === workerId && this.fenced(r.id, token));
		for (const row of lost) await this.release(row.id, token, now, row.runAt.getTime(), true, false);
		return lost.length;
	}

	async reap(now: number, retryDelay: (job: JobRecord) => number): Promise<ReapedJob[]> {
		const reaped: ReapedJob[] = [];
		for (const row of this.rows.values()) {
			if (row.state !== 'running' || row.leaseUntil!.getTime() > now) continue;
			let outcome: ReapedJob['outcome'];
			if (row.cancelRequested) {
				this.finish(row, 'cancelled', now);
				outcome = 'cancelled';
			} else if (row.attempts >= row.maxAttempts || (row.giveUpAt && row.giveUpAt.getTime() <= now)) {
				this.finish(row, 'failed', now);
				row.errorName = 'WorkerLost';
				row.errorMessage = 'The worker running this job stopped before it finished.';
				outcome = 'failed';
			} else {
				row.errorName = 'WorkerLost';
				row.errorMessage = 'The worker running this job stopped before it finished.';
				row.state = 'queued';
				row.runAt = new Date(now + retryDelay(toRecord(row)));
				row.leaseUntil = null;
				row.claimToken = null;
				outcome = 'retrying';
			}
			reaped.push({ job: toRecord(row), outcome });
		}
		return reaped;
	}

	private fenced(id: string, token: string): Row | undefined {
		const row = this.rows.get(id);
		return row && row.state === 'running' && row.claimToken === token ? row : undefined;
	}

	private finish(row: Row, state: JobState, now: number): void {
		row.state = state;
		row.finishedAt = new Date(now);
		row.leaseUntil = null;
		row.claimToken = null;
		if (row.uniqueWhile !== 'window') this.releaseUnique(row);
	}

	async heartbeat(
		_workerId: string,
		claims: ReadonlyArray<{ id: string; token: string }>,
		now: number,
		leaseMs: number,
	): Promise<Map<string, HeartbeatResult>> {
		const result = new Map<string, HeartbeatResult>();
		for (const { id, token } of claims) {
			const row = this.fenced(id, token);
			if (row) row.leaseUntil = new Date(now + leaseMs);
			result.set(id, { held: !!row, cancelRequested: this.rows.get(id)?.cancelRequested ?? false });
		}
		return result;
	}

	async complete(id: string, token: string, now: number): Promise<Fenced> {
		const row = this.fenced(id, token);
		if (!row) return false;
		this.finish(row, 'completed', now);
		row.errorName = null;
		row.errorMessage = null;
		return true;
	}

	async fail(
		id: string,
		token: string,
		now: number,
		error: { name: string; message: string },
		retryAt: number | null,
	): Promise<Fenced> {
		const row = this.fenced(id, token);
		if (!row) return false;
		row.errorName = error.name;
		row.errorMessage = error.message;
		if (retryAt === null) {
			this.finish(row, 'failed', now);
		} else if (row.cancelRequested) {
			// A cancel asked for during this try wins over the retry
			this.finish(row, 'cancelled', now);
		} else {
			row.state = 'queued';
			row.runAt = new Date(retryAt);
			row.leaseUntil = null;
			row.claimToken = null;
		}
		return true;
	}

	async release(
		id: string,
		token: string,
		now: number,
		runAt: number,
		refund: boolean,
		countRelease: boolean,
	): Promise<Fenced> {
		const row = this.fenced(id, token);
		if (!row) return false;
		if (row.cancelRequested) {
			this.finish(row, 'cancelled', now);
			return true;
		}
		row.state = 'queued';
		row.runAt = new Date(runAt);
		row.leaseUntil = null;
		row.claimToken = null;
		if (refund) row.attempts = Math.max(0, row.attempts - 1);
		if (countRelease) row.releases += 1;
		return true;
	}

	async finishCancelled(id: string, token: string, now: number): Promise<Fenced> {
		const row = this.fenced(id, token);
		if (!row) return false;
		this.finish(row, 'cancelled', now);
		return true;
	}

	async cancel(id: string, now: number): Promise<JobState | null> {
		const row = this.rows.get(id);
		if (!row) return null;
		if (row.state === 'queued') this.finish(row, 'cancelled', now);
		else if (row.state === 'running') row.cancelRequested = true;
		return row.state;
	}

	async retry(id: string, now: number): Promise<boolean> {
		const row = this.rows.get(id);
		if (!row || (row.state !== 'failed' && row.state !== 'cancelled')) return false;
		row.state = 'queued';
		row.attempts = 0;
		row.releases = 0;
		row.runAt = new Date(now);
		row.finishedAt = null;
		row.cancelRequested = false;
		row.giveUpAt = null;
		return true;
	}

	async get(id: string): Promise<JobRecord | null> {
		const row = this.rows.get(id);
		return row ? toRecord(row) : null;
	}

	async list(filter: JobListFilter, page: JobListPage): Promise<{ jobs: JobRecord[]; total: number }> {
		const search = filter.search?.toLowerCase();
		const rows = [...this.rows.values()].filter(
			row =>
				(!filter.state || row.state === filter.state) &&
				(!filter.name || row.name === filter.name) &&
				(!filter.queue || row.queue === filter.queue) &&
				(!filter.schedule || row.schedule === filter.schedule) &&
				(!search || row.name.toLowerCase().includes(search)),
		);
		const sort = page.sort ?? 'createdAt';
		const dir = (page.direction ?? 'desc') === 'desc' ? -1 : 1;
		rows.sort((a, b) => {
			const av = a[sort]?.getTime() ?? 0;
			const bv = b[sort]?.getTime() ?? 0;
			return (av - bv || (a.id < b.id ? -1 : 1)) * dir;
		});
		return { jobs: rows.slice(page.offset, page.offset + page.limit).map(toRecord), total: rows.length };
	}

	async counts(): Promise<Record<JobState, number>> {
		const counts = { queued: 0, running: 0, completed: 0, failed: 0, cancelled: 0 };
		for (const row of this.rows.values()) counts[row.state]++;
		return counts;
	}

	async scheduleActive(schedule: string): Promise<boolean> {
		for (const row of this.rows.values()) {
			if (row.schedule === schedule && (row.state === 'queued' || row.state === 'running')) return true;
		}
		return false;
	}

	async syncSchedules(
		schedules: Array<{ name: string; job: string; spec: string; nextRunAt: number }>,
		_now: number,
		options: { onlyMissing?: boolean } = {},
	): Promise<void> {
		for (const s of schedules) {
			const stored = this.schedules.get(s.name);
			if (!stored) {
				this.schedules.set(s.name, { ...s, lastRunAt: null, lastJobId: null, paused: false, version: 0 });
			} else if (!options.onlyMissing && (stored.spec !== s.spec || stored.job !== s.job)) {
				Object.assign(stored, {
					spec: s.spec,
					job: s.job,
					nextRunAt: s.nextRunAt,
					version: stored.version + 1,
				});
			}
		}
	}

	async listSchedules(): Promise<StoredSchedule[]> {
		return [...this.schedules.values()].map(clone);
	}

	async dueSchedules(now: number): Promise<StoredSchedule[]> {
		return [...this.schedules.values()].filter(s => !s.paused && s.nextRunAt <= now).map(clone);
	}

	async fireSchedule(
		name: string,
		version: number,
		spec: string,
		next: number,
		job: NewJob | null,
		now: number,
	): Promise<{ fired: boolean; jobId: string | null }> {
		const stored = this.schedules.get(name);
		if (!stored || stored.paused || stored.version !== version || stored.spec !== spec) {
			return { fired: false, jobId: null };
		}
		stored.nextRunAt = next;
		stored.lastRunAt = now;
		stored.version += 1;
		let jobId: string | null = null;
		if (job) {
			jobId = (await this.enqueue(job, now)).id;
			stored.lastJobId = jobId;
		}
		return { fired: true, jobId };
	}

	async setSchedulePaused(name: string, paused: boolean): Promise<boolean> {
		const stored = this.schedules.get(name);
		if (!stored) return false;
		stored.paused = paused;
		stored.version += 1;
		return true;
	}

	async runScheduleNow(name: string, now: number): Promise<boolean> {
		const stored = this.schedules.get(name);
		if (!stored || stored.paused) return false;
		stored.nextRunAt = now;
		stored.version += 1;
		return true;
	}

	async touchWorker(worker: WorkerInfo): Promise<void> {
		this.workers.set(worker.id, clone(worker));
	}

	async removeWorker(id: string): Promise<void> {
		this.workers.delete(id);
	}

	async listWorkers(): Promise<WorkerInfo[]> {
		return [...this.workers.values()].map(clone).sort((a, b) => a.startedAt - b.startedAt);
	}

	async prune(policy: PrunePolicy, now: number): Promise<number> {
		let removed = 0;
		for (const [id, row] of this.rows) {
			const keep =
				row.state === 'completed' || row.state === 'cancelled' || row.state === 'failed'
					? policy[row.state]
					: undefined;
			const windowOpen = row.uniqueUntil !== null && row.uniqueUntil.getTime() > now && row.uniqueKey !== null;
			if (keep !== undefined && !windowOpen && row.finishedAt && row.finishedAt.getTime() <= now - keep) {
				this.releaseUnique(row);
				this.rows.delete(id);
				removed++;
			}
		}
		for (const [id, worker] of this.workers) if (worker.lastSeenAt <= now - policy.workers) this.workers.delete(id);
		return removed;
	}
}
