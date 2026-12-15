import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuthManager, authMiddleware } from '../src';
import type { AuthUser, Panel } from '../src';
import { InMemoryHttpAdapter, createStubPanel } from '../src/http/testing';
import { composeHandler } from '../src/http/pipeline';
import { buildKratosRequest } from '../src/http/request';
import { isCrossSiteWrite } from '../src/http/crossSite';

/** Cookie-authenticated writes from another site are refused (CSRF); bearer tokens are not affected. */
const jwtConfig = { secret: 'a-test-secret-that-is-long-enough-0123456789' };
const basePath = '/kratosjs/api';
const alice: AuthUser = { id: '1', email: 'alice@example.com', name: 'Alice' };

let adapter: InMemoryHttpAdapter;
let base: string;
let origin: string;
let access: string;
let refresh: string;

beforeAll(async () => {
	const manager = new AuthManager(jwtConfig);
	const tokens = manager.generateTokens(alice);
	access = tokens.accessToken;
	refresh = tokens.refreshToken;

	const panel = {
		...(createStubPanel(basePath) as any),
		getTrustedOrigins: () => ['https://app.example.com'],
	} as Panel;
	adapter = new InMemoryHttpAdapter();
	adapter.init({ panel, basePath, bodyLimit: '1mb', cors: false });
	adapter.registerRoute({
		method: 'POST',
		path: `${basePath}/things`,
		source: 'panel',
		handler: composeHandler([authMiddleware(manager)], async (req, reply) =>
			reply.json({ user: req.authUser?.id }),
		),
	});
	adapter.registerRoute({
		method: 'GET',
		path: `${basePath}/things`,
		source: 'panel',
		handler: composeHandler([authMiddleware(manager)], async (req, reply) =>
			reply.json({ user: req.authUser?.id }),
		),
	});
	for (const route of manager.getRouteDefinitions(
		async () => alice,
		() => undefined,
		basePath,
	)) {
		adapter.registerRoute({ ...route, path: `${basePath}/auth${route.path}`, source: 'auth' });
	}
	await adapter.listen(0);
	origin = `http://127.0.0.1:${adapter.getPort()}`;
	base = `${origin}${basePath}`;
});

afterAll(async () => {
	await adapter.close();
});

const write = (path: string, headers: Record<string, string>, method = 'POST') =>
	fetch(`${base}${path}`, {
		method,
		headers: { 'Content-Type': 'application/json', ...headers },
		body: method === 'GET' ? undefined : '{}',
	});

describe('cookie-authenticated writes', () => {
	it('refuses a write another site made the browser send', async () => {
		const res = await write('/things', {
			cookie: `kratosjs_access_token=${access}`,
			'sec-fetch-site': 'cross-site',
			origin: 'https://evil.example',
		});
		expect(res.status).toBe(403);
		expect((await res.json()).code).toBe('cross_site_request');

		const sameSite = await write('/things', {
			cookie: `kratosjs_access_token=${access}`,
			'sec-fetch-site': 'same-site',
			origin: 'https://user-content.example.com',
		});
		expect(sameSite.status).toBe(403);
	});

	it('refuses a foreign Origin when the browser sends no Sec-Fetch-Site', async () => {
		const res = await write('/things', {
			cookie: `kratosjs_access_token=${access}`,
			origin: 'https://evil.example',
		});
		expect(res.status).toBe(403);
	});

	it('accepts writes from this site, trusted origins and non-browser clients', async () => {
		const cookie = `kratosjs_access_token=${access}`;
		expect((await write('/things', { cookie, 'sec-fetch-site': 'same-origin', origin })).status).toBe(200);
		expect((await write('/things', { cookie, origin })).status).toBe(200);
		expect(
			(await write('/things', { cookie, 'sec-fetch-site': 'cross-site', origin: 'https://app.example.com' }))
				.status,
		).toBe(200);
		expect((await write('/things', { cookie })).status).toBe(200);
	});

	it('does not affect bearer tokens or reads', async () => {
		const bearer = await write('/things', {
			authorization: `Bearer ${access}`,
			'sec-fetch-site': 'cross-site',
			origin: 'https://evil.example',
		});
		expect(bearer.status).toBe(200);

		const read = await write(
			'/things',
			{
				cookie: `kratosjs_access_token=${access}`,
				'sec-fetch-site': 'cross-site',
				origin: 'https://evil.example',
			},
			'GET',
		);
		expect(read.status).toBe(200);
	});

	it('refuses refresh and logout with cookies from another site', async () => {
		const headers = {
			cookie: `kratosjs_refresh_token=${refresh}; kratosjs_access_token=${access}`,
			'sec-fetch-site': 'cross-site',
			origin: 'https://evil.example',
		};
		const refused = await write('/auth/refresh', headers);
		expect(refused.status).toBe(403);
		// The panel's error shape, like every other answer
		expect(await refused.json()).toMatchObject({
			code: 'cross_site_request',
			message: expect.any(String),
			requestId: expect.any(String),
		});
		expect((await write('/auth/logout', headers)).status).toBe(403);
		expect((await write('/auth/refresh', { ...headers, 'sec-fetch-site': 'same-origin', origin })).status).toBe(
			200,
		);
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
