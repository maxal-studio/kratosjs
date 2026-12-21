import crypto from 'crypto';
import { MemoryRateLimitStore, type RateLimitStore } from '../http/rateLimit';

/** Limits on failed challenge answers (one-time codes, TOTP, …). */
export interface ChallengeAttemptLimits {
	/** Failed answers allowed for one challenge token before it is refused. Default 5. */
	perChallenge?: number;
	/** Failed answers allowed per user and challenge type within `windowSeconds`. Default 10. */
	perUser?: number;
	/** The per-user window in seconds. Default 900 (15 minutes). */
	windowSeconds?: number;
}

/** The answer to {@link ChallengeAttemptLimiter.reserve}. */
export type ChallengeAttemptReservation =
	| { allowed: true }
	| {
			allowed: false;
			/**
			 * `'user'`: too many wrong answers for the user in the window (wait `retryAfterMs`).
			 * `'challenge'`: too many on this token, or it was already answered (sign in again).
			 */
			reason: 'user' | 'challenge';
			/** Milliseconds until the user's window ends (0 for `'challenge'`). */
			retryAfterMs: number;
	  };

/**
 * Counts failed challenge answers so a stolen password cannot be paired with a
 * brute-forced code. A challenge token is refused after `perChallenge` failures (signing
 * in again needs the password), and a user is refused for the rest of the window after
 * `perUser` failures across tokens.
 *
 * The counts live in a {@link RateLimitStore}: core passes the auth store's counters
 * (`panel.auth().getStore().counters`, the app's database by default), so instances that
 * share the store share the limits. Every
 * check is an `increment`, which the store does atomically, so parallel answers on several
 * instances can't slip past a limit, and a token can be answered correctly only once.
 *
 * Keys: `<prefix>:user:<userKey>`, `<prefix>:token:<sha256>` and `<prefix>:used:<sha256>`
 * (the token itself is never stored).
 */
export class ChallengeAttemptLimiter {
	readonly perChallenge: number;
	readonly perUser: number;
	readonly windowMs: number;
	private readonly getStore: () => RateLimitStore;
	private readonly prefix: string;

	/**
	 * @param store where counts live, or a function that returns it (read on every call, so
	 *   a store set later is picked up). Default: a store in this process's memory.
	 * @param prefix the start of every key, so several limiters can share one store.
	 */
	constructor(
		limits: ChallengeAttemptLimits = {},
		store: RateLimitStore | (() => RateLimitStore) = new MemoryRateLimitStore(),
		prefix = 'challenge',
	) {
		this.perChallenge = positive(limits.perChallenge, 5);
		this.perUser = positive(limits.perUser, 10);
		this.windowMs = positive(limits.windowSeconds, 900) * 1000;
		this.getStore = typeof store === 'function' ? store : () => store;
		this.prefix = prefix;
	}

	/**
	 * Check the limits and count this answer before it is verified. The answer stays counted
	 * as a failure unless {@link recordSuccess} follows. A refused answer stays counted too: a
	 * fixed window keeps its end, and a decrement could land in the next window and lower it.
	 * `tokenTtlMs` keeps the token's count until the token expires (plus a minute, for the
	 * clocks of other instances).
	 */
	async reserve(token: string, userKey: string, tokenTtlMs: number): Promise<ChallengeAttemptReservation> {
		const store = this.getStore();
		const keys = this.keys(token, userKey);

		const user = await store.increment(keys.user, this.windowMs);
		if (user.count > this.perUser) {
			return { allowed: false, reason: 'user', retryAfterMs: Math.max(0, user.resetAt - Date.now()) };
		}
		if (await store.get(keys.used)) {
			return { allowed: false, reason: 'challenge', retryAfterMs: 0 };
		}
		const answers = await store.increment(keys.token, tokenWindow(tokenTtlMs));
		if (answers.count > this.perChallenge) {
			return { allowed: false, reason: 'challenge', retryAfterMs: 0 };
		}
		return { allowed: true };
	}

	/**
	 * A correct answer clears the user's count and uses up the token until it expires
	 * (`tokenTtlMs`). Returns false when the token had already been answered correctly
	 * (two right answers raced): the caller must refuse this one.
	 */
	async recordSuccess(token: string, userKey: string, tokenTtlMs: number = this.windowMs): Promise<boolean> {
		const store = this.getStore();
		const keys = this.keys(token, userKey);
		const used = await store.increment(keys.used, tokenWindow(tokenTtlMs));
		if (used.count > 1) return false;
		await store.reset(keys.user);
		return true;
	}

	private keys(token: string, userKey: string) {
		const hash = crypto.createHash('sha256').update(token).digest('base64url');
		return {
			user: `${this.prefix}:user:${userKey}`,
			token: `${this.prefix}:token:${hash}`,
			used: `${this.prefix}:used:${hash}`,
		};
	}
}

/**
 * A token's counts outlive the token by a minute: an instance whose clock is behind still
 * accepts the token after another instance's clock says it expired.
 */
function tokenWindow(tokenTtlMs: number): number {
	return Math.ceil(Math.max(1, tokenTtlMs)) + 60_000;
}

function positive(value: number | undefined, fallback: number): number {
	return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}
