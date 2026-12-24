/** Durations in job options: a number of milliseconds, or `'30s'`, `'10m'`, `'2h'`, `'7d'`, `'500ms'`. */
export type Duration = number | string;

/**
 * The latest instant a job may carry (2100-01-01): within what a Date, the stores' columns and the
 * Redis queue scores hold.
 */
export const LAST_INSTANT = Date.UTC(2100, 0, 1);

const UNIT_MS: Record<string, number> = {
	ms: 1,
	s: 1000,
	sec: 1000,
	second: 1000,
	seconds: 1000,
	m: 60_000,
	min: 60_000,
	minute: 60_000,
	minutes: 60_000,
	h: 3_600_000,
	hour: 3_600_000,
	hours: 3_600_000,
	d: 86_400_000,
	day: 86_400_000,
	days: 86_400_000,
	w: 604_800_000,
	week: 604_800_000,
	weeks: 604_800_000,
};

/** Milliseconds of a {@link Duration}; throws on a typo so it fails at definition, not at run time. */
export function toMs(input: Duration, what = 'duration'): number {
	if (typeof input === 'number') {
		if (Number.isFinite(input) && input >= 0) return Math.floor(input);
	} else {
		const match = input
			.trim()
			.toLowerCase()
			.match(/^(\d+(?:\.\d+)?)\s*([a-z]+)$/);
		const factor = match ? UNIT_MS[match[2]] : undefined;
		if (match && factor !== undefined) return Math.floor(parseFloat(match[1]) * factor);
	}
	throw new Error(
		`[kratosjs] Invalid ${what} ${JSON.stringify(input)} (use milliseconds or e.g. '30s', '10m', '2h', '7d')`,
	);
}
