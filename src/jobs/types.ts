import type { StandardSchemaV1 } from '../http/standardSchema.js';
import type { Duration } from './duration.js';
import type { KratosLogger } from '../http/logger.js';

/** Where a job is in its life. A delayed job is `queued` with `runAt` in the future. */
export type JobState = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export const JOB_STATES: readonly JobState[] = ['queued', 'running', 'completed', 'failed', 'cancelled'];

/** How long a unique key holds: while the job waits, while it waits or runs, or a time window. */
export interface UniqueOptions {
	key: string;
	/** `'active'` (default): while queued or running. `'queued'`: until it starts. */
	while?: 'queued' | 'active';
	/** Hold the key for this long from dispatch instead, whatever the job's state. */
	for?: Duration;
}

/** One stored job, as a store returns it. Dates are instants. */
export interface JobRecord {
	id: string;
	name: string;
	queue: string;
	state: JobState;
	data: unknown;
	priority: number;
	attempts: number;
	maxAttempts: number;
	/** Times the job was put back without spending a try (`retryLater`). */
	releases: number;
	runAt: Date;
	createdAt: Date;
	startedAt: Date | null;
	finishedAt: Date | null;
	leaseUntil: Date | null;
	workerId: string | null;
	uniqueKey: string | null;
	uniqueUntil: Date | null;
	/** Unique keys held while queued only are released when the job starts. */
	uniqueWhile: 'queued' | 'active' | 'window' | null;
	cancelRequested: boolean;
	locale: string | null;
	schedule: string | null;
	errorName: string | null;
	errorMessage: string | null;
	/** Give up retrying after this instant (`giveUpAfter`). */
	giveUpAt: Date | null;
	description?: string | null;
}

/** What a dispatch hands the store. */
export interface NewJob {
	id: string;
	name: string;
	queue: string;
	data: unknown;
	priority: number;
	maxAttempts: number;
	runAt: Date;
	createdAt: Date;
	uniqueKey: string | null;
	uniqueUntil: Date | null;
	uniqueWhile: 'queued' | 'active' | 'window' | null;
	locale: string | null;
	schedule: string | null;
	giveUpAt: Date | null;
	/** `describe(data)`, shown on the jobs page instead of the data. */
	description?: string | null;
}

/** What a claim returns: the job plus the token that fences every later write. */
export interface ClaimedJob extends JobRecord {
	claimToken: string;
}

export interface DispatchOptions {
	/** Run after this long, or at this instant. */
	delay?: Duration;
	at?: Date;
	queue?: string;
	/** Higher runs first (default 0). */
	priority?: number;
	/** Overrides the job's `attempts`. */
	attempts?: number;
	/** At most one job with this key (see {@link UniqueOptions}). */
	unique?: string | UniqueOptions;
	/**
	 * The MikroORM EntityManager of the caller's transaction: the job commits with it
	 * and disappears on rollback (database driver), or reaches Redis only after the
	 * commit (redis driver, through the outbox).
	 */
	em?: unknown;
	/** The locale the job runs in (default: the request's). */
	locale?: string;
}

export interface DispatchResult {
	id: string;
	/** True when a job with the same unique key was already there: nothing was added. */
	duplicate: boolean;
	/**
	 * Redis driver, inside a transaction: the job waits in the outbox and reaches Redis after
	 * the commit. Its unique key is checked then, so `duplicate` is always false here.
	 */
	deferred?: boolean;
}

export interface JobContext {
	job: {
		id: string;
		name: string;
		queue: string;
		/** This try, from 1. */
		attempt: number;
		maxAttempts: number;
		schedule: string | null;
	};
	/** A fresh EntityManager fork for this run (database apps). */
	em: any;
	panel: any;
	/** Aborted on timeout, cancel, lost lease and shutdown. */
	signal: AbortSignal;
	log: KratosLogger;
	/** Extend the lease now (for long CPU loops that starve the event loop). */
	heartbeat(): Promise<void>;
	/** Put the job back to run after `delay` without spending this try. */
	retryLater(delay: Duration): never;
}

export type Backoff = number | number[] | ((attempt: number, error: unknown) => number);

export interface JobOptions<TData, TInput = TData> {
	/** Unique across the app. Stored with every job: renaming a job strands its queued jobs. */
	name: string;
	/** A Standard Schema (zod, valibot, arktype): types `data` and validates it at dispatch. */
	schema?: StandardSchemaV1<TInput, TData>;
	handle(data: TData, ctx: JobContext): unknown | Promise<unknown>;
	/** Tries, crashes included (default 5). */
	attempts?: number;
	/** Delay before try n+1, in ms (default: 1 min × 4 per try, max 1 h, with jitter). */
	backoff?: Backoff;
	/** Stop retrying this long after dispatch, whatever is left of `attempts`. */
	giveUpAfter?: Duration;
	/** Fail the try when it runs longer than this. */
	timeout?: Duration;
	queue?: string;
	priority?: number;
	/** A unique key from the data, for every dispatch. */
	unique?: (data: TData) => string | UniqueOptions | undefined;
	/** A short, safe description shown on the jobs page instead of the data (`order #12`). */
	describe?: (data: TData) => string;
}
