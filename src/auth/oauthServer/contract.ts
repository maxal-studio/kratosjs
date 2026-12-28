/**
 * The contract of an {@link OAuthServerStore} as a test suite, for a store of your own. Like
 * `runAuthStoreContract`, it does not import vitest: pass your `describe`, `it` and `expect`.
 */
import { randomBytes } from 'node:crypto';
import type { AuthStoreContractTestTools } from '../store/contract.js';
import type { OAuthServerStore, StoredOAuthGrant } from './store.js';

const MINUTE = 60_000;
const id = () => randomBytes(10).toString('hex');
/** A whole second: every database keeps it exactly. */
const now = () => new Date(Math.floor(Date.now() / 1000) * 1000);
const later = (ms: number) => new Date(now().getTime() + ms);

export function makeStoredGrant(overrides: Partial<StoredOAuthGrant> = {}): StoredOAuthGrant {
	return {
		id: id(),
		clientId: 'launcher',
		guard: 'app',
		userSource: 'players',
		userId: '7',
		scopes: ['library:read', 'library:write'],
		redirectUri: 'http://127.0.0.1:49152/callback',
		codeChallenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
		codeHash: id(),
		codeExpiresAt: later(MINUTE),
		codeUsedAt: null,
		version: 0,
		generation: 0,
		refreshSeed: id(),
		rotatedAt: null,
		access: [],
		createdAt: now(),
		lastUsedAt: null,
		expiresAt: later(MINUTE),
		endsAt: later(60 * MINUTE),
		...overrides,
	};
}

export function runOAuthServerStoreContract(
	name: string,
	makeStore: () => OAuthServerStore | Promise<OAuthServerStore>,
	{ describe, it, expect }: AuthStoreContractTestTools,
): void {
	describe(`OAuthServerStore contract: ${name}`, () => {
		it('keeps a grant as it was given', async () => {
			const store = await makeStore();
			const grant = makeStoredGrant();
			await store.create(grant);
			expect(await store.find(grant.id)).toEqual(grant);
			expect(await store.find(id())).toBe(null);
		});

		it('finds an id only in its own case', async () => {
			const store = await makeStore();
			await store.create(makeStoredGrant({ id: 'AbCdEfGhIjKlMnOpQrSt' }));
			expect(await store.find('abcdefghijklmnopqrst')).toBe(null);
		});

		it('advances a grant from the version it has, and counts up', async () => {
			const store = await makeStore();
			const grant = makeStoredGrant();
			await store.create(grant);
			const patch = {
				codeUsedAt: now(),
				generation: 1,
				rotatedAt: now(),
				access: [{ hash: 'h', expiresAt: Date.now(), scopes: ['library:read'] }],
				lastUsedAt: now(),
				expiresAt: later(30 * MINUTE),
			};
			expect(await store.advance(grant.id, 0, patch)).toBe(true);
			expect(await store.find(grant.id)).toEqual({ ...grant, ...patch, version: 1 });
			expect(await store.advance(grant.id, 0, { generation: 9 })).toBe(false);
			expect((await store.find(grant.id))!.generation).toBe(1);
			expect(await store.advance(id(), 0, patch)).toBe(false);
		});

		it('lets one of many parallel advances through', async () => {
			const store = await makeStore();
			const grant = makeStoredGrant();
			await store.create(grant);
			const results = await Promise.all(
				Array.from({ length: 12 }, (_, i) => store.advance(grant.id, 0, { generation: i + 1 })),
			);
			expect(results.filter(Boolean).length).toBe(1);
			const stored = (await store.find(grant.id))!;
			expect(stored.version).toBe(1);
			expect(results[stored.generation - 1]).toBe(true);
		});

		it('tells one of many parallel callers that it ended the grant', async () => {
			const store = await makeStore();
			const grant = makeStoredGrant();
			await store.create(grant);
			const results = await Promise.all(Array.from({ length: 8 }, () => store.delete(grant.id)));
			expect(results.filter(Boolean).length).toBe(1);
			expect(await store.find(grant.id)).toBe(null);
			expect(await store.advance(grant.id, 0, { generation: 1 })).toBe(false);
		});

		it('deletes a grant at a version only while it has it', async () => {
			const store = await makeStore();
			const grant = makeStoredGrant();
			await store.create(grant);
			await store.advance(grant.id, 0, { generation: 1 });
			expect(await store.delete(grant.id, 0)).toBe(false);
			expect(await store.delete(grant.id, 1)).toBe(true);
		});

		it('touches a grant at most once a minute, without counting it as a change', async () => {
			const store = await makeStore();
			const grant = makeStoredGrant();
			await store.create(grant);
			const first = now();
			await store.touch(grant.id, first);
			await store.touch(grant.id, new Date(first.getTime() + 30_000));
			expect(await store.find(grant.id)).toEqual({ ...grant, lastUsedAt: first });
			const next = new Date(first.getTime() + 2 * MINUTE);
			await store.touch(grant.id, next);
			expect((await store.find(grant.id))!.lastUsedAt).toEqual(next);
		});

		it("lists and ends a user's grants, oldest first, and nobody else's", async () => {
			const store = await makeStore();
			const second = makeStoredGrant({ createdAt: later(-MINUTE) });
			const first = makeStoredGrant({ createdAt: later(-2 * MINUTE), expiresAt: later(-MINUTE) });
			const other = makeStoredGrant({ userId: '8' });
			const source = makeStoredGrant({ userSource: 'admins' });
			for (const grant of [second, first, other, source]) await store.create(grant);
			const listed = await store.listForUser('players', '7');
			expect(listed.map(grant => grant.id)).toEqual([first.id, second.id]);
			expect(await store.deleteForUser('players', '7')).toBe(2);
			expect(await store.listForUser('players', '7')).toEqual([]);
			expect(await store.find(other.id)).toEqual(other);
			expect(await store.find(source.id)).toEqual(source);
		});

		it('prunes the expired grants only', async () => {
			const store = await makeStore();
			const gone = makeStoredGrant({ expiresAt: later(-1000) });
			const kept = makeStoredGrant();
			await store.create(gone);
			await store.create(kept);
			expect(await store.prune(new Date())).toBe(1);
			expect(await store.find(gone.id)).toBe(null);
			expect(await store.find(kept.id)).toEqual(kept);
		});
	});
}
