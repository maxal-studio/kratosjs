import type { Backoff } from './types.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Longest delay a backoff may ask for. */
const MAX_DELAY = 3650 * 24 * HOUR;

/**
 * The delay before try `attempt + 1`, after try `attempt` failed (or its worker was lost).
 * Default: 1 min × 4 per try, capped at 1 hour (about 1, 4, 16 and 60 minutes), with equal
 * jitter: half the delay is fixed, half random, so a burst of failures spreads out without any
 * delay dropping near zero. A backoff that gives no usable number (NaN, Infinity, undefined) gets
 * the default: the store could not schedule the retry.
 */
export function backoffDelay(
	backoff: Backoff | undefined,
	attempt: number,
	error: unknown,
	random = Math.random,
): number {
	let own: unknown;
	if (typeof backoff === 'function') own = backoff(attempt, error);
	else if (Array.isArray(backoff)) own = backoff.length ? backoff[Math.min(attempt, backoff.length) - 1] : 0;
	else own = backoff;
	if (typeof own === 'number' && Number.isFinite(own)) return Math.min(MAX_DELAY, Math.max(0, Math.floor(own)));
	const base = Math.min(HOUR, MINUTE * 4 ** Math.max(0, attempt - 1));
	return Math.floor(base / 2 + random() * (base / 2));
}
