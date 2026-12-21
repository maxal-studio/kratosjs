import { describe, expect, it } from 'vitest';
import { MemoryAuthStore, runAuthStoreContract } from '../src/http/testing';

/**
 * MemoryAuthStore (tests only) passes the same contract as the MikroORM store, run from the
 * `@maxal_studio/kratosjs/testing` subpath that adapter packages and apps import.
 */
runAuthStoreContract('MemoryAuthStore', () => new MemoryAuthStore(), { describe, it, expect });

describe('MemoryAuthStore beyond the contract', () => {
	it('stores counter keys over 255 characters as sha256:<hex>, like the MikroORM store', async () => {
		const store = new MemoryAuthStore();
		const long = 'k'.repeat(300);
		await store.counters.increment(long, 60_000);
		expect(store.counterKeys()).toEqual([expect.stringMatching(/^sha256:[0-9a-f]{64}$/)]);
		await store.counters.increment('short', 60_000);
		expect(store.counterKeys()).toContain('short');
	});

	it('returns copies: changing a found row changes nothing stored', async () => {
		const store = new MemoryAuthStore();
		const now = new Date();
		await store.sessions.create({
			idHash: 'h',
			guard: 'admin',
			userSource: 'default',
			userId: '1',
			stage: 'active',
			createdAt: now,
			lastSeenAt: now,
			expiresAt: new Date(now.getTime() + 60_000),
			absoluteExpiresAt: new Date(now.getTime() + 120_000),
			confirmations: {},
			data: { a: 1 },
		});
		const found = (await store.sessions.find('h'))!;
		found.data.a = 2;
		found.expiresAt.setTime(0);
		const again = (await store.sessions.find('h'))!;
		expect(again.data.a).toBe(1);
		expect(again.expiresAt.getTime()).toBe(now.getTime() + 60_000);
	});
});
