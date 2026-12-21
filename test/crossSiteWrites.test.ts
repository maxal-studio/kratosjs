import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Panel } from '../src';
import { buildKratosRequest } from '../src/http/request';
import { isCrossSiteWrite } from '../src/http/crossSite';
import { startAuthPanel } from './authPanel';

/**
 * Cookie-authenticated writes from another site are refused (CSRF); bearer tokens are not
 * affected. 5.0: a session guard (4.x: JWT cookies), and a cookie write must also carry the
 * session's CSRF token, so a write with neither Origin nor Sec-Fetch-Site is refused too (4.x
 * let such "non-browser clients" through; they use bearer tokens now).
 */
let ctx: Awaited<ReturnType<typeof startAuthPanel>>;
let origin: string;
let cookie: string;
let csrf: string;
let token: string;

beforeAll(async () => {
	ctx = await startAuthPanel({
		configure: panel => {
			panel.http({ cors: { origin: ['https://app.example.com'], credentials: true } });
			panel.route('post', '/things', { guard: ['admin', 'api'] }, (req, reply) =>
				reply.json({ user: req.auth!.user.id }),
			);
			panel.route('get', '/things', { guard: ['admin', 'api'] }, (req, reply) =>
				reply.json({ user: req.auth!.user.id }),
			);
		},
	});
	origin = ctx.url('');
	const client = ctx.client();
	const session = await client.login({ email: 'alice@example.com', password: 'alice-password' });
	cookie = `kratos_admin_session=${client.cookie('kratos_admin_session')}`;
	csrf = session.csrfToken!;
	token = (
		await ctx.panel
			.auth()
			.tokens.create({ guard: 'api', user: { id: 1 }, name: 't', abilities: ['*'], expiresIn: '1h' })
	).plainText;
});

afterAll(async () => {
	await ctx.stop();
});

const write = (path: string, headers: Record<string, string>, method = 'POST') =>
	fetch(ctx.url(path), {
		method,
		headers: { 'Content-Type': 'application/json', ...headers },
		body: method === 'GET' ? undefined : '{}',
	});

describe('cookie-authenticated writes', () => {
	it('refuses a write another site made the browser send', async () => {
		const res = await write('/things', {
			cookie,
			'x-kratos-csrf': csrf,
			'sec-fetch-site': 'cross-site',
			origin: 'https://evil.example',
		});
		expect(res.status).toBe(403);
		// The panel's error shape, like every other answer
		expect(await res.json()).toMatchObject({
			code: 'cross_site_request',
			message: expect.any(String),
			requestId: expect.any(String),
		});

		const sameSite = await write('/things', {
			cookie,
			'x-kratos-csrf': csrf,
			'sec-fetch-site': 'same-site',
			origin: 'https://user-content.example.com',
		});
		expect(sameSite.status).toBe(403);
	});

	it('refuses a foreign Origin when the browser sends no Sec-Fetch-Site', async () => {
		expect((await write('/things', { cookie, 'x-kratos-csrf': csrf, origin: 'https://evil.example' })).status).toBe(
			403,
		);
	});

	it('accepts writes from this site and trusted origins; refuses one with neither header (5.0)', async () => {
		const ok = { cookie, 'x-kratos-csrf': csrf };
		expect((await write('/things', { ...ok, 'sec-fetch-site': 'same-origin', origin })).status).toBe(200);
		expect((await write('/things', { ...ok, origin })).status).toBe(200);
		expect(
			(await write('/things', { ...ok, 'sec-fetch-site': 'cross-site', origin: 'https://app.example.com' }))
				.status,
		).toBe(200);
		expect((await write('/things', ok)).status).toBe(403);
	});

	it('does not affect bearer tokens or reads', async () => {
		const bearer = await write('/things', {
			authorization: `Bearer ${token}`,
			'sec-fetch-site': 'cross-site',
			origin: 'https://evil.example',
		});
		expect(bearer.status).toBe(200);
		const read = await write(
			'/things',
			{ cookie, 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' },
			'GET',
		);
		expect(read.status).toBe(200);
	});

	// 4.x "refuses refresh and logout with cookies from another site": no refresh route in 5.0
	it('refuses a logout with the cookie from another site', async () => {
		const headers = {
			cookie,
			'x-kratos-csrf': csrf,
			'sec-fetch-site': 'cross-site',
			origin: 'https://evil.example',
		};
		expect((await write('/kratosjs/api/auth/logout', headers)).status).toBe(403);
		expect((await write('/things', { cookie, 'x-kratos-csrf': csrf, origin })).status).toBe(200);
	});
});

describe('isCrossSiteWrite', () => {
	const req = (headers: Record<string, string>, method = 'POST') =>
		buildKratosRequest({
			method,
			url: '/x',
			protocol: 'https',
			host: 'admin.example.com',
			headers,
			panel: {} as Panel,
		});

	it('compares Origin by host when Sec-Fetch-Site is missing (TLS proxy without trustProxy)', () => {
		expect(isCrossSiteWrite(req({ origin: 'https://admin.example.com' }))).toBe(false);
		expect(isCrossSiteWrite(req({ origin: 'http://admin.example.com' }))).toBe(false);
		expect(isCrossSiteWrite(req({ origin: 'null' }))).toBe(true);
		expect(isCrossSiteWrite(req({ 'sec-fetch-site': 'none' }))).toBe(false);
		expect(isCrossSiteWrite(req({ 'sec-fetch-site': 'cross-site' }), '*')).toBe(false);
		expect(isCrossSiteWrite(req({ 'sec-fetch-site': 'cross-site' }, 'GET'))).toBe(false);
	});
});
