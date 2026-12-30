import type { AuthUser } from '../auth/types';
import { getRequestContext } from '../RequestContextStorage';
import type { NavigationBadge } from './types';

type BadgeResult = NavigationBadge | null | undefined;

interface Entry {
	expires: number;
	value: Promise<BadgeResult>;
}

/** Cached answers kept per resource or page (oldest dropped first). */
const MAX_ENTRIES_PER_SLUG = 500;

/**
 * Navigation badges of classes that set `navigationBadgeTtl` (seconds), cached per user
 * and locale. A write to a resource through the panel (create, update, delete, a
 * relation record) drops that resource's cached badges, and an action that asks for a
 * badge refresh drops them all, so the refresh that follows recomputes what changed and
 * answers the rest from the cache. Classes without a TTL are computed on every request.
 * Concurrent requests for the same badge share one computation.
 */
export class BadgeCache {
	private entries = new Map<string, Map<string, Entry>>();

	/** The badge from the cache while fresh, else (or with `fresh`) `compute()`, kept for `ttlSeconds`. */
	get(
		kind: 'resource' | 'page',
		slug: string,
		user: AuthUser | undefined,
		ttlSeconds: number | undefined,
		compute: () => Promise<BadgeResult>,
		fresh = false,
	): Promise<BadgeResult> {
		if (!ttlSeconds || ttlSeconds <= 0) return compute();

		const bucketKey = `${kind}:${slug}`;
		let bucket = this.entries.get(bucketKey);
		if (!bucket) {
			bucket = new Map();
			this.entries.set(bucketKey, bucket);
		}
		const key = JSON.stringify([user?.id ?? null, getRequestContext()?.activeLocale ?? null]);
		const now = Date.now();
		const cached = bucket.get(key);
		if (!fresh && cached && cached.expires > now) return cached.value;

		const value = compute();
		bucket.delete(key);
		bucket.set(key, { expires: now + ttlSeconds * 1000, value });
		if (bucket.size > MAX_ENTRIES_PER_SLUG) {
			bucket.delete(bucket.keys().next().value as string);
		}
		// A failed computation is not kept
		value.catch(() => {
			if (bucket.get(key)?.value === value) bucket.delete(key);
		});
		return value;
	}

	/** Drop the cached badges of what has this slug (a resource, a page or both), or all of them without one. */
	invalidate(slug?: string): void {
		if (slug === undefined) this.entries.clear();
		else for (const kind of ['resource', 'page']) this.entries.delete(`${kind}:${slug}`);
	}
}
