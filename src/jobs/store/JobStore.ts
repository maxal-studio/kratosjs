import type { ClaimedJob, JobRecord, JobState, NewJob } from '../types.js';

/** A schedule as a store keeps it. */
export interface StoredSchedule {
	name: string;
	job: string;
	/** `cron:<expr>|<tz>` or `every:<ms>`. */
	spec: string;
	nextRunAt: number;
	lastRunAt: number | null;
	lastJobId: string | null;
	paused: boolean;
	/** Raised by every write; ticks fire by compare-and-set on it. */
	version: number;
}

export interface JobListFilter {
	state?: JobState;
	name?: string;
	queue?: string;
	schedule?: string;
	/** Name contains this (case-insensitive). */
	search?: string;
}

export interface JobListPage {
	offset: number;
	limit: number;
	/** `createdAt` (default), `runAt` or `finishedAt`. */
	sort?: 'createdAt' | 'runAt' | 'finishedAt';
	direction?: 'asc' | 'desc';
}

export interface PrunePolicy {
	/** Milliseconds a job stays in each finished state. */
	completed: number;
	cancelled: number;
	failed: number;
	/** Workers not seen for this long are removed. */
	workers: number;
}

/** A fenced write's outcome: false when the claim is no longer the job's (lease lost). */
export type Fenced = boolean;

export interface HeartbeatResult {
	held: boolean;
	cancelRequested: boolean;
}

/** What the reaper did with a job whose lease ran out. */
export interface ReapedJob {
	job: JobRecord;
	outcome: 'cancelled' | 'failed' | 'retrying';
}

export interface WorkerInfo {
	id: string;
	host: string;
	pid: number;
	queues: string[];
	concurrency: number;
	startedAt: number;
	lastSeenAt: number;
}

/**
 * The storage a driver provides. Every state change is atomic in the store, so any number of
 * web and worker processes can share one store. Instants are milliseconds on the store's clock,
 * which callers measure (see `StoreClock`) and pass as `now`.
 */
export interface JobStore {
	readonly driver: 'database' | 'redis' | 'memory';

	/**
	 * Add a job. With `em` (database driver) the insert runs in that EntityManager's
	 * transaction. When the job's unique key is held, nothing is added and the holder's id comes
	 * back with `duplicate: true`.
	 */
	enqueue(job: NewJob, now: number, options?: { em?: unknown }): Promise<{ id: string; duplicate: boolean }>;

	/**
	 * Claim up to `limit` due, queued jobs of `queues`: each moves to `running`, its `attempts`
	 * raised by one (so a crash counts as a try), with a fresh claim token and
	 * `leaseUntil = now + leaseMs`. `token`: the claim token to use, so a claim whose answer was
	 * lost can be undone.
	 */
	claim(
		workerId: string,
		queues: readonly string[],
		limit: number,
		now: number,
		leaseMs: number,
		token?: string,
	): Promise<ClaimedJob[]>;

	/**
	 * Undo a claim whose answer never arrived: its jobs, which nobody runs, go back to `queued`
	 * (at their own run time) with their try refunded. Returns how many.
	 */
	unclaim(workerId: string, token: string, now: number): Promise<number>;

	/**
	 * Jobs whose lease ran out (their worker stopped or lost them): cancel requested →
	 * `cancelled`; no try left → `failed` (`WorkerLost`); otherwise `queued` again at
	 * `now + retryDelay(job)`. Each write is fenced by the job's claim token.
	 */
	reap(now: number, retryDelay: (job: JobRecord) => number): Promise<ReapedJob[]>;

	/** Extend the leases of one worker's claims; tells which still hold and which were cancelled. */
	heartbeat(
		workerId: string,
		claims: ReadonlyArray<{ id: string; token: string }>,
		now: number,
		leaseMs: number,
	): Promise<Map<string, HeartbeatResult>>;
	complete(id: string, token: string, now: number): Promise<Fenced>;
	/** `retryAt` null: fail for good. */
	fail(
		id: string,
		token: string,
		now: number,
		error: { name: string; message: string },
		retryAt: number | null,
	): Promise<Fenced>;
	/** Back to `queued` at `runAt`. `refund`: give the try back. `countRelease`: count it in `releases`. */
	release(
		id: string,
		token: string,
		now: number,
		runAt: number,
		refund: boolean,
		countRelease: boolean,
	): Promise<Fenced>;
	/** A fenced job that stopped after a cancel request. */
	finishCancelled(id: string, token: string, now: number): Promise<Fenced>;

	/** Queued: cancelled now. Running: `cancelRequested` set. Returns the state after, null if unknown. */
	cancel(id: string, now: number): Promise<JobState | null>;
	/** A failed or cancelled job goes back to `queued` with fresh tries. */
	retry(id: string, now: number): Promise<boolean>;

	get(id: string): Promise<JobRecord | null>;
	list(filter: JobListFilter, page: JobListPage): Promise<{ jobs: JobRecord[]; total: number }>;
	counts(): Promise<Record<JobState, number>>;

	/** Whether a job of this schedule is queued or running (overlap check). */
	scheduleActive(schedule: string): Promise<boolean>;
	/**
	 * Write this process's schedules: create missing ones; one whose stored spec or job differs
	 * takes the given spec and `nextRunAt` (the newest code wins). `onlyMissing`: existing ones
	 * are left as they are.
	 */
	syncSchedules(
		schedules: Array<{ name: string; job: string; spec: string; nextRunAt: number }>,
		now: number,
		options?: { onlyMissing?: boolean },
	): Promise<void>;
	listSchedules(): Promise<StoredSchedule[]>;
	/** Schedules due at `now` (not paused). */
	dueSchedules(now: number): Promise<StoredSchedule[]>;
	/**
	 * Fire one tick: when the schedule is still at `version` with `spec`, move `nextRunAt` to
	 * `next`, record the run and enqueue `job` (null: skip the run), all at once. False when
	 * another process fired it first or the schedule changed.
	 */
	fireSchedule(
		name: string,
		version: number,
		spec: string,
		next: number,
		job: NewJob | null,
		now: number,
	): Promise<{ fired: boolean; jobId: string | null }>;
	setSchedulePaused(name: string, paused: boolean, now: number): Promise<boolean>;
	/** Make a schedule due now. False for an unknown or paused schedule (nothing would run it). */
	runScheduleNow(name: string, now: number): Promise<boolean>;

	/** Record a worker; called at start and with each heartbeat. */
	touchWorker(worker: WorkerInfo): Promise<void>;
	removeWorker(id: string): Promise<void>;
	listWorkers(): Promise<WorkerInfo[]>;

	/** Delete finished jobs and stale workers past the policy, in batches; returns jobs removed. */
	prune(policy: PrunePolicy, now: number): Promise<number>;

	/** The store's clock, in milliseconds. */
	now(): Promise<number>;
	close(): Promise<void>;
}
