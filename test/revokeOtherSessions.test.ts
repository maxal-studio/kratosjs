import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestClient } from '../src/http/testing';
import { startAuthPanel } from './authPanel';

/**
 * `panel.auth().revokeOtherSessions(req, { tokens? })` (W7 core item 2): ends every session of
 * the request's user except the request's own, found by the session id hash the request
 * presented (the profile plugin matched sessions by `createdAt`, which two sign-ins in the same
 * millisecond share). Tokens only with `{ tokens: true }`.
 */
let ctx: Awaited<ReturnType<typeof startAuthPanel>>;
const revoked: unknown[] = [];

beforeAll(async () => {
	ctx = await startAuthPanel({
		configure: panel => {
			panel.route('get', '/whoami', { auth: 'required' }, (req, reply) => reply.json({ id: req.auth!.user.id }));
			panel.route('get', '/api/whoami', { guard: ['api'] }, (req, reply) =>
				reply.json({ id: req.auth!.user.id }),
			);
			panel.route('post', '/others', { auth: 'required' }, async (req, reply) => {
				reply.json(await panel.auth().revokeOtherSessions(req));
			});
			panel.route('post', '/others-and-tokens', { auth: 'required' }, async (req, reply) => {
				reply.json(await panel.auth().revokeOtherSessions(req, { tokens: true }));
			});
			panel.route('post', '/api/others', { guard: ['api'] }, async (req, reply) => {
				reply.json(await panel.auth().revokeOtherSessions(req));
			});
			panel.route('post', '/rotate', { auth: 'required' }, async (req, reply) => {
				reply.json({ csrfToken: await panel.auth().rotateSession(req, reply) });
			});
			panel.auth().on('session_revoked', event => void revoked.push(event));
		},
	});
});

afterAll(async () => {
	await ctx.stop();
});

afterEach(() => {
	vi.useRealTimers();
	revoked.length = 0;
});

const signedIn = async (id: number) => {
	const client = createTestClient(ctx.panel);
	await client.actingAs({ id });
	return client;
};

describe('revokeOtherSessions(req)', () => {
	it('ends the other sessions of the user and keeps the current one', async () => {
		const mine = await signedIn(1);
		const laptop = await signedIn(1);
		const phone = await signedIn(1);
		const bob = await signedIn(2);
		const res = await mine.post<{ sessions: number; tokens: number }>('/others', {}, { root: true });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ sessions: 2, tokens: 0 });
		expect((await mine.get('/whoami', { root: true })).status).toBe(200);
		expect((await laptop.get('/whoami', { root: true })).status).toBe(401);
		expect((await phone.get('/whoami', { root: true })).status).toBe(401);
		expect((await bob.get('/whoami', { root: true })).status).toBe(200);
		expect(revoked).toEqual([{ userSource: 'admins', userId: '1', sessions: 2, tokens: 0 }]);
	});

	it('tells sessions apart by id, not by when they were made', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		// Freeze at the real time: a fixed date goes past the 2h idle limit and the sessions end.
		vi.setSystemTime(new Date());
		const mine = await signedIn(1);
		const twin = await signedIn(1); // the same createdAt to the millisecond
		vi.useRealTimers();
		const [a, b] = (await ctx.panel.auth().listSessions({ id: 1 })).slice(-2);
		expect(a.createdAt.getTime()).toBe(b.createdAt.getTime());
		expect((await mine.post('/others', {}, { root: true })).status).toBe(200);
		expect((await mine.get('/whoami', { root: true })).status).toBe(200);
		expect((await twin.get('/whoami', { root: true })).status).toBe(401);
	});

	it('keeps tokens unless { tokens: true }', async () => {
		const created = await ctx.panel
			.auth()
			.tokens.create({ guard: 'api', user: { id: 1 }, name: 'ci', expiresIn: '1d' });
		const api = createTestClient(ctx.panel).withToken(created.plainText);
		const mine = await signedIn(1);
		await mine.post('/others', {}, { root: true });
		expect((await api.get('/api/whoami', { root: true })).status).toBe(200);
		const res = await mine.post<{ sessions: number; tokens: number }>('/others-and-tokens', {}, { root: true });
		expect(res.body.tokens).toBe(1);
		expect((await api.get('/api/whoami', { root: true })).status).toBe(401);
		expect((await mine.get('/whoami', { root: true })).status).toBe(200);
	});

	it('refuses a request without a session (a token request has no "current session")', async () => {
		const created = await ctx.panel
			.auth()
			.tokens.create({ guard: 'api', user: { id: 2 }, name: 'ci', expiresIn: '1d' });
		const res = await createTestClient(ctx.panel)
			.withToken(created.plainText)
			.post<{ code: string }>('/api/others', {}, { root: true });
		expect(res.status).toBe(401);
		expect(res.body.code).toBe('missing_credentials');
	});

	it('answers 409 session_rotated for an id in its rotation grace, and ends nothing', async () => {
		const client = createTestClient(ctx.panel);
		await client.login({ email: 'alice@example.com', password: 'alice-password' });
		const old = client.cookie('kratos_admin_session')!;
		const oldCsrf = await client.csrfToken();
		const other = await signedIn(1);
		expect((await client.post('/rotate', {}, { root: true })).status).toBe(200);
		// The old id still works for the grace: a request with it must not end its successor
		const res = await fetch(ctx.url('/others'), {
			method: 'POST',
			headers: {
				Cookie: `kratos_admin_session=${old}`,
				Origin: new URL(ctx.url('/')).origin,
				'X-Kratos-CSRF': oldCsrf,
				'Content-Type': 'application/json',
			},
			body: '{}',
		});
		const body = (await res.json()) as { code: string };
		expect([res.status, body]).toEqual([409, expect.objectContaining({ code: 'session_rotated' })]);
		expect((await client.get('/whoami', { root: true })).status).toBe(200);
		expect((await other.get('/whoami', { root: true })).status).toBe(200);
		expect(revoked).toEqual([]);
	});

	it("ends the current session's own rotated predecessor (its old id stops working)", async () => {
		const client = createTestClient(ctx.panel);
		await client.login({ email: 'alice@example.com', password: 'alice-password' });
		const old = client.cookie('kratos_admin_session')!;
		expect((await client.post('/rotate', {}, { root: true })).status).toBe(200);
		const graced = await fetch(ctx.url('/whoami'), { headers: { Cookie: `kratos_admin_session=${old}` } });
		expect(graced.status).toBe(200);
		expect((await client.post('/others', {}, { root: true })).status).toBe(200);
		const after = await fetch(ctx.url('/whoami'), { headers: { Cookie: `kratos_admin_session=${old}` } });
		expect(after.status).toBe(401);
		expect((await client.get('/whoami', { root: true })).status).toBe(200);
	});
});
