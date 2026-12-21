import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestClient, memoryUsers } from '../src/http/testing';
import { sessionGuard, tokenGuard } from '../src';
import { ALICE, BOB, startAuthPanel } from './authPanel';

/**
 * Token guard (5.0): personal access tokens `kjs_<id>_<secret>` sent as `Authorization: Bearer`,
 * with abilities, expiry, a cap per user, and the user checked on every request. Replaces the
 * 4.x access JWT as an API credential (it could not be revoked: Gamnoid #27).
 */
let ctx: Awaited<ReturnType<typeof startAuthPanel>>;
const admins = memoryUsers([ALICE, BOB]);

beforeAll(async () => {
	ctx = await startAuthPanel({
		auth: {
			users: { admins },
			guards: {
				admin: sessionGuard({ users: 'admins' }),
				api: tokenGuard({ users: 'admins', maxPerUser: 3, maxLifetime: '30d' }),
			},
			// A token minting a token: off the default fresh-auth list here (tokens are never fresh)
			freshAuth: { require: { 'tokens.create': false } },
		},
		configure: panel => {
			panel.route('post', '/api/scores', { guard: 'api', abilities: ['scores:write'] }, (req, reply) =>
				reply.json({ user: req.auth!.user.id, token: req.auth!.token!.name }),
			);
			panel.route('get', '/api/me', { guard: 'api' }, (req, reply) =>
				reply.json({ user: req.auth!.user.id, can: req.auth!.can('scores:write') }),
			);
			panel.route('post', '/api/form', { guard: 'api', body: 'form' }, (req, reply) =>
				reply.json({ user: req.auth!.user.id, body: req.body }),
			);
			panel.route('get', '/either', { guard: ['admin', 'api'] }, (req, reply) =>
				reply.json({ guard: req.auth!.guard }),
			);
			panel.route('post', '/api/tokens', { guard: ['admin', 'api'] }, async (req, reply) => {
				const body = req.body as { abilities?: string[] };
				const created = await panel.auth().tokens.create({
					guard: 'api',
					req,
					name: 'made by request',
					abilities: body.abilities ?? [],
					expiresIn: '1d',
				});
				reply.json({ id: created.id, abilities: created.abilities });
			});
		},
	});
});

afterAll(async () => {
	await ctx.stop();
});

afterEach(async () => {
	vi.restoreAllMocks();
	await ctx.panel.auth().revokeSessions({ id: 1 });
	await ctx.panel.auth().revokeSessions({ id: 2 });
	await ctx.store.counters.reset('token:create:admins:1');
	await ctx.store.counters.reset('token:create:admins:2');
});

const create = (abilities: string[] = ['scores:write'], userId = 1, expiresIn: string | number = '7d') =>
	ctx.panel.auth().tokens.create({ guard: 'api', user: { id: userId }, name: 'ci', abilities, expiresIn });

describe('tokenGuard: personal access tokens', () => {
	it('creates kjs_<id>_<40 base62> once, storing only a keyed hash', async () => {
		const token = await create();
		expect(token.plainText).toMatch(/^kjs_[A-Za-z0-9]{20}_[A-Za-z0-9]{40}$/);
		const [, id, secret] = token.plainText.split('_');
		expect(token.id).toBe(id);
		const row = await ctx.store.tokens.find(id);
		expect(row?.secretHash).toBeDefined();
		expect(row?.secretHash).not.toContain(secret);
		const listed = await ctx.panel.auth().tokens.list({ users: 'admins', id: 1 });
		expect(listed[0]).not.toHaveProperty('secretHash');
	});

	it('authenticates a route of the token guard with the ability it needs', async () => {
		const token = await create();
		const res = await createTestClient(ctx.panel)
			.withToken(token.plainText)
			.post('/api/scores', {}, { root: true });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ user: '1', token: 'ci' });
	});

	it('answers 403 missing_ability without the ability; abilities default to none', async () => {
		const token = await ctx.panel
			.auth()
			.tokens.create({ guard: 'api', user: { id: 1 }, name: 'none', expiresIn: '1d' });
		const client = createTestClient(ctx.panel).withToken(token.plainText);
		const res = await client.post('/api/scores', {}, { root: true });
		expect(res.status).toBe(403);
		expect((res.body as any).code).toBe('missing_ability');
		expect((await client.get('/api/me', { root: true })).body).toEqual({ user: '1', can: false });
	});

	it("grants everything only with an explicit '*'", async () => {
		const token = await create(['*']);
		const res = await createTestClient(ctx.panel)
			.withToken(token.plainText)
			.post('/api/scores', {}, { root: true });
		expect(res.status).toBe(200);
	});

	it('answers 401 once the token is revoked, and when it expired', async () => {
		const token = await create();
		const client = createTestClient(ctx.panel).withToken(token.plainText);
		expect((await client.get('/api/me', { root: true })).status).toBe(200);
		expect(await ctx.panel.auth().tokens.revoke(token.id)).toBe(true);
		expect((await client.get('/api/me', { root: true })).status).toBe(401);

		const short = await create(['scores:write'], 1, 60);
		const later = createTestClient(ctx.panel).withToken(short.plainText);
		expect((await later.get('/api/me', { root: true })).status).toBe(200);
		vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
		expect((await later.get('/api/me', { root: true })).status).toBe(401);
	});

	it('revokeSessions removes tokens too (unless { tokens: false })', async () => {
		const keep = await create();
		await ctx.panel.auth().revokeSessions({ id: 1 }, { tokens: false });
		expect(
			(await createTestClient(ctx.panel).withToken(keep.plainText).get('/api/me', { root: true })).status,
		).toBe(200);
		const result = await ctx.panel.auth().revokeSessions({ id: 1 });
		expect(result.tokens).toBe(1);
		expect(
			(await createTestClient(ctx.panel).withToken(keep.plainText).get('/api/me', { root: true })).status,
		).toBe(401);
	});

	it('answers 401 for a tampered secret, a wrong prefix and a token of a deleted user', async () => {
		const token = await create();
		const tampered = token.plainText.slice(0, -1) + (token.plainText.endsWith('a') ? 'b' : 'a');
		expect((await createTestClient(ctx.panel).withToken(tampered).get('/api/me', { root: true })).status).toBe(401);
		const prefixed = token.plainText.replace(/^kjs_/, 'abc_');
		expect((await createTestClient(ctx.panel).withToken(prefixed).get('/api/me', { root: true })).status).toBe(401);
		const bobs = await create(['scores:write'], 2);
		admins.remove(2);
		try {
			expect(
				(await createTestClient(ctx.panel).withToken(bobs.plainText).get('/api/me', { root: true })).status,
			).toBe(401);
		} finally {
			admins.add(BOB);
		}
	});

	it('never falls back to the cookie when the Authorization header is there', async () => {
		const client = createTestClient(ctx.panel);
		await client.login({ email: ALICE.email, password: 'alice-password' });
		expect((await client.get('/either', { root: true })).body).toEqual({ guard: 'admin' });
		const res = await client.get('/either', { root: true, headers: { Authorization: 'Bearer kjs_bad_bad' } });
		expect(res.status).toBe(401);
		const token = await create();
		const both = await client.get('/either', {
			root: true,
			headers: { Authorization: `Bearer ${token.plainText}` },
		});
		expect(both.body).toEqual({ guard: 'api' });
	});

	it('refuses a token on the admin API and on session-only routes', async () => {
		const token = await create(['*']);
		const client = createTestClient(ctx.panel).withToken(token.plainText);
		expect((await client.get('/meta')).status).toBe(401);
		expect((await client.post('/global-search', { query: 'a' })).status).toBe(401);
	});

	it('needs no CSRF token: a bearer token is not sent by browsers on their own', async () => {
		const token = await create();
		const res = await fetch(ctx.url('/api/scores'), {
			method: 'POST',
			headers: { Authorization: `Bearer ${token.plainText}`, 'Content-Type': 'application/json' },
			body: '{}',
		});
		expect(res.status).toBe(200);
	});
});

describe('tokenGuard: review (G1b)', () => {
	it('takes a bearer token on a form route without a CSRF token (the form CSRF step left it to the auth step)', async () => {
		const token = await create();
		const res = await fetch(ctx.url('/api/form'), {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${token.plainText}`,
				'Content-Type': 'application/x-www-form-urlencoded',
			},
			body: 'name=Ada',
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ user: '1', body: { name: 'Ada' } });
		// Without a token the form route still answers 401 (a cookie write still needs its CSRF token)
		const anonymous = await fetch(ctx.url('/api/form'), {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: ctx.url('') },
			body: 'name=Ada',
		});
		expect(anonymous.status).not.toBe(200);
	});

	it('answers 401 (never 500) for malformed bearer tokens', async () => {
		const token = await create();
		const [, id, secret] = token.plainText.split('_');
		const malformed = [
			'Bearer',
			'Bearer ',
			'Bearer kjs',
			'Bearer kjs__',
			`Bearer kjs_${id}`,
			`Bearer kjs_${id}_${secret}_extra`,
			`Bearer kjs_${id}_${secret.slice(1)}`,
			`Bearer kjs_${id}_${secret}x`,
			`Bearer KJS_${id}_${secret}`,
			`Bearer kjs_${id.toLowerCase()}_${secret}`,
			`Bearer kjs_${id}_${secret.slice(0, 39)}!`,
			`Bearer kjs_${'a'.repeat(5000)}_${secret}`,
			`Bearer kjs_${id}_${secret} trailing`,
			`Bearer kjs_${id}%5F${secret}`,
		];
		for (const header of malformed) {
			const res = await fetch(ctx.url('/api/me'), { headers: { Authorization: header } });
			expect({ header, status: res.status }).toEqual({ header, status: 401 });
		}
		// The genuine token still works (lowercase scheme too)
		const ok = await fetch(ctx.url('/api/me'), { headers: { Authorization: `bearer ${token.plainText}` } });
		expect(ok.status).toBe(200);
	});
});

describe('tokens.create rules', () => {
	it('needs an expiry, within maxLifetime', async () => {
		await expect(
			ctx.panel.auth().tokens.create({ guard: 'api', user: { id: 1 }, name: 'forever' }),
		).rejects.toMatchObject({ code: 'token_expiry_required' });
		await expect(create([], 1, '31d')).rejects.toMatchObject({ code: 'token_lifetime_too_long' });
	});

	it('caps the tokens a user holds (maxPerUser)', async () => {
		await create();
		await create();
		await create();
		await expect(create()).rejects.toMatchObject({ code: 'too_many_tokens' });
	});

	it('a token can only grant the abilities it holds', async () => {
		const limited = await create(['scores:write']);
		const client = createTestClient(ctx.panel).withToken(limited.plainText);
		const ok = await client.post('/api/tokens', { abilities: ['scores:write'] }, { root: true });
		expect(ok.status).toBe(200);
		const wider = await client.post('/api/tokens', { abilities: ['scores:write', 'users:delete'] }, { root: true });
		expect(wider.status).toBe(403);
		expect((wider.body as any).code).toBe('token_abilities_not_held');
	});

	it('limits a user to 10 token creations an hour (store counters)', async () => {
		const many = Array.from({ length: 10 }, async () => {
			const token = await create();
			await ctx.panel.auth().tokens.revoke(token.id);
		});
		// Sequentially: the cap is 3 held tokens
		for (const step of many) await step.catch(() => undefined);
		await expect(create()).rejects.toMatchObject({ code: 'too_many_attempts' });
		expect(ctx.store.counterKeys().some(key => key.startsWith('token:create:admins:1'))).toBe(true);
	});

	it('a user revoking their own token cannot revoke another user’s', async () => {
		const bobs = await create([], 2);
		expect(await ctx.panel.auth().tokens.revoke(bobs.id, { id: 1 })).toBe(false);
		expect(await ctx.panel.auth().tokens.revoke(bobs.id, { id: 2 })).toBe(true);
	});

	it('emits token_created and token_revoked with ids, never the secret', async () => {
		const events: unknown[] = [];
		const offA = ctx.panel.auth().on('token_created', event => void events.push(event));
		const offB = ctx.panel.auth().on('token_revoked', event => void events.push(event));
		const token = await create([], 2);
		await ctx.panel.auth().tokens.revoke(token.id);
		offA();
		offB();
		expect(events).toEqual([
			{ guard: 'api', userSource: 'admins', userId: '2', tokenId: token.id, name: 'ci', abilities: [] },
			{ guard: 'api', userSource: 'admins', userId: '2', tokenId: token.id },
		]);
		expect(JSON.stringify(events)).not.toContain(token.plainText.split('_')[2]);
	});
});
