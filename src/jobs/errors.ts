import { toMs, type Duration } from './duration.js';

/**
 * Thrown by `ctx.retryLater()` (or by a handler): put the job back to run after `delay`
 * without spending this try — for a rate limit or an outage the job knows about.
 */
export class RetryLater extends Error {
	readonly delayMs: number;

	constructor(delay: Duration) {
		super('Retry later');
		this.name = 'RetryLater';
		this.delayMs = toMs(delay, 'retryLater delay');
	}
}

/** Thrown by a handler: fail the job now, without the tries that are left. */
export class UnrecoverableError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'UnrecoverableError';
	}
}

/** A try that ran longer than its job's `timeout`. */
export class JobTimeoutError extends Error {
	constructor(ms: number) {
		super(`The job ran longer than its timeout (${ms} ms)`);
		this.name = 'JobTimeout';
	}
}

/** Data refused by the job's schema, at dispatch or at run. */
export class JobDataError extends Error {
	constructor(
		message: string,
		readonly issues: ReadonlyArray<{ path: string; message: string }> = [],
	) {
		super(message);
		this.name = 'JobDataError';
	}
}
