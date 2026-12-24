/**
 * Cron expressions for schedules: five fields (minute, hour, day of month, month, day of
 * week) with lists (`1,15`), ranges (`1-5`), steps (`*\/15`, `10-40/10`) and names
 * (`jan`, `mon`). Day of month and day of week combine the classic way: when both are
 * restricted, a day matches if either does.
 *
 * Times are wall-clock times in an IANA time zone (default `UTC`), resolved with `Intl`.
 * Daylight saving follows Vixie cron:
 * - fixed hours (`30 2 * * *`): a time that does not exist (the clock jumps from 02:00 to
 *   03:00) runs once, at the first instant after the jump; a time that exists twice (the
 *   clock goes back from 03:00 to 02:00) runs once, at its first occurrence;
 * - wildcard hours (`*\/15 * * * *`, `0 * * * *`) follow elapsed time: skipped times don't
 *   run, and both occurrences of a repeated hour do.
 */

export interface CronSpec {
	readonly source: string;
	readonly minutes: ReadonlySet<number>;
	readonly hours: ReadonlySet<number>;
	readonly daysOfMonth: ReadonlySet<number>;
	readonly months: ReadonlySet<number>;
	readonly daysOfWeek: ReadonlySet<number>;
	/** Whether day of month / day of week were restricted (not `*`). */
	readonly domRestricted: boolean;
	readonly dowRestricted: boolean;
	/** The hour field starts with `*` (`*`, `*\/2`): DST follows elapsed time. */
	readonly hourWildcard: boolean;
}

const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const ALIASES: Record<string, string> = {
	'@yearly': '0 0 1 1 *',
	'@annually': '0 0 1 1 *',
	'@monthly': '0 0 1 * *',
	'@weekly': '0 0 * * 0',
	'@daily': '0 0 * * *',
	'@midnight': '0 0 * * *',
	'@hourly': '0 * * * *',
};

function fail(source: string, why: string): never {
	throw new Error(`[kratosjs] Invalid cron expression "${source}": ${why}`);
}

function parseValue(raw: string, min: number, names: string[] | undefined, source: string, field: string): number {
	const lower = raw.toLowerCase();
	if (names) {
		const index = names.indexOf(lower);
		if (index >= 0) return index + min;
	}
	if (!/^\d+$/.test(raw)) fail(source, `"${raw}" is not a number in the ${field} field`);
	return Number(raw);
}

function parseField(
	text: string,
	min: number,
	max: number,
	field: string,
	source: string,
	names?: string[],
): { values: Set<number>; restricted: boolean } {
	const values = new Set<number>();
	let restricted = true;
	for (const part of text.split(',')) {
		if (part === '') fail(source, `empty list item in the ${field} field`);
		const [rangeText, stepText, extra] = part.split('/');
		if (extra !== undefined) fail(source, `"${part}" has two steps`);
		const step = stepText === undefined ? 1 : Number(stepText);
		if (!Number.isInteger(step) || step < 1) fail(source, `step "${stepText}" in the ${field} field`);
		let from: number;
		let to: number;
		if (rangeText === '*') {
			from = min;
			to = max;
			if (stepText === undefined && text === '*') restricted = false;
		} else if (rangeText.includes('-')) {
			const [a, b, more] = rangeText.split('-');
			if (more !== undefined) fail(source, `"${rangeText}" in the ${field} field`);
			from = parseValue(a, min, names, source, field);
			to = parseValue(b, min, names, source, field);
		} else {
			from = parseValue(rangeText, min, names, source, field);
			to = stepText === undefined ? from : max;
		}
		if (from < min || to > max || from > to) {
			fail(source, `"${part}" is outside ${min}-${max} in the ${field} field`);
		}
		for (let v = from; v <= to; v += step) values.add(v);
	}
	return { values, restricted };
}

/** Parse a cron expression; throws with the reason on anything it doesn't understand. */
export function parseCron(expression: string): CronSpec {
	const source = expression.trim();
	const expanded = ALIASES[source.toLowerCase()] ?? source;
	const fields = expanded.split(/\s+/);
	if (fields.length !== 5) {
		fail(source, `expected 5 fields (minute hour day-of-month month day-of-week), got ${fields.length}`);
	}
	const minutes = parseField(fields[0], 0, 59, 'minute', source);
	const hours = parseField(fields[1], 0, 23, 'hour', source);
	const dom = parseField(fields[2], 1, 31, 'day-of-month', source);
	const months = parseField(fields[3], 1, 12, 'month', source, MONTH_NAMES);
	const dowRaw = parseField(fields[4], 0, 7, 'day-of-week', source, DAY_NAMES);
	const daysOfWeek = new Set([...dowRaw.values].map(d => (d === 7 ? 0 : d)));
	return {
		source,
		minutes: minutes.values,
		hours: hours.values,
		daysOfMonth: dom.values,
		months: months.values,
		daysOfWeek,
		domRestricted: dom.restricted,
		dowRestricted: dowRaw.restricted,
		hourWildcard: fields[1].startsWith('*'),
	};
}

// --- time zones -------------------------------------------------------------------------

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
	let f = formatters.get(timeZone);
	if (!f) {
		f = new Intl.DateTimeFormat('en-US', {
			timeZone,
			hourCycle: 'h23',
			year: 'numeric',
			month: 'numeric',
			day: 'numeric',
			hour: 'numeric',
			minute: 'numeric',
			second: 'numeric',
		});
		formatters.set(timeZone, f);
	}
	return f;
}

/** Throws a clear error for a time zone `Intl` doesn't know. */
export function assertTimeZone(timeZone: string): void {
	try {
		formatter(timeZone);
	} catch {
		throw new Error(`[kratosjs] Unknown time zone "${timeZone}" (use an IANA name such as 'Europe/Tirane')`);
	}
}

/** The wall-clock time of an instant in a zone, as milliseconds of a UTC date with those fields. */
function wallMs(instant: number, timeZone: string): number {
	const parts: Record<string, number> = {};
	for (const p of formatter(timeZone).formatToParts(new Date(instant))) {
		if (p.type !== 'literal') parts[p.type] = Number(p.value);
	}
	return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
}

/** The zone's offset from UTC at an instant, in milliseconds (whole seconds). */
function offsetAt(instant: number, timeZone: string): number {
	const floored = Math.floor(instant / 1000) * 1000;
	return wallMs(floored, timeZone) - floored;
}

/**
 * The instants a wall-clock time (given as UTC-field milliseconds) happens at in a zone: none,
 * one, or two (a repeated hour), earliest first. `gapStart` is set for a time skipped by a jump
 * forward: the first instant after the jump.
 */
function instantsOf(wall: number, timeZone: string): { instants: number[]; afterGap?: number } {
	const DAY = 86_400_000;
	const before = offsetAt(wall - DAY, timeZone);
	const after = offsetAt(wall + DAY, timeZone);
	const instants = [...new Set([wall - before, wall - after])]
		.filter(t => wallMs(t, timeZone) === wall)
		.sort((a, b) => a - b);
	if (instants.length > 0) return { instants };
	// In a gap: find the transition between wall - after and wall - before (offset grew).
	let lo = Math.min(wall - after, wall - before);
	let hi = Math.max(wall - after, wall - before);
	while (hi - lo > 1000) {
		const mid = Math.floor((lo + hi) / 2000) * 1000;
		if (offsetAt(mid, timeZone) === before) lo = mid;
		else hi = mid;
	}
	return { instants: [], afterGap: hi };
}

/** No zone is more than 14 hours from UTC. */
const MAX_OFFSET = 14 * 3_600_000;

/**
 * The first instant strictly after `after` that the expression matches in `timeZone`.
 * Returns `null` when the expression can never match (`0 0 30 2 *`).
 */
export function nextCronTime(spec: CronSpec, after: Date | number, timeZone = 'UTC'): Date | null {
	const afterMs = typeof after === 'number' ? after : after.getTime();
	// Start a little before the wall-clock time of `after`: after the clock went back, the
	// second pass of a repeated hour has wall times earlier than `after`'s own. Instants at or
	// before `after` are skipped below.
	const startWall = Math.floor(wallMs(afterMs, timeZone) / 60_000) * 60_000 - 3 * 3_600_000;
	const start = new Date(startWall);
	let year = start.getUTCFullYear();
	let month = start.getUTCMonth() + 1;
	let day = start.getUTCDate();
	let firstDay = true;
	let best: number | null = null;
	const hours = [...spec.hours].sort((a, b) => a - b);
	const minutes = [...spec.minutes].sort((a, b) => a - b);
	// Eight years covers every Feb 29 rule; anything not found by then never matches.
	const lastYear = year + 8;
	while (year <= lastYear) {
		if (!spec.months.has(month)) {
			month++;
			day = 1;
			firstDay = false;
			if (month > 12) {
				month = 1;
				year++;
			}
			continue;
		}
		const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
		if (day > daysInMonth) {
			month++;
			day = 1;
			firstDay = false;
			if (month > 12) {
				month = 1;
				year++;
			}
			continue;
		}
		if (dayMatches(spec, year, month, day)) {
			const fromMinute = firstDay ? start.getUTCHours() * 60 + start.getUTCMinutes() : 0;
			for (const hour of hours) {
				for (const minute of minutes) {
					if (hour * 60 + minute < fromMinute) continue;
					const wall = Date.UTC(year, month - 1, day, hour, minute);
					// Wall times run in order, instants nearly so: once a wall time is more than the
					// largest offset past the best instant found, no later one can beat it
					if (best !== null && wall - MAX_OFFSET > best) return new Date(best);
					const { instants, afterGap } = instantsOf(wall, timeZone);
					const candidates = spec.hourWildcard
						? instants
						: instants.length > 0
							? [instants[0]]
							: afterGap !== undefined
								? [afterGap]
								: [];
					for (const instant of candidates) {
						if (instant > afterMs && (best === null || instant < best)) best = instant;
					}
				}
			}
		}
		day++;
		firstDay = false;
	}
	return best === null ? null : new Date(best);
}

function dayMatches(spec: CronSpec, year: number, month: number, day: number): boolean {
	const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
	const domOk = spec.daysOfMonth.has(day);
	const dowOk = spec.daysOfWeek.has(dow);
	if (spec.domRestricted && spec.dowRestricted) return domOk || dowOk;
	if (spec.domRestricted) return domOk;
	if (spec.dowRestricted) return dowOk;
	return true;
}
