/** Durations in auth config (`idle: '2h'`, `maxLifetime: '90d'`). */
const UNIT_SECONDS: Record<string, number> = {
	ms: 0.001,
	msec: 0.001,
	millisecond: 0.001,
	milliseconds: 0.001,
	s: 1,
	sec: 1,
	secs: 1,
	second: 1,
	seconds: 1,
	m: 60,
	min: 60,
	mins: 60,
	minute: 60,
	minutes: 60,
	h: 3600,
	hr: 3600,
	hrs: 3600,
	hour: 3600,
	hours: 3600,
	d: 86400,
	day: 86400,
	days: 86400,
	w: 604800,
	week: 604800,
	weeks: 604800,
	y: 31557600,
	yr: 31557600,
	yrs: 31557600,
	year: 31557600,
	years: 31557600,
};

/**
 * Parse a lifetime the way `jsonwebtoken` did: a number of seconds, or a string
 * such as `'15m'`, `'12h'`, `'7d'`, `'2w'`, `'1y'`, `'90 days'` (a bare number in a
 * string is milliseconds, as in `ms`). Returns whole seconds; throws on anything else,
 * so a typo fails when the auth config is read instead of at the first sign-in.
 */
export function parseDuration(input: string | number): number {
	if (typeof input === 'number' && Number.isFinite(input) && input > 0) return Math.floor(input);
	const match = String(input)
		.trim()
		.toLowerCase()
		.match(/^(\d+(?:\.\d+)?)\s*([a-z]*)$/);
	if (match) {
		const value = parseFloat(match[1]);
		const unit = match[2] === '' ? 'ms' : match[2];
		const factor = UNIT_SECONDS[unit];
		if (factor !== undefined) {
			const seconds = Math.floor(value * factor);
			if (seconds > 0) return seconds;
		}
	}
	throw new Error(`[kratosjs] Invalid lifetime "${input}" (use e.g. '15m', '12h', '7d', '2w')`);
}
