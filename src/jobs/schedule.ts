import { toMs, type Duration } from './duration.js';
import { assertTimeZone, nextCronTime, parseCron, type CronSpec } from './cron.js';
import type { JobDefinition } from './defineJob.js';

export interface ScheduleOptions {
	/**
	 * After downtime: `'once'` (default) runs the latest missed tick once; `'skip'` runs only
	 * ticks that are on time (within a minute).
	 */
	missed?: 'once' | 'skip';
	/** Start a run while the previous one is still queued or running (default false). */
	overlap?: boolean;
	queue?: string;
	priority?: number;
}

/** A recurring run of a job. Build with {@link schedule}. */
export class Schedule {
	/** @internal */ cronSpec?: CronSpec;
	/** @internal */ timeZone = 'UTC';
	/** @internal */ intervalMs?: number;
	/** @internal */ options: ScheduleOptions = {};

	constructor(
		readonly name: string,
		readonly job: JobDefinition<any, any>,
		readonly data: unknown,
	) {}

	/** Run on a cron expression (5 fields), in a time zone (default `UTC`). */
	cron(expression: string, options: ScheduleOptions & { tz?: string } = {}): this {
		this.cronSpec = parseCron(expression);
		const { tz, ...rest } = options;
		if (tz) {
			assertTimeZone(tz);
			this.timeZone = tz;
		}
		this.options = { ...this.options, ...rest };
		this.intervalMs = undefined;
		return this;
	}

	/** Run every interval (`'15m'`), measured in elapsed time (daylight saving doesn't move it). */
	every(interval: Duration, options: ScheduleOptions = {}): this {
		const ms = toMs(interval, `schedule("${this.name}").every()`);
		if (ms < 1000)
			throw new Error(`[kratosjs] schedule("${this.name}").every(): the interval must be at least 1 second`);
		this.intervalMs = ms;
		this.cronSpec = undefined;
		this.options = { ...this.options, ...options };
		return this;
	}

	/** The stored form: a changed spec in code starts the schedule over. @internal */
	spec(): string {
		if (this.cronSpec) return `cron:${this.cronSpec.source}|${this.timeZone}`;
		if (this.intervalMs) return `every:${this.intervalMs}`;
		throw new Error(`[kratosjs] schedule("${this.name}") has no .cron() or .every()`);
	}

	/** The first run after `after`, or null if the expression never matches. @internal */
	nextAfter(after: number, anchor?: number): number | null {
		if (this.cronSpec) return nextCronTime(this.cronSpec, after, this.timeZone)?.getTime() ?? null;
		const interval = this.intervalMs!;
		if (anchor === undefined || anchor > after) return anchor ?? after + interval;
		return anchor + (Math.floor((after - anchor) / interval) + 1) * interval;
	}
}

/**
 * A recurring run of `job` with `data`, named (the name identifies it in the store and on the
 * jobs page). Finish with `.cron('0 3 * * *', { tz })` or `.every('15m')`.
 */
export function schedule<TInput>(name: string, job: JobDefinition<any, TInput>, data?: TInput): Schedule {
	if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:\-/]{0,190}$/.test(name)) {
		throw new Error(`[kratosjs] schedule(${JSON.stringify(name)}): use 1-191 letters, digits or _ . : - /`);
	}
	return new Schedule(name, job, data ?? null);
}
