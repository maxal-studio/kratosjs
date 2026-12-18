import crypto from 'crypto';

/** Limits on failed challenge answers (one-time codes, TOTP, …). */
export interface ChallengeAttemptLimits {
	/** Failed answers allowed for one challenge token before it is refused. Default 5. */
	perChallenge?: number;
	/** Failed answers allowed per user and challenge type within `windowSeconds`. Default 10. */
	perUser?: number;
	/** The per-user window in seconds. Default 900 (15 minutes). */
	windowSeconds?: number;
}

interface Counter {
	count: number;
	expiresAt: number;
}

/**
 * Counts failed challenge answers so a stolen password cannot be paired with a
 * brute-forced code. A challenge token is refused after `perChallenge` failures (signing
 * in again needs the password), and a user is refused for the rest of the window after
 * `perUser` failures across tokens.
 *
 * Counters live in this process's memory: a restart or another instance starts from zero,
 * which only loosens the limit. Expired counters are swept as new ones are written.
 */
export class ChallengeAttemptLimiter {
	readonly perChallenge: number;
	readonly perUser: number;
	readonly windowMs: number;
	private readonly tokens = new Map<string, Counter>();
	private readonly users = new Map<string, Counter>();

	constructor(limits: ChallengeAttemptLimits = {}) {
		this.perChallenge = positive(limits.perChallenge, 5);
		this.perUser = positive(limits.perUser, 10);
		this.windowMs = positive(limits.windowSeconds, 900) * 1000;
	}

	/**
	 * Which limit refuses another answer: `'user'` (too many wrong answers for the user in
	 * the window: wait), `'challenge'` (too many on this token, or it was used: sign in
	 * again), or null.
	 */
	blockedBy(token: string, userKey: string, now = Date.now()): 'user' | 'challenge' | null {
		if ((read(this.users, userKey, now)?.count ?? 0) >= this.perUser) return 'user';
		if ((read(this.tokens, tokenKey(token), now)?.count ?? 0) >= this.perChallenge) return 'challenge';
		return null;
	}

	/** Milliseconds until the user's counter ends (0 when there is none). */
	userRetryAfterMs(userKey: string, now = Date.now()): number {
		const counter = read(this.users, userKey, now);
		return counter ? Math.max(0, counter.expiresAt - now) : 0;
	}

	/** Whether another answer may be checked for this token and user. */
	isBlocked(token: string, userKey: string, now = Date.now()): boolean {
		return (
			(read(this.tokens, tokenKey(token), now)?.count ?? 0) >= this.perChallenge ||
			(read(this.users, userKey, now)?.count ?? 0) >= this.perUser
		);
	}

	/**
	 * Check the limits and count this answer in one synchronous step, before it is verified,
	 * so parallel requests can't all pass the check before any failure is recorded. The
	 * answer stays counted as a failure unless {@link recordSuccess} follows. Returns false
	 * (and counts nothing) when the token or the user is blocked, or the token was used.
	 */
	reserve(token: string, userKey: string, tokenTtlMs: number, now = Date.now()): boolean {
		if (this.isBlocked(token, userKey, now)) return false;
		this.recordFailure(token, userKey, tokenTtlMs, now);
		return true;
	}

	/** Record a wrong answer. `tokenTtlMs` keeps the token counter until the token expires. */
	recordFailure(token: string, userKey: string, tokenTtlMs: number, now = Date.now()): void {
		this.sweep(now);
		bump(this.tokens, tokenKey(token), now + tokenTtlMs, now);
		bump(this.users, userKey, now + this.windowMs, now);
	}

	/**
	 * A correct answer clears the user's counter and uses up the token until it expires
	 * (`tokenTtlMs`): a challenge token can't be answered twice.
	 */
	recordSuccess(token: string, userKey: string, tokenTtlMs = this.windowMs, now = Date.now()): void {
		this.sweep(now);
		this.tokens.set(tokenKey(token), { count: Number.POSITIVE_INFINITY, expiresAt: now + tokenTtlMs });
		this.users.delete(userKey);
	}

	private sweep(now: number): void {
		for (const map of [this.tokens, this.users]) {
			for (const [key, counter] of map) if (counter.expiresAt <= now) map.delete(key);
		}
	}
}

function positive(value: number | undefined, fallback: number): number {
	return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

function tokenKey(token: string): string {
	return crypto.createHash('sha256').update(token).digest('base64url');
}

function read(map: Map<string, Counter>, key: string, now: number): Counter | undefined {
	const counter = map.get(key);
	if (counter && counter.expiresAt <= now) {
		map.delete(key);
		return undefined;
	}
	return counter;
}

function bump(map: Map<string, Counter>, key: string, expiresAt: number, now: number): void {
	const counter = read(map, key, now);
	if (counter) counter.count += 1;
	else map.set(key, { count: 1, expiresAt });
}
