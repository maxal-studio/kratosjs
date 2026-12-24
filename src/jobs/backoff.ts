import type { Backoff } from './types.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * The delay before try `attempt + 1`, after try `attempt` failed (or its worker was lost).
 * Default: 1 min × 4 per try, capped at 1 hour (about 1, 4, 16 and 60 minutes), with equal
 * jitter: half the delay is fixed, half random, so a burst of failures spreads out without any
 * delay dropping near zero.
 */
export function backoffDelay(
	backoff: Backoff | undefined,
	attempt: number,
	error: unknown,
	random = Math.random,
): number {
	let base: number;
	if (typeof backoff === 'function') return Math.max(0, Math.floor(backoff(attempt, error)));
	if (typeof backoff === 'number') base = backoff;
	else if (Array.isArray(backoff)) base = backoff.length ? backoff[Math.min(attempt, backoff.length) - 1] : 0;
	else base = Math.min(HOUR, MINUTE * 4 ** Math.max(0, attempt - 1));
	if (Array.isArray(backoff) || typeof backoff === 'number') return Math.max(0, Math.floor(base));
	return Math.floor(base / 2 + random() * (base / 2));
}
