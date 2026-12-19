/**
 * Rate limiting: a fixed-window counter per key, kept in a pluggable store.
 *
 * The default {@link MemoryRateLimitStore} counts in this process, which is right for one
 * instance. Several instances behind a load balancer must share counts: give the panel a
 * store backed by Redis (or your database) with `panel.http({ rateLimitStore })`. A store
 * only needs `increment`, `get` and `reset`; see {@link RateLimitStore}.
 */

/** One key's count in its current window. */
export interface RateLimitEntry {
	/** Hits in the current window. */
	count: number;
	/** When the window ends (epoch milliseconds). */
	resetAt: number;
}

/** Where rate-limit counts live. Implement it over Redis to share limits between instances. */
export interface RateLimitStore {
	/** Add one hit to `key` (starting a window of `windowMs` if none is open) and return its entry. */
	increment(key: string, windowMs: number): Promise<RateLimitEntry>;
	/** The key's entry without adding a hit, or null when no window is open. */
	get(key: string): Promise<RateLimitEntry | null>;
	/** Forget the key (e.g. after a successful sign-in). */
	reset(key: string): Promise<void>;
	/**
	 * Take back one hit (a counted sign-in that succeeded). Optional: without it, a
	 * successful sign-in keeps counting toward its IP's limit until the window ends.
	 */
	decrement?(key: string): Promise<void>;
}

/**
 * In-process store. Windows expire on read and in a sweep at most once a minute, so
 * memory stays bounded by the keys seen in the last window.
 */
export class MemoryRateLimitStore implements RateLimitStore {
	private readonly entries = new Map<string, RateLimitEntry>();
	private nextSweep = 0;

	async increment(key: string, windowMs: number): Promise<RateLimitEntry> {
		const now = Date.now();
		this.sweep(now);
		const current = this.read(key, now);
		if (current) {
			current.count += 1;
			return { ...current };
		}
		const entry = { count: 1, resetAt: now + windowMs };
		this.entries.set(key, entry);
		return { ...entry };
	}

	async get(key: string): Promise<RateLimitEntry | null> {
		const entry = this.read(key, Date.now());
		return entry ? { ...entry } : null;
	}

	async reset(key: string): Promise<void> {
		this.entries.delete(key);
	}

	async decrement(key: string): Promise<void> {
		const entry = this.read(key, Date.now());
		if (!entry) return;
		entry.count -= 1;
		if (entry.count <= 0) this.entries.delete(key);
	}

	private read(key: string, now: number): RateLimitEntry | undefined {
		const entry = this.entries.get(key);
		if (entry && entry.resetAt <= now) {
			this.entries.delete(key);
			return undefined;
		}
		return entry;
	}

	private sweep(now: number): void {
		if (now < this.nextSweep) return;
		this.nextSweep = now + 60_000;
		for (const [key, entry] of this.entries) if (entry.resetAt <= now) this.entries.delete(key);
	}
}

/** Limits for password sign-in, counted on failed attempts. */
export interface LoginAttemptLimits {
	/** Failed sign-ins allowed per identifier (email/username) in the window. Default 10. */
	perIdentifier?: number;
	/** Failed sign-ins allowed per client IP in the window. Default 100. */
	perIp?: number;
	/** Window length in seconds. Default 900 (15 minutes). */
	windowSeconds?: number;
}

/** Resolved login limits. */
export interface ResolvedLoginAttemptLimits {
	perIdentifier: number;
	perIp: number;
	windowMs: number;
}

export function resolveLoginAttemptLimits(limits: LoginAttemptLimits = {}): ResolvedLoginAttemptLimits {
	const positive = (value: number | undefined, fallback: number) =>
		typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
	return {
		perIdentifier: positive(limits.perIdentifier, 10),
		perIp: positive(limits.perIp, 100),
		windowMs: positive(limits.windowSeconds, 900) * 1000,
	};
}

/**
 * A store that keeps counting when `store` fails: each operation that throws (Redis down,
 * a timeout) runs on an in-process memory store instead, and `onError` is called at most
 * once a minute. Limits keep working during an outage (per process, as with the default
 * store) instead of every sign-in answering 500. Once `store` answers again, what was
 * counted in memory is added to its counts until that window ends, so an outage neither
 * resets a limit nor forgets a used sign-in step (other instances don't see it meanwhile).
 * The panel wraps the store given to `panel.http({ rateLimitStore })` with it.
 */
export function withMemoryFallback(
	store: RateLimitStore,
	onError: (error: unknown, operation: string) => void,
): RateLimitStore {
	const fallback = new MemoryRateLimitStore();
	let quietUntil = 0;
	const attempt = async <T>(operation: string, run: () => Promise<T>, local: () => Promise<T>): Promise<T> => {
		try {
			return await run();
		} catch (error) {
			const now = Date.now();
			if (now >= quietUntil) {
				quietUntil = now + 60_000;
				onError(error, operation);
			}
			return local();
		}
	};
	// The store's entry plus what this process counted in memory during an outage
	const merge = async (shared: RateLimitEntry | null, key: string): Promise<RateLimitEntry | null> => {
		const local = await fallback.get(key);
		if (!local) return shared;
		if (!shared) return local;
		return { count: shared.count + local.count, resetAt: Math.max(shared.resetAt, local.resetAt) };
	};
	return {
		increment: (key, windowMs) =>
			attempt(
				'increment',
				async () => (await merge(await store.increment(key, windowMs), key))!,
				() => fallback.increment(key, windowMs),
			),
		get: key =>
			attempt(
				'get',
				async () => merge(await store.get(key), key),
				() => fallback.get(key),
			),
		reset: async key => {
			await fallback.reset(key);
			await attempt(
				'reset',
				() => store.reset(key),
				async () => undefined,
			);
		},
		decrement: key =>
			attempt(
				'decrement',
				async () => {
					await store.decrement?.(key);
				},
				() => fallback.decrement(key),
			),
	};
}
