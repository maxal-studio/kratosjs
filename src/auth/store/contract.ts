/**
 * The auth store contract as a test suite: every `AuthStore` (the MikroORM store on SQL and
 * MongoDB, `MemoryAuthStore`, a store of your own) must pass it.
 *
 * ```ts
 * import { describe, it, expect } from 'vitest';
 * import { runAuthStoreContract } from '@maxal_studio/kratosjs';
 *
 * runAuthStoreContract('my store', async () => makeEmptyStore(), { describe, it, expect });
 * ```
 *
 * This module must NOT import vitest itself (it ships compiled to CommonJS): the calling test
 * file passes its own `describe`, `it` and `expect`, as for the HTTP contract suite.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { AuthStore, StoredIdentity, StoredSession, StoredToken } from './types.js';

/** The test-runner primitives the suite needs, injected by the calling test file. */
export interface AuthStoreContractTestTools {
	describe: (name: string, fn: () => void) => void;
	it: (name: string, fn: () => void | Promise<void>, timeout?: number) => void;
	expect: (actual: any) => any;
}

export interface AuthStoreContractOptions {
	/** Called after each test with the store `makeStore` returned (close or empty it). */
	closeStore?: (store: AuthStore) => void | Promise<void>;
	/** Timeout of each test in milliseconds. Default 20 000. */
	timeoutMs?: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const id = (prefix: string) => `${prefix}_${randomBytes(9).toString('base64url')}`;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** A whole second: every database keeps it exactly. */
const wholeSecond = (ms = Date.now()) => new Date(Math.floor(ms / 1000) * 1000);
const later = (base: Date, ms: number) => new Date(base.getTime() + ms);
const byKey = <T>(rows: T[], key: (row: T) => string) => [...rows].sort((a, b) => key(a).localeCompare(key(b)));

function session(overrides: Partial<StoredSession> = {}): StoredSession {
	const now = wholeSecond();
	return {
		idHash: id('sess'),
		guard: 'admin',
		userSource: 'admins',
		userId: '1',
		stage: 'active',
		createdAt: now,
		lastSeenAt: now,
		expiresAt: later(now, 2 * HOUR),
		absoluteExpiresAt: later(now, 12 * HOUR),
		confirmations: {},
		data: {},
		...overrides,
	};
}

function token(overrides: Partial<StoredToken> = {}): StoredToken {
	return {
		id: id('tok'),
		guard: 'api',
		userSource: 'players',
		userId: '7',
		name: 'CI',
		secretHash: id('hash'),
		abilities: [],
		createdAt: wholeSecond(),
		lastUsedAt: null,
		expiresAt: later(wholeSecond(), 90 * 24 * HOUR),
		...overrides,
	};
}

function identity(overrides: Partial<StoredIdentity> = {}): StoredIdentity {
	return {
		userSource: 'admins',
		provider: 'github',
		subject: id('sub'),
		userId: '1',
		emailAtLink: 'a@example.com',
		createdAt: wholeSecond(),
		...overrides,
	};
}

/**
 * Run the auth store contract. `makeStore` returns a store that holds no rows (called once per
 * test); `options.closeStore` runs after each test.
 */
export function runAuthStoreContract(
	name: string,
	makeStore: () => AuthStore | Promise<AuthStore>,
	test: AuthStoreContractTestTools,
	options: AuthStoreContractOptions = {},
): void {
	const { describe, expect } = test;
	const timeout = options.timeoutMs ?? 20_000;
	const it = (title: string, fn: (store: AuthStore) => Promise<void>) =>
		test.it(
			title,
			async () => {
				const store = await makeStore();
				try {
					await fn(store);
				} finally {
					await options.closeStore?.(store);
				}
			},
			timeout,
		);

	describe(`auth store contract: ${name}`, () => {
		describe('sessions', () => {
			it('creates and finds a session by its id hash', async store => {
				const s = session({
					stage: 'pending',
					confirmations: { password: 1_700_000_000_000 },
					data: { challenges: ['2fa-totp'], nested: { n: 1, list: [true, null, 'x'] } },
					ip: '203.0.113.9',
					userAgent: 'Mozilla/5.0 '.repeat(40),
				});
				await store.sessions.create(s);
				expect(await store.sessions.find(s.idHash)).toEqual(s);
				expect(await store.sessions.find(id('missing'))).toBeNull();
			});

			it('keeps optional fields optional and a null user id (an OAuth flow)', async store => {
				const s = session({ stage: 'flow', userId: null });
				await store.sessions.create(s);
				const found = await store.sessions.find(s.idHash);
				expect(found).toEqual(s);
				expect(found!.ip).toBeUndefined();
				expect(found!.userAgent).toBeUndefined();
				expect(found!.userId).toBeNull();
			});

			it('refuses a second session with the same id hash', async store => {
				const s = session();
				await store.sessions.create(s);
				await expect(store.sessions.create({ ...s, userId: '2' })).rejects.toThrow();
				expect((await store.sessions.find(s.idHash))!.userId).toBe('1');
			});

			it('touches at most once a minute', async store => {
				const s = session();
				await store.sessions.create(s);
				const extended = later(s.expiresAt, HOUR);
				await store.sessions.touch(s.idHash, later(s.lastSeenAt, 30_000), extended);
				let found = await store.sessions.find(s.idHash);
				expect(found!.lastSeenAt).toEqual(s.lastSeenAt);
				expect(found!.expiresAt).toEqual(s.expiresAt);

				const seen = later(s.lastSeenAt, 61_000);
				await store.sessions.touch(s.idHash, seen, extended);
				found = await store.sessions.find(s.idHash);
				expect(found!.lastSeenAt).toEqual(seen);
				expect(found!.expiresAt).toEqual(extended);

				// a minute after the last touch, not after the first
				await store.sessions.touch(s.idHash, later(seen, 59_000), later(extended, HOUR));
				expect((await store.sessions.find(s.idHash))!.expiresAt).toEqual(extended);
				await store.sessions.touch(id('missing'), seen, extended);
			});

			it('updates the fields of a patch and keeps the others', async store => {
				const s = session({ stage: 'pending', data: { step: 1 }, ip: '198.51.100.1' });
				await store.sessions.create(s);
				await store.sessions.update(s.idHash, {
					stage: 'active',
					userId: '42',
					data: { step: 2, afterAuthenticate: { org: 'x' } },
					confirmations: { totp: 123 },
				});
				expect(await store.sessions.find(s.idHash)).toEqual({
					...s,
					stage: 'active',
					userId: '42',
					data: { step: 2, afterAuthenticate: { org: 'x' } },
					confirmations: { totp: 123 },
				});
				await store.sessions.update(id('missing'), { stage: 'active' });
			});

			it('rotates: the new id keeps absoluteExpiresAt and confirmations, the old one works for graceMs', async store => {
				const old = session({ confirmations: { password: 1000, totp: 5000 } });
				await store.sessions.create(old);
				const next = session({
					absoluteExpiresAt: later(old.absoluteExpiresAt, 24 * HOUR),
					confirmations: { totp: 9000, emailCode: 7000 },
					data: { rotated: true },
				});
				const before = Date.now();
				await store.sessions.rotate(old.idHash, next, 10_000);
				const after = Date.now();

				expect(await store.sessions.find(next.idHash)).toEqual({
					...next,
					absoluteExpiresAt: old.absoluteExpiresAt,
					confirmations: { password: 1000, totp: 9000, emailCode: 7000 },
				});
				const graced = await store.sessions.find(old.idHash);
				expect(graced).not.toBeNull();
				expect(graced!.userId).toBe(old.userId);
				expect(graced!.rotatedAt).toBeInstanceOf(Date);
				expect((await store.sessions.find(next.idHash))!.rotatedAt).toBeUndefined();
				expect(graced!.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 10_000 - 1000);
				expect(graced!.expiresAt.getTime()).toBeLessThanOrEqual(after + 10_000 + 1000);

				// once the grace has passed, the old id is gone; the new one stays
				await store.prune(new Date(after + 12_000));
				expect(await store.sessions.find(old.idHash)).toBeNull();
				expect(await store.sessions.find(next.idHash)).not.toBeNull();
			});

			it('rotates without grace: the old id is gone at once', async store => {
				const old = session();
				await store.sessions.create(old);
				const next = session();
				await store.sessions.rotate(old.idHash, next, 0);
				expect(await store.sessions.find(old.idHash)).toBeNull();
				expect((await store.sessions.find(next.idHash))!.absoluteExpiresAt).toEqual(old.absoluteExpiresAt);
			});

			it('rotates once: of parallel rotations of one session, one makes a successor', async store => {
				const old = session();
				await store.sessions.create(old);
				const successors = Array.from({ length: 5 }, () => session());
				const results = await Promise.allSettled(
					successors.map(next => store.sessions.rotate(old.idHash, next, 10_000)),
				);
				expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
				const live = [];
				for (const next of successors) {
					if (await store.sessions.find(next.idHash)) live.push(next.idHash);
				}
				expect(live).toHaveLength(1);
				expect(live[0]).toBe(successors[results.findIndex(r => r.status === 'fulfilled')].idHash);
			});

			it('refuses to rotate a session that was already rotated (its grace makes no second successor)', async store => {
				const old = session();
				await store.sessions.create(old);
				await store.sessions.rotate(old.idHash, session(), 10_000);
				const again = session();
				await expect(store.sessions.rotate(old.idHash, again, 10_000)).rejects.toThrow();
				expect(await store.sessions.find(again.idHash)).toBeNull();
				// the successor can rotate in turn
				const next = (await store.sessions.listForUser(old.userSource, old.userId!)).find(
					s => s.idHash !== old.idHash,
				)!;
				await store.sessions.rotate(next.idHash, again, 0);
				expect(await store.sessions.find(again.idHash)).not.toBeNull();
			});

			it('never touches a rotated session: the old id ends with its grace', async store => {
				const old = session({ lastSeenAt: later(wholeSecond(), -50_000) });
				await store.sessions.create(old);
				await store.sessions.rotate(old.idHash, session(), 10_000);
				const graced = await store.sessions.find(old.idHash);
				await store.sessions.touch(old.idHash, later(wholeSecond(), 15_000), later(wholeSecond(), 2 * HOUR));
				const after = await store.sessions.find(old.idHash);
				expect(after!.expiresAt).toEqual(graced!.expiresAt);
				expect(after!.lastSeenAt).toEqual(graced!.lastSeenAt);
			});

			it('refuses to rotate a session that does not exist (it was signed out)', async store => {
				const next = session();
				await expect(store.sessions.rotate(id('missing'), next, 10_000)).rejects.toThrow();
				expect(await store.sessions.find(next.idHash)).toBeNull();
			});

			it('deletes one session', async store => {
				const a = session();
				const b = session();
				await store.sessions.create(a);
				await store.sessions.create(b);
				await store.sessions.delete(a.idHash);
				expect(await store.sessions.find(a.idHash)).toBeNull();
				expect(await store.sessions.find(b.idHash)).not.toBeNull();
				await store.sessions.delete(id('missing'));
			});

			it("deletes a user's sessions in one source only, by guard, except one", async store => {
				const mine = [
					session({ guard: 'admin' }),
					session({ guard: 'web', stage: 'pending' }),
					session({ guard: 'admin' }),
				];
				const otherSource = session({ userSource: 'players' }); // same id, other source
				const otherUser = session({ userId: '2' });
				for (const s of [...mine, otherSource, otherUser]) await store.sessions.create(s);

				expect(await store.sessions.deleteForUser('admins', '1', { guard: 'web' })).toBe(1);
				expect(await store.sessions.find(mine[1].idHash)).toBeNull();

				expect(await store.sessions.deleteForUser('admins', '1', { exceptIdHash: mine[0].idHash })).toBe(1);
				expect(await store.sessions.find(mine[0].idHash)).not.toBeNull();
				expect(await store.sessions.find(mine[2].idHash)).toBeNull();

				expect(await store.sessions.deleteForUser('admins', '1')).toBe(1);
				expect(await store.sessions.find(otherSource.idHash)).not.toBeNull();
				expect(await store.sessions.find(otherUser.idHash)).not.toBeNull();
				expect(await store.sessions.deleteForUser('admins', '1')).toBe(0);
			});

			it("lists a user's sessions of one source, every stage", async store => {
				const mine = [session({ guard: 'admin' }), session({ guard: 'web', stage: 'pending' })];
				for (const s of [...mine, session({ userSource: 'players' }), session({ userId: '2' })]) {
					await store.sessions.create(s);
				}
				const listed = await store.sessions.listForUser('admins', '1');
				expect(byKey(listed, s => s.idHash)).toEqual(byKey(mine, s => s.idHash));
				expect(await store.sessions.listForUser('admins', '404')).toEqual([]);
			});
		});

		describe('tokens', () => {
			it('creates and finds a token by its id', async store => {
				const t = token({ abilities: ['scores:write', 'scores:read'], expiresAt: null });
				await store.tokens.create(t);
				expect(await store.tokens.find(t.id)).toEqual(t);
				expect(await store.tokens.find(id('missing'))).toBeNull();
				await expect(store.tokens.create({ ...t, name: 'again' })).rejects.toThrow();
			});

			it('touches at most once a minute', async store => {
				const t = token();
				await store.tokens.create(t);
				const first = wholeSecond();
				await store.tokens.touch(t.id, first);
				expect((await store.tokens.find(t.id))!.lastUsedAt).toEqual(first);
				await store.tokens.touch(t.id, later(first, 30_000));
				expect((await store.tokens.find(t.id))!.lastUsedAt).toEqual(first);
				await store.tokens.touch(t.id, later(first, 61_000));
				expect((await store.tokens.find(t.id))!.lastUsedAt).toEqual(later(first, 61_000));
				await store.tokens.touch(id('missing'), first);
			});

			it("deletes, lists and counts a user's tokens in one source", async store => {
				const mine = [token({ guard: 'api' }), token({ guard: 'mobile' }), token({ guard: 'api' })];
				const otherSource = token({ userSource: 'admins' });
				const otherUser = token({ userId: '8' });
				for (const t of [...mine, otherSource, otherUser]) await store.tokens.create(t);

				expect(await store.tokens.countForUser('players', '7')).toBe(3);
				expect(byKey(await store.tokens.listForUser('players', '7'), t => t.id)).toEqual(
					byKey(mine, t => t.id),
				);

				await store.tokens.delete(mine[2].id);
				expect(await store.tokens.find(mine[2].id)).toBeNull();
				expect(await store.tokens.deleteForUser('players', '7', { guard: 'mobile' })).toBe(1);
				expect(await store.tokens.deleteForUser('players', '7')).toBe(1);
				expect(await store.tokens.countForUser('players', '7')).toBe(0);
				expect(await store.tokens.find(otherSource.id)).not.toBeNull();
				expect(await store.tokens.find(otherUser.id)).not.toBeNull();
			});
		});

		describe('identities', () => {
			it('creates and finds an identity; a duplicate (source, provider, subject) throws', async store => {
				const i = identity();
				await store.identities.create(i);
				expect(await store.identities.find(i.userSource, i.provider, i.subject)).toEqual(i);
				await expect(store.identities.create({ ...i, userId: '2' })).rejects.toThrow();
				expect((await store.identities.find(i.userSource, i.provider, i.subject))!.userId).toBe('1');
				expect(await store.identities.find(i.userSource, 'google', i.subject)).toBeNull();
			});

			it('compares subjects, token ids and session ids exactly (case and accents count)', async store => {
				const upper = identity({ subject: `Sub${id('X')}` });
				const lower = identity({ subject: upper.subject.toLowerCase(), userId: '2' });
				await store.identities.create(upper);
				expect(await store.identities.find(lower.userSource, lower.provider, lower.subject)).toBeNull();
				await store.identities.create(lower);
				expect((await store.identities.find(upper.userSource, upper.provider, upper.subject))!.userId).toBe(
					'1',
				);
				expect((await store.identities.find(lower.userSource, lower.provider, lower.subject))!.userId).toBe(
					'2',
				);
				const accented = identity({ subject: `e${id('s')}` });
				await store.identities.create(accented);
				expect(await store.identities.find('admins', 'github', `é${accented.subject.slice(1)}`)).toBeNull();

				const t = token({ id: `Tok${id('T')}` });
				await store.tokens.create(t);
				expect(await store.tokens.find(t.id.toLowerCase())).toBeNull();
				const s = session({ idHash: `Sess${id('S')}` });
				await store.sessions.create(s);
				expect(await store.sessions.find(s.idHash.toLowerCase())).toBeNull();
			});

			it('allows the same provider and subject in two user sources', async store => {
				const admin = identity({ emailAtLink: null });
				const player = identity({ userSource: 'players', subject: admin.subject, userId: '9' });
				await store.identities.create(admin);
				await store.identities.create(player);
				expect(await store.identities.find('admins', 'github', admin.subject)).toEqual(admin);
				expect(await store.identities.find('players', 'github', admin.subject)).toEqual(player);
			});

			it("lists and deletes a user's identities in one source", async store => {
				const mine = [identity(), identity({ provider: 'google' })];
				const otherSource = identity({ userSource: 'players' });
				for (const i of [...mine, otherSource, identity({ userId: '2' })]) await store.identities.create(i);
				expect(byKey(await store.identities.listForUser('admins', '1'), i => i.subject)).toEqual(
					byKey(mine, i => i.subject),
				);
				await store.identities.delete('admins', 'google', mine[1].subject);
				expect(await store.identities.find('admins', 'google', mine[1].subject)).toBeNull();
				expect(await store.identities.deleteForUser('admins', '1')).toBe(1);
				expect(await store.identities.listForUser('admins', '1')).toEqual([]);
				expect(await store.identities.find('players', 'github', otherSource.subject)).not.toBeNull();
			});
		});

		describe('deleteUser', () => {
			it("removes a user's sessions, tokens and identities in one call, and nobody else's", async store => {
				const mine = session({ userId: '5' });
				const minePending = session({ userId: '5', stage: 'pending' });
				const theirs = session({ userId: '6' });
				const otherSource = session({ userSource: 'players', userId: '5' });
				for (const s of [mine, minePending, theirs, otherSource]) await store.sessions.create(s);
				await store.tokens.create(token({ userSource: 'admins', userId: '5' }));
				await store.tokens.create(token({ userSource: 'admins', userId: '6' }));
				await store.identities.create(identity({ userId: '5' }));
				await store.identities.create(identity({ userId: '6' }));
				expect(await store.deleteUser('admins', '5')).toEqual({ sessions: 2, tokens: 1, identities: 1 });
				expect(await store.sessions.listForUser('admins', '5')).toEqual([]);
				expect(await store.tokens.listForUser('admins', '5')).toEqual([]);
				expect(await store.identities.listForUser('admins', '5')).toEqual([]);
				expect(await store.sessions.find(theirs.idHash)).not.toBeNull();
				expect(await store.sessions.find(otherSource.idHash)).not.toBeNull();
				expect(await store.tokens.listForUser('admins', '6')).toHaveLength(1);
				expect(await store.identities.listForUser('admins', '6')).toHaveLength(1);
			});
		});

		describe('codes', () => {
			const code = (overrides: Partial<Parameters<AuthStore['codes']['put']>[0]> = {}) => ({
				purpose: 'email-code',
				keyHash: id('key'),
				codeHash: id('code'),
				expiresAt: new Date(Date.now() + 10 * MINUTE),
				maxAttempts: 3,
				...overrides,
			});

			it('consumes the right code once, then it is missing', async store => {
				const c = code();
				await store.codes.put(c);
				const now = new Date();
				expect(await store.codes.consume(c.purpose, c.keyHash, c.codeHash, now)).toBe('ok');
				expect(await store.codes.consume(c.purpose, c.keyHash, c.codeHash, now)).toBe('missing');
				expect(await store.codes.consume(c.purpose, id('key'), c.codeHash, now)).toBe('missing');
			});

			it('counts wrong codes and locks after maxAttempts, even for the right code', async store => {
				const c = code({ maxAttempts: 3 });
				await store.codes.put(c);
				const now = new Date();
				for (let i = 0; i < 3; i++) {
					expect(await store.codes.consume(c.purpose, c.keyHash, id('wrong'), now)).toBe('wrong');
				}
				expect(await store.codes.consume(c.purpose, c.keyHash, c.codeHash, now)).toBe('locked');
				expect(await store.codes.consume(c.purpose, c.keyHash, id('wrong'), now)).toBe('locked');
			});

			it('answers expired for a code past its expiry', async store => {
				const c = code();
				await store.codes.put(c);
				const past = new Date(c.expiresAt.getTime() + MINUTE);
				expect(await store.codes.consume(c.purpose, c.keyHash, c.codeHash, past)).toBe('expired');
			});

			it('keeps the failure count when a new code replaces the old one', async store => {
				const first = code({ maxAttempts: 3 });
				await store.codes.put(first);
				const now = new Date();
				expect(await store.codes.consume(first.purpose, first.keyHash, id('wrong'), now)).toBe('wrong');
				expect(await store.codes.consume(first.purpose, first.keyHash, id('wrong'), now)).toBe('wrong');

				const second = { ...first, codeHash: id('code') };
				await store.codes.put(second);
				expect(await store.codes.consume(first.purpose, first.keyHash, first.codeHash, now)).toBe('wrong');
				expect(await store.codes.consume(first.purpose, first.keyHash, second.codeHash, now)).toBe('locked');
			});

			it('keeps a lock when a new code is put before the locked one expired', async store => {
				const c = code({ maxAttempts: 2 });
				await store.codes.put(c);
				const now = new Date();
				for (let i = 0; i < 2; i++) await store.codes.consume(c.purpose, c.keyHash, id('wrong'), now);
				const fresh = { ...c, codeHash: id('code'), expiresAt: new Date(Date.now() + 20 * MINUTE) };
				await store.codes.put(fresh);
				expect(await store.codes.consume(c.purpose, c.keyHash, fresh.codeHash, now)).toBe('locked');
			});

			// The bound on guessing over time: maxAttempts per code lifetime. Limits across codes are
			// the guards' (store.counters), not the codes'.
			it('starts the failure count over once the code expired', async store => {
				const c = code({ maxAttempts: 2, expiresAt: new Date(Date.now() + 300) });
				await store.codes.put(c);
				for (let i = 0; i < 2; i++) await store.codes.consume(c.purpose, c.keyHash, id('wrong'), new Date());
				expect(await store.codes.consume(c.purpose, c.keyHash, c.codeHash, new Date())).toBe('locked');
				await sleep(400);
				const fresh = { ...c, codeHash: id('code'), expiresAt: new Date(Date.now() + 10 * MINUTE) };
				await store.codes.put(fresh);
				expect(await store.codes.consume(c.purpose, c.keyHash, fresh.codeHash, new Date())).toBe('ok');
			});

			it('replaces the code: only the latest one is right', async store => {
				const first = code({ maxAttempts: 5 });
				await store.codes.put(first);
				const second = { ...first, codeHash: id('code') };
				await store.codes.put(second);
				const now = new Date();
				expect(await store.codes.consume(first.purpose, first.keyHash, first.codeHash, now)).toBe('wrong');
				expect(await store.codes.consume(first.purpose, first.keyHash, second.codeHash, now)).toBe('ok');
			});

			it('keeps purposes apart', async store => {
				const a = code({ purpose: 'email-code' });
				const b = code({ purpose: 'password-reset', keyHash: a.keyHash });
				await store.codes.put(a);
				await store.codes.put(b);
				const now = new Date();
				expect(await store.codes.consume(a.purpose, a.keyHash, b.codeHash, now)).toBe('wrong');
				expect(await store.codes.consume(b.purpose, b.keyHash, b.codeHash, now)).toBe('ok');
				expect(await store.codes.consume(a.purpose, a.keyHash, a.codeHash, now)).toBe('ok');
			});

			it('lets one of many parallel right answers through', async store => {
				const c = code();
				await store.codes.put(c);
				const now = new Date();
				const results = await Promise.all(
					Array.from({ length: 10 }, () => store.codes.consume(c.purpose, c.keyHash, c.codeHash, now)),
				);
				expect(results.filter(r => r === 'ok')).toHaveLength(1);
				expect(results.filter(r => r !== 'ok').every(r => r === 'missing')).toBe(true);
			});

			it('counts parallel wrong answers without going past maxAttempts', async store => {
				const c = code({ maxAttempts: 3 });
				await store.codes.put(c);
				const now = new Date();
				const results = await Promise.all(
					Array.from({ length: 10 }, () => store.codes.consume(c.purpose, c.keyHash, id('wrong'), now)),
				);
				expect(results.filter(r => r === 'wrong')).toHaveLength(3);
				expect(results.filter(r => r === 'locked')).toHaveLength(7);
				expect(await store.codes.consume(c.purpose, c.keyHash, c.codeHash, now)).toBe('locked');
			});
		});

		describe('counters (RateLimitStore)', () => {
			it('counts hits in a window', async store => {
				const key = id('login');
				const before = Date.now();
				const first = await store.counters.increment(key, MINUTE);
				const after = Date.now();
				expect(first.count).toBe(1);
				expect(first.resetAt).toBeGreaterThanOrEqual(before + MINUTE - 5);
				expect(first.resetAt).toBeLessThanOrEqual(after + MINUTE + 5);
				const second = await store.counters.increment(key, MINUTE);
				expect(second).toEqual({ count: 2, resetAt: first.resetAt });
				expect(await store.counters.get(key)).toEqual({ count: 2, resetAt: first.resetAt });
				expect(await store.counters.get(id('other'))).toBeNull();
			});

			it('resets and decrements', async store => {
				const key = id('login');
				await store.counters.increment(key, MINUTE);
				await store.counters.increment(key, MINUTE);
				expect(typeof store.counters.decrement).toBe('function');
				await store.counters.decrement!(key);
				expect((await store.counters.get(key))!.count).toBe(1);
				await store.counters.decrement!(key);
				expect(await store.counters.get(key)).toBeNull();
				await store.counters.decrement!(key);
				expect(await store.counters.get(key)).toBeNull();

				await store.counters.increment(key, MINUTE);
				await store.counters.reset(key);
				expect(await store.counters.get(key)).toBeNull();
				expect((await store.counters.increment(key, MINUTE)).count).toBe(1);
				await store.counters.reset(id('missing'));
			});

			it('starts a new window once the old one ended', async store => {
				const key = id('login');
				const first = await store.counters.increment(key, 200);
				await store.counters.increment(key, 200);
				await sleep(350);
				expect(await store.counters.get(key)).toBeNull();
				const next = await store.counters.increment(key, MINUTE);
				expect(next.count).toBe(1);
				expect(next.resetAt).toBeGreaterThan(first.resetAt);
			});

			it('counts parallel hits exactly', async store => {
				const key = id('login');
				const results = await Promise.all(
					Array.from({ length: 20 }, () => store.counters.increment(key, MINUTE)),
				);
				expect(Math.max(...results.map(r => r.count))).toBe(20);
				expect((await store.counters.get(key))!.count).toBe(20);
			});

			it('keeps keys apart, long ones too', async store => {
				const long = 'k'.repeat(600);
				await store.counters.increment(long, MINUTE);
				await store.counters.increment(long, MINUTE);
				await store.counters.increment(`${long}x`, MINUTE);
				expect((await store.counters.get(long))!.count).toBe(2);
				expect((await store.counters.get(`${long}x`))!.count).toBe(1);
			});

			it('keeps a key that looks like a hashed key apart from the long key it hashes', async store => {
				const long = 'k'.repeat(600);
				const lookalike = `sha256:${createHash('sha256').update(long).digest('hex')}`;
				await store.counters.increment(long, MINUTE);
				await store.counters.increment(lookalike, MINUTE);
				await store.counters.increment(lookalike, MINUTE);
				expect((await store.counters.get(long))!.count).toBe(1);
				expect((await store.counters.get(lookalike))!.count).toBe(2);
			});

			it('keeps keys that differ only in case apart', async store => {
				const key = id('Login');
				await store.counters.increment(key, MINUTE);
				expect(await store.counters.get(key.toLowerCase())).toBeNull();
			});
		});

		describe('prune', () => {
			it('deletes what expired by now: sessions of every stage, tokens, codes', async store => {
				const now = wholeSecond();
				const past = later(now, -MINUTE);
				const expired = [
					session({ expiresAt: past }),
					session({ stage: 'pending', expiresAt: past }),
					session({ stage: 'flow', userId: null, expiresAt: past }),
					session({ expiresAt: later(now, HOUR), absoluteExpiresAt: past }),
				];
				const live = session();
				for (const s of [...expired, live]) await store.sessions.create(s);

				const oldToken = token({ expiresAt: past });
				const forever = token({ expiresAt: null });
				const liveToken = token();
				for (const t of [oldToken, forever, liveToken]) await store.tokens.create(t);

				const oldCode = { purpose: 'email-code', keyHash: id('key'), codeHash: id('c'), maxAttempts: 3 };
				await store.codes.put({ ...oldCode, expiresAt: past });
				const liveCode = { ...oldCode, keyHash: id('key') };
				await store.codes.put({ ...liveCode, expiresAt: later(now, HOUR) });

				const result = await store.prune(now);
				expect(result).toMatchObject({ sessions: 4, tokens: 1, codes: 1 });
				for (const s of expired) expect(await store.sessions.find(s.idHash)).toBeNull();
				expect(await store.sessions.find(live.idHash)).not.toBeNull();
				expect(await store.tokens.find(oldToken.id)).toBeNull();
				expect(await store.tokens.find(forever.id)).not.toBeNull();
				expect(await store.tokens.find(liveToken.id)).not.toBeNull();
				expect(await store.codes.consume(oldCode.purpose, oldCode.keyHash, oldCode.codeHash, now)).toBe(
					'missing',
				);
				expect(await store.codes.consume(liveCode.purpose, liveCode.keyHash, liveCode.codeHash, now)).toBe(
					'ok',
				);
				expect(await store.prune(now)).toMatchObject({ sessions: 0, tokens: 0, codes: 0 });
			});
		});
	});
}
