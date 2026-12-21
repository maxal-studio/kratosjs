import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { csrfProtection } from '../src';
import { createTestClient } from '../src/http/testing';
import { ALICE, setCookies, startAuthPanel } from './authPanel';

/**
 * Session-bound CSRF (5.0, plan section 3; Gamnoid #13 with theme D): every unsafe request a
 * cookie session authenticates needs the Origin check (neither `Origin` nor `Sec-Fetch-Site`
 * is refused) and a synchronizer token `HMAC(deriveKey('auth:csrf'), session id + guard)`, from
 * `X-Kratos-CSRF` or a `_csrf` field on `{ body: 'form' }` routes. Sign-in uses a pre-session
 * token bound to a flow cookie (login CSRF). No cookie a script can read holds a token.
 */
let ctx: Awaited<ReturnType<typeof startAuthPanel>>;

beforeAll(async () => {
	ctx = await startAuthPanel({
		configure: panel => {
			panel.route('post', '/write', { auth: 'required' }, (_req, reply) => reply.json({ ok: true }));
			panel.route('post', '/form', { auth: 'required', body: 'form' }, (req, reply) =>
				reply.json({ name: (req.body as any).name }),
			);
			panel.route('post', '/public-form', { body: 'form' }, (req, reply) =>
				reply.json({ name: (req.body as any).name }),
			);
			panel.route('post', '/guarded', csrfProtection(panel), (_req, reply) => reply.json({ ok: true }));
			panel.route('get', '/read', { auth: 'required' }, (_req, reply) => reply.json({ ok: true }));
		},
	});
});

afterAll(async () => {
	await ctx.stop();
});

const signedIn = async () => {
	const client = ctx.client();
	await client.login({ email: ALICE.email, password: 'alice-password' });
	return client;
};

describe('CSRF on cookie-authenticated writes', () => {
	it('answers 419 csrf_mismatch without the token, and passes with it', async () => {
		const client = await signedIn();
		const without = await client.post<any>('/write', {}, { root: true, csrf: false });
		expect(without.status).toBe(419);
		expect(without.body.code).toBe('csrf_mismatch');
		expect((await client.post('/write', {}, { root: true })).status).toBe(200);
	});

	it('refuses a token of another session', async () => {
		const one = await signedIn();
		const two = await signedIn();
		const res = await one.post(
			'/write',
			{},
			{ root: true, csrf: false, headers: { 'X-Kratos-CSRF': await two.csrfToken() } },
		);
		expect(res.status).toBe(419);
	});

	it('applies to the panel API too', async () => {
		const client = await signedIn();
		expect((await client.post('/global-search', { query: 'x' }, { csrf: false })).status).toBe(419);
	});

	it('refuses a write with neither Origin nor Sec-Fetch-Site, and a cross-site one (403)', async () => {
		const client = await signedIn();
		const bare = await client.post<any>('/write', {}, { root: true, origin: false });
		expect(bare.status).toBe(403);
		expect(bare.body.code).toBe('cross_site_request');
		const cross = await client.post('/write', {}, { root: true, headers: { Origin: 'https://evil.example' } });
		expect(cross.status).toBe(403);
		const fetchSite = await client.post(
			'/write',
			{},
			{
				root: true,
				origin: false,
				headers: { 'Sec-Fetch-Site': 'same-origin' },
			},
		);
		expect(fetchSite.status).toBe(200);
	});

	it('takes the token as a _csrf field on a form route', async () => {
		const client = await signedIn();
		const token = await client.csrfToken();
		const ok = await client.post('/form', { name: 'Desk', _csrf: token }, { root: true, form: true, csrf: false });
		expect(ok.status).toBe(200);
		expect(ok.body).toEqual({ name: 'Desk' });
		const missing = await client.post('/form', { name: 'Desk' }, { root: true, form: true, csrf: false });
		expect(missing.status).toBe(419);
	});

	it('protects an anonymous form route with the flow cookie token', async () => {
		const client = ctx.client();
		const token = await client.csrfToken();
		expect(
			(await client.post('/public-form', { name: 'A', _csrf: token }, { root: true, form: true, csrf: false }))
				.status,
		).toBe(200);
		const missing = await client.post('/public-form', { name: 'A' }, { root: true, form: true, csrf: false });
		expect(missing.status).toBe(419);
		// Another browser's flow token is refused
		const other = ctx.client();
		const stolen = await other.csrfToken();
		const res = await client.post(
			'/public-form',
			{ name: 'A', _csrf: stolen },
			{ root: true, form: true, csrf: false },
		);
		expect(res.status).toBe(419);
	});

	it('csrfProtection() checks the same token', async () => {
		const client = await signedIn();
		expect((await client.post('/guarded', {}, { root: true, csrf: false })).status).toBe(419);
		expect((await client.post('/guarded', {}, { root: true })).status).toBe(200);
	});

	it('needs no token on reads', async () => {
		const client = await signedIn();
		expect((await client.get('/read', { root: true, origin: false })).status).toBe(200);
	});
});

describe('login CSRF', () => {
	it('refuses a sign-in without the pre-session token, or from another site', async () => {
		const client = ctx.client();
		await client.csrfToken();
		const body = { provider: 'password', email: ALICE.email, password: 'alice-password' };
		expect((await client.post('/auth/login', body, { csrf: false })).status).toBe(419);
		expect((await client.post('/auth/login', body, { headers: { Origin: 'https://evil.example' } })).status).toBe(
			403,
		);
		expect((await client.post('/auth/login', body, { origin: false })).status).toBe(403);
		expect((await client.post('/auth/login', body)).status).toBe(200);
	});

	it('binds the pre-session token to an HttpOnly flow cookie', async () => {
		const res = await fetch(ctx.url('/kratosjs/api/auth/csrf'));
		const flow = setCookies(res.headers).kratos_flow;
		expect(flow).toMatch(/HttpOnly/i);
		const { csrfToken } = (await res.json()) as { csrfToken: string };
		const login = (cookie?: string) =>
			fetch(ctx.url('/kratosjs/api/auth/login'), {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Origin: ctx.url(''),
					'X-Kratos-CSRF': csrfToken,
					...(cookie ? { Cookie: cookie } : {}),
				},
				body: JSON.stringify({ provider: 'password', email: ALICE.email, password: 'alice-password' }),
			});
		expect((await login()).status).toBe(419);
		expect((await login(flow.split(';')[0])).status).toBe(200);
	});

	it('rotates the token with the session', async () => {
		const client = ctx.client();
		const before = await client.csrfToken();
		const session = await client.login({ email: ALICE.email, password: 'alice-password' });
		expect(session.csrfToken).not.toBe(before);
		expect((await client.get<any>('/auth/me')).body.csrfToken).toBe(session.csrfToken);
	});

	it('the test client refetches the token once on a 419', async () => {
		const client = await signedIn();
		await ctx.panel.auth().revokeSessions({ id: 1 });
		await client.login({ email: ALICE.email, password: 'alice-password' });
		expect((await client.post('/write', {}, { root: true })).status).toBe(200);
		const fresh = createTestClient(ctx.panel);
		expect((await fresh.post('/public-form', { name: 'x' }, { root: true })).status).toBe(200);
	});
});
