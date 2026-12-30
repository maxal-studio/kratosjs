import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { memoryUsers, MemoryAuthStore, createTestClient } from '../src/http/testing';
import { Panel, sessionGuard } from '../src';
import { ALICE, BOB, SECRET, setCookies, startAuthPanel } from './authPanel';

/**
 * Session guard (5.0, plan section 3): an opaque session id in an HttpOnly cookie, the session
 * row in the auth store, the user loaded and checked on every request. Replaces 4.x JWTs,
 * which could not be revoked (Gamnoid #27) and refreshed statelessly (#4).
 */
let ctx: Awaited<ReturnType<typeof startAuthPanel>>;
let active = new Set<string>(['1', '2']);

beforeAll(async () => {
	ctx = await startAuthPanel({
		configure: panel => {
			panel.route('get', '/whoami', { auth: 'required' }, (req, reply) =>
				reply.json({ id: req.auth!.user.id, guard: req.auth!.guard, source: req.auth!.userSource }),
			);
			panel.route('post', '/write', { auth: 'required' }, (_req, reply) => reply.json({ ok: true }));
			panel.route('post', '/rotate', { auth: 'required' }, async (req, reply) => {
				reply.json({ csrfToken: await panel.auth().rotateSession(req, reply) });
			});
		},
	});
});

afterAll(async () => {
	await ctx.stop();
});

afterEach(() => {
	vi.restoreAllMocks();
	active = new Set(['1', '2']);
});

describe('sessionGuard: sign-in, /me, logout', () => {
	it('signs in with an HttpOnly, SameSite=Strict, Path=/ session cookie and no readable token', async () => {
		const client = ctx.client();
		const session = await client.login({ email: ALICE.email, password: 'alice-password' });
		expect(session.status).toBe(200);
		expect(session.user).toMatchObject({ id: '1', email: ALICE.email });
		expect(typeof session.csrfToken).toBe('string');
		const cookies = setCookies(session.headers);
		const line = cookies.kratos_admin_session;
		expect(line).toBeDefined();
		expect(line).toMatch(/HttpOnly/i);
		expect(line).toMatch(/SameSite=Strict/i);
		expect(line).toMatch(/Path=\//);
		expect(client.cookie('kratos_admin_session')).toMatch(/^[A-Za-z0-9_-]{43}$/);
		// Nothing a script can read: every cookie is HttpOnly
		for (const value of session.headers.getSetCookie()) expect(value).toMatch(/HttpOnly/i);
		expect(JSON.stringify(session.body)).not.toContain(client.cookie('kratos_admin_session')!);
	});

	it('answers /auth/me with the user and the session CSRF token, 401 when signed out', async () => {
		const client = ctx.client();
		const signedOut = await client.get('/auth/me');
		expect(signedOut.status).toBe(401);
		expect((signedOut.body as any).details.csrfToken).toEqual(expect.any(String));
		const session = await client.login({ email: ALICE.email, password: 'alice-password' });
		const me = await client.get<{ user: { id: string }; csrfToken: string }>('/auth/me');
		expect(me.status).toBe(200);
		expect(me.body.user.id).toBe('1');
		expect(me.body.csrfToken).toBe(session.csrfToken);
	});

	it('sets req.auth with the guard and the user source', async () => {
		const client = ctx.client();
		await client.login({ email: BOB.email, password: 'bob-password' });
		const res = await client.get('/whoami', { root: true });
		expect(res.body).toEqual({ id: '2', guard: 'admin', source: 'admins' });
	});

	it('logs out: the session is deleted and the old cookie no longer works', async () => {
		const client = ctx.client();
		await client.login({ email: ALICE.email, password: 'alice-password' });
		const cookie = client.cookie('kratos_admin_session')!;
		const out = await client.post('/auth/logout');
		expect(out.status).toBe(200);
		expect(client.cookie('kratos_admin_session')).toBeUndefined();
		const replay = await fetch(ctx.url('/whoami'), { headers: { Cookie: `kratos_admin_session=${cookie}` } });
		expect(replay.status).toBe(401);
	});

	it('logs out everywhere: every session of the user in the source ends', async () => {
		const one = ctx.client();
		const two = ctx.client();
		await one.login({ email: ALICE.email, password: 'alice-password' });
		await two.login({ email: ALICE.email, password: 'alice-password' });
		expect((await two.get('/whoami', { root: true })).status).toBe(200);
		expect((await one.post('/auth/logout', { everywhere: true })).status).toBe(200);
		expect((await two.get('/whoami', { root: true })).status).toBe(401);
	});

	it('refuses a logout without the CSRF token (419)', async () => {
		const client = ctx.client();
		await client.login({ email: ALICE.email, password: 'alice-password' });
		const res = await client.post('/auth/logout', {}, { csrf: false });
		expect(res.status).toBe(419);
		expect((await client.get('/whoami', { root: true })).status).toBe(200);
	});
});

describe('sessionGuard: revocation and the user on every request (Gamnoid #27)', () => {
	it('revokeSessions ends the session on the very next request', async () => {
		const client = ctx.client();
		await client.login({ email: ALICE.email, password: 'alice-password' });
		expect((await client.get('/whoami', { root: true })).status).toBe(200);
		const result = await ctx.panel.auth().revokeSessions({ users: 'admins', id: 1 });
		expect(result.sessions).toBeGreaterThanOrEqual(1);
		expect((await client.get('/whoami', { root: true })).status).toBe(401);
	});

	it('a user canSignIn refuses after sign-in is refused on the next request', async () => {
		const store = new MemoryAuthStore();
		const users = memoryUsers([ALICE], { canSignIn: user => active.has(String(user.id)) });
		const local = await startAuthPanel({
			store,
			auth: { users: { admins: users }, guards: { admin: sessionGuard({ users: 'admins' }) } },
			configure: panel =>
				panel.route('get', '/whoami', { auth: 'required' }, (req, reply) =>
					reply.json({ id: req.auth!.user.id }),
				),
		});
		try {
			const client = local.client();
			await client.login({ email: ALICE.email, password: 'alice-password' });
			expect((await client.get('/whoami', { root: true })).status).toBe(200);
			active.delete('1');
			expect((await client.get('/whoami', { root: true })).status).toBe(401);
		} finally {
			await local.stop();
		}
	});

	it('a deleted user is signed out on the next request', async () => {
		const client = ctx.client();
		await client.login({ email: BOB.email, password: 'bob-password' });
		ctx.admins.remove(2);
		try {
			expect((await client.get('/whoami', { root: true })).status).toBe(401);
		} finally {
			ctx.admins.add(BOB);
		}
	});

	it('emits session_revoked with ids only', async () => {
		const events: unknown[] = [];
		const off = ctx.panel.auth().on('session_revoked', event => {
			events.push(event);
		});
		await ctx.panel.auth().revokeSessions({ id: 2 });
		off();
		expect(events).toEqual([{ userSource: 'admins', userId: '2', sessions: expect.any(Number), tokens: 0 }]);
	});
});

describe('sessionGuard: lifecycle', () => {
	it('rotates the id on sign-in: a second sign-in gets a new id and the old one stops working', async () => {
		const client = ctx.client();
		await client.login({ email: ALICE.email, password: 'alice-password' });
		const first = client.cookie('kratos_admin_session')!;
		await client.login({ email: ALICE.email, password: 'alice-password' });
		const second = client.cookie('kratos_admin_session')!;
		expect(second).not.toBe(first);
		const replay = await fetch(ctx.url('/whoami'), { headers: { Cookie: `kratos_admin_session=${first}` } });
		expect(replay.status).toBe(401);
	});

	it('rotateSession gives a new id; the old one works for 10 seconds only', async () => {
		const client = ctx.client();
		await client.login({ email: ALICE.email, password: 'alice-password' });
		const old = client.cookie('kratos_admin_session')!;
		const before = await client.csrfToken();
		const rotated = await client.post<{ csrfToken: string }>('/rotate', {}, { root: true });
		expect(rotated.status).toBe(200);
		expect(rotated.body.csrfToken).toEqual(expect.any(String));
		expect(rotated.body.csrfToken).not.toBe(before);
		expect(client.cookie('kratos_admin_session')).not.toBe(old);
		const graced = await fetch(ctx.url('/whoami'), { headers: { Cookie: `kratos_admin_session=${old}` } });
		expect(graced.status).toBe(200);
		const now = Date.now();
		vi.spyOn(Date, 'now').mockReturnValue(now + 16_000);
		const late = await fetch(ctx.url('/whoami'), { headers: { Cookie: `kratos_admin_session=${old}` } });
		expect(late.status).toBe(401);
		expect((await client.get('/whoami', { root: true })).status).toBe(200);
	});

	it('ends a session after 2 hours idle and 12 hours in all', async () => {
		const client = ctx.client();
		await client.login({ email: ALICE.email, password: 'alice-password' });
		const now = Date.now();
		const clock = vi.spyOn(Date, 'now');
		clock.mockReturnValue(now + 90 * 60_000);
		expect((await client.get('/whoami', { root: true })).status).toBe(200); // touched: idle restarts
		clock.mockReturnValue(now + 200 * 60_000);
		expect((await client.get('/whoami', { root: true })).status).toBe(200);
		clock.mockReturnValue(now + 200 * 60_000 + 2 * 3600_000 + 10_000);
		expect((await client.get('/whoami', { root: true })).status).toBe(401);

		// Requests of a timer in the page are answered, but do not keep the session alive
		const left = ctx.client();
		clock.mockReturnValue(now);
		await left.login({ email: ALICE.email, password: 'alice-password' });
		const byItself = { root: true, headers: { 'X-KratosJs-Background': '1' } };
		clock.mockReturnValue(now + 90 * 60_000);
		expect((await left.get('/whoami', byItself)).status).toBe(200);
		clock.mockReturnValue(now + 125 * 60_000);
		expect((await left.get('/whoami', byItself)).status).toBe(401);

		const other = ctx.client();
		clock.mockReturnValue(now);
		await other.login({ email: BOB.email, password: 'bob-password' });
		for (let hour = 1; hour <= 11; hour++) {
			clock.mockReturnValue(now + hour * 3600_000);
			expect((await other.get('/whoami', { root: true })).status).toBe(200);
		}
		clock.mockReturnValue(now + 12 * 3600_000 + 10_000);
		expect((await other.get('/whoami', { root: true })).status).toBe(401);
	});

	it('ignores 4.x JWT cookies and clears them on the first answer', async () => {
		const res = await fetch(ctx.url('/kratosjs/api/auth/me'), {
			headers: { Cookie: 'kratosjs_access_token=eyJhbGciOiJIUzI1NiJ9.e30.x; kratosjs_refresh_token=old' },
		});
		expect(res.status).toBe(401);
		const cleared = setCookies(res.headers);
		expect(cleared.kratosjs_access_token).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/i);
		expect(cleared.kratosjs_refresh_token).toMatch(/Path=\/kratosjs\/api\/auth\/refresh/);
	});

	it('has no /auth/refresh route any more', async () => {
		const client = ctx.client();
		await client.login({ email: ALICE.email, password: 'alice-password' });
		expect((await client.post('/auth/refresh')).status).toBe(404);
	});

	it('uses a __Host- Secure cookie on https (through trustProxy)', async () => {
		const local = await startAuthPanel({ configure: panel => panel.http({ trustProxy: true }) });
		try {
			const csrf = await fetch(local.url('/kratosjs/api/auth/csrf'), {
				headers: { 'X-Forwarded-Proto': 'https' },
			});
			const flow = setCookies(csrf.headers)['__Host-kratos_flow'];
			expect(flow).toMatch(/Secure/);
			const { csrfToken } = (await csrf.json()) as { csrfToken: string };
			const login = await fetch(local.url('/kratosjs/api/auth/login'), {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					'X-Forwarded-Proto': 'https',
					Origin: 'https://127.0.0.1',
					'X-Forwarded-Host': '127.0.0.1',
					'X-Kratos-CSRF': csrfToken,
					Cookie: flow.split(';')[0],
				},
				body: JSON.stringify({ provider: 'password', email: ALICE.email, password: 'alice-password' }),
			});
			expect(login.status).toBe(200);
			const line = setCookies(login.headers)['__Host-kratos_admin_session'];
			expect(line).toMatch(/Secure/);
			expect(line).toMatch(/Path=\//);
			expect(line).not.toMatch(/Domain=/i);
		} finally {
			await local.stop();
		}
	});
});

describe('sessionGuard: two guards with two user sources', () => {
	it('keeps the same user id in two sources apart', async () => {
		const players = memoryUsers([
			{ id: 1, email: 'player@example.com', name: 'Player', password: 'player-password' },
		]);
		const local = await startAuthPanel({
			auth: {
				users: { admins: memoryUsers([ALICE]), players },
				guards: { admin: sessionGuard({ users: 'admins' }), web: sessionGuard({ users: 'players' }) },
			},
			configure: panel => {
				panel.route('get', '/play', { guard: 'web' }, (req, reply) =>
					reply.json({ id: req.auth!.user.id, source: req.auth!.userSource, email: req.auth!.user.email }),
				);
				panel.route('get', '/admin-only', { auth: 'required' }, (req, reply) =>
					reply.json({ email: req.auth!.user.email }),
				);
			},
		});
		try {
			const player = createTestClient(local.panel);
			const session = await player.login({
				guard: 'web',
				email: 'player@example.com',
				password: 'player-password',
			});
			expect(session.user).toMatchObject({ id: '1', email: 'player@example.com' });
			expect(player.cookie('kratos_web_session')).toBeDefined();
			expect(player.cookie('kratos_admin_session')).toBeUndefined();
			expect((await player.get('/play', { root: true })).body).toEqual({
				id: '1',
				source: 'players',
				email: 'player@example.com',
			});
			// Player 1 is not admin 1
			expect((await player.get('/admin-only', { root: true })).status).toBe(401);
			// A player's password does not sign into the admin guard
			await expect(player.login({ email: 'player@example.com', password: 'player-password' })).rejects.toThrow(
				/401/,
			);
			// The admin session cookie value pasted into the web cookie is refused (guard mismatch)
			const admin = createTestClient(local.panel);
			await admin.login({ email: ALICE.email, password: 'alice-password' });
			const pasted = await fetch(local.url('/play'), {
				headers: { Cookie: `kratos_web_session=${admin.cookie('kratos_admin_session')}` },
			});
			expect(pasted.status).toBe(401);
			// Revoking player 1 leaves admin 1 signed in
			await local.panel.auth().revokeSessions({ users: 'players', id: 1 });
			expect((await player.get('/play', { root: true })).status).toBe(401);
			expect((await admin.get('/admin-only', { root: true })).status).toBe(200);
		} finally {
			await local.stop();
		}
	});
});

describe('sessionGuard: credential precedence', () => {
	it('an Authorization header means tokens only: a valid cookie does not rescue a bad token', async () => {
		const client = ctx.client();
		await client.login({ email: ALICE.email, password: 'alice-password' });
		const res = await client.get('/whoami', { root: true, headers: { Authorization: 'Bearer nope' } });
		expect(res.status).toBe(401);
	});

	it('the panel API takes no bearer token, even a valid one', async () => {
		const token = await ctx.panel.auth().tokens.create({ user: { id: 1 }, name: 'ci', expiresIn: '1d' });
		const res = await createTestClient(ctx.panel).withToken(token.plainText).get('/meta');
		// /meta is optional auth: an Authorization header the panel guard cannot use is refused
		expect(res.status).toBe(401);
	});

	it('actingAs signs a client in without a password', async () => {
		const client = await ctx.client().actingAs({ id: 2 });
		expect((await client.get('/whoami', { root: true })).body).toMatchObject({ id: '2' });
		expect((await client.post('/write', {}, { root: true })).status).toBe(200);
	});

	it('emits signed_in and signed_out with ids only', async () => {
		const events: Array<[string, unknown]> = [];
		const offIn = ctx.panel.auth().on('signed_in', event => void events.push(['in', event]));
		const offOut = ctx.panel.auth().on('signed_out', event => void events.push(['out', event]));
		const client = ctx.client();
		await client.login({ email: ALICE.email, password: 'alice-password' });
		await client.post('/auth/logout');
		offIn();
		offOut();
		expect(events).toEqual([
			['in', { guard: 'admin', userSource: 'admins', userId: '1', method: 'password', ip: expect.any(String) }],
			['out', { guard: 'admin', userSource: 'admins', userId: '1', everywhere: false, ip: expect.any(String) }],
		]);
		expect(JSON.stringify(events)).not.toContain('alice-password');
	});
});

describe('sessionGuard: review (G1b)', () => {
	it('treats an Authorization header of another scheme (Basic, from a password-protected proxy) as no token', async () => {
		const client = ctx.client();
		await client.login({ email: ALICE.email, password: 'alice-password' });
		const basic = { Authorization: `Basic ${Buffer.from('staging:pass').toString('base64')}` };
		expect((await client.get('/whoami', { root: true, headers: basic })).body).toMatchObject({ id: '1' });
		expect((await client.post('/write', {}, { root: true, headers: basic })).status).toBe(200);
		expect((await client.get('/meta', { headers: basic })).status).toBe(200);
		// Signed out it is still a 401 for a missing session, not an invalid token
		const anonymous = await ctx.client().get<{ code: string }>('/whoami', { root: true, headers: basic });
		expect(anonymous.status).toBe(401);
		expect(anonymous.body.code).toBe('missing_credentials');
	});

	it('clears __Host- cookies with Secure on logout over https (a browser ignores the clearing otherwise)', async () => {
		const local = await startAuthPanel({ configure: panel => panel.http({ trustProxy: true }) });
		try {
			const https = { 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': '127.0.0.1' };
			const csrf = await fetch(local.url('/kratosjs/api/auth/csrf'), { headers: https });
			const flow = setCookies(csrf.headers)['__Host-kratos_flow'].split(';')[0];
			const { csrfToken } = (await csrf.json()) as { csrfToken: string };
			const login = await fetch(local.url('/kratosjs/api/auth/login'), {
				method: 'POST',
				headers: {
					...https,
					'Content-Type': 'application/json',
					Origin: 'https://127.0.0.1',
					'X-Kratos-CSRF': csrfToken,
					Cookie: flow,
				},
				body: JSON.stringify({ provider: 'password', email: ALICE.email, password: 'alice-password' }),
			});
			const session = setCookies(login.headers)['__Host-kratos_admin_session'].split(';')[0];
			const { csrfToken: sessionCsrf } = (await login.json()) as { csrfToken: string };
			const logout = await fetch(local.url('/kratosjs/api/auth/logout'), {
				method: 'POST',
				headers: {
					...https,
					'Content-Type': 'application/json',
					Origin: 'https://127.0.0.1',
					'X-Kratos-CSRF': sessionCsrf,
					Cookie: `${flow}; ${session}`,
				},
				body: '{}',
			});
			expect(logout.status).toBe(200);
			const cleared = setCookies(logout.headers)['__Host-kratos_admin_session'];
			expect(cleared).toMatch(/^__Host-kratos_admin_session=;/);
			expect(cleared).toMatch(/Secure/);
			expect(cleared).toMatch(/Path=\//);
			expect(cleared).not.toMatch(/Domain=/i);
			// A dead __Host- cookie is cleared the same way on the next request
			const me = await fetch(local.url('/kratosjs/api/auth/me'), { headers: { ...https, Cookie: session } });
			expect(setCookies(me.headers)['__Host-kratos_admin_session']).toMatch(/Secure/);
		} finally {
			await local.stop();
		}
	});

	it('refuses two session guards with the same cookie', () => {
		const users = memoryUsers([ALICE]);
		const panel = () => (Panel as any).make('dup').adminClient(false);
		expect(() =>
			panel().auth({
				secret: SECRET,
				store: new MemoryAuthStore(),
				users: { a: users },
				guards: {
					admin: sessionGuard({ users: 'a', cookie: { name: 'shared' } }),
					web: sessionGuard({ users: 'a', cookie: { name: 'shared' } }),
				},
			}),
		).toThrow(/same cookie "shared"/);
		// A guard's pending cookie is <name>_pending: another guard may not take it
		expect(() =>
			panel().auth({
				secret: SECRET,
				store: new MemoryAuthStore(),
				users: { a: users },
				guards: {
					admin: sessionGuard({ users: 'a', cookie: { name: 'x' } }),
					web: sessionGuard({ users: 'a', cookie: { name: 'x_pending' } }),
				},
			}),
		).toThrow(/same cookie "x_pending"/);
	});
});

describe('session ids are keyed hashes', () => {
	it('stores HMAC(deriveKey("auth:sessions"), id), never the id', async () => {
		const client = ctx.client();
		await client.login({ email: ALICE.email, password: 'alice-password' });
		const raw = client.cookie('kratos_admin_session')!;
		const rows = await ctx.store.sessions.listForUser('admins', '1');
		expect(rows.length).toBeGreaterThan(0);
		expect(rows.some(row => row.idHash === raw)).toBe(false);
		const { createHmac } = await import('node:crypto');
		const key = createHmac('sha256', SECRET).update('kratosjs:key:auth:sessions').digest();
		const idHash = createHmac('sha256', key).update(raw).digest('base64url');
		expect(rows.some(row => row.idHash === idHash)).toBe(true);
	});
});
