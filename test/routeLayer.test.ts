import { SqliteDriver } from '@mikro-orm/sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BaseResource, FormBuilder, TableBuilder, TextColumn, TextInput, Panel } from '../src';
import { adminRoute, requireAuth, optionalAuth, viewAuth, csrfProtection } from '../src';
import { InMemoryHttpAdapter, MemoryAuthStore, createTestClient, memoryUsers } from '../src/http/testing';
import { getRequestContext } from '../src/RequestContextStorage';
import { VIEW_HEADER, VIEW_LOCATION_HEADER } from '../src/views/protocol';
import { Author } from './entities.sql';

/**
 * The unified panel.route() layer: bare public routes (no prefix, no auth),
 * opt-in middleware (adminRoute / requireAuth / optionalAuth / viewAuth /
 * csrfProtection), and precedence vs panel routes — on the framework-free adapter.
 */

// 5.0: signed in with a session cookie (4.x: a bearer JWT access token, which only token
// guards take now)
const alice = { id: '1', email: 'alice@example.com', name: 'Alice' };

class AuthorResource extends BaseResource {
	static slug = 'authors';
	static entity = Author;
	static label = 'Author';
	static form() {
		return FormBuilder.make().schema([TextInput.make('name'), TextInput.make('email')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('name'), TextColumn.make('email')]);
	}
}

const basePath = '/kratosjs/api';
let panel: Panel;
let adapter: InMemoryHttpAdapter;
let baseUrl: string;
let sessionCookie: string;
let csrfToken: string;

beforeAll(async () => {
	adapter = new InMemoryHttpAdapter();
	panel = Panel.make('admin')
		.httpAdapter(adapter)
		.adminClient(false)
		.orm(
			{ driver: SqliteDriver, dbName: ':memory:', entities: [Author], allowGlobalContext: true },
			{ migrate: false, updateSchema: true },
		)
		.resources([AuthorResource])
		.auth({
			secret: 'a-test-secret-that-is-long-enough-0123456789',
			users: { default: memoryUsers([{ ...alice, password: 'secret' }]) },
			store: new MemoryAuthStore(),
		});

	// Bare public route — no auth even though auth is configured.
	panel.route('get', '/hello', (req, reply) => reply.json({ hello: 'world', user: req.authUser?.email ?? null }));

	// Bare route returning HTML.
	panel.route('get', '/page', (_req, reply) => reply.html('<h1>Hi</h1>'));

	// optionalAuth attaches the user when present, never blocks.
	panel.route('get', '/whoami', optionalAuth(panel), (req, reply) =>
		reply.json({ user: req.authUser?.email ?? null }),
	);

	// requireAuth without base-path prefixing.
	panel.route('get', '/secret', requireAuth(panel), (_req, reply) => reply.json({ ok: true }));

	// KJS-13: the auth route option (no middleware import needed).
	panel.route('get', '/me-required', { auth: 'required' }, (req, reply) => reply.json({ user: req.authUser?.email }));
	panel.route('get', '/me-optional', { auth: 'optional' }, (req, reply) =>
		reply.json({ user: req.authUser?.email ?? null }),
	);

	// B2: the request context (forms, hooks, getRequestContext()) sees the signed-in user
	const contextUser = (_req: unknown, reply: any) => reply.json({ user: getRequestContext()?.user?.email ?? null });
	panel.route('get', '/ctx-required', { auth: 'required' }, contextUser);
	panel.route('get', '/ctx-optional', { auth: 'optional' }, contextUser);
	panel.route('get', '/ctx-require-auth', requireAuth(panel), contextUser);
	panel.route('get', '/ctx-view-auth', viewAuth(panel), contextUser);

	// adminRoute: base-path-prefixed + auth required. Also beats the /:resource pattern.
	panel.route('get', '/authors/special', adminRoute(panel), (_req, reply) => reply.json({ special: true }));

	// viewAuth: browser redirect to login when unauthenticated.
	panel.route('get', '/account', viewAuth(panel), (_req, reply) => reply.json({ account: true }));

	// csrfProtection on a non-GET route.
	panel.route('post', '/submit', csrfProtection(panel), (_req, reply) => reply.json({ submitted: true }));

	// Note: viewAuth's login redirect uses the default loginPath ('/login') — no
	// panel.views() needed, which keeps this test from booting Vite.

	await panel.start(0);
	baseUrl = `http://127.0.0.1:${adapter.getPort()}`;

	const client = createTestClient(panel);
	const login = await client.login({ email: alice.email, password: 'secret' });
	sessionCookie = `kratos_admin_session=${client.cookie('kratos_admin_session')}`;
	csrfToken = login.csrfToken!;
});

afterAll(async () => {
	await panel.stop();
	await panel.getOrm().close(true);
});

const bearer = () => ({ Cookie: sessionCookie });

describe('the request context on routes with auth', () => {
	it('carries the signed-in user for { auth }, requireAuth, optionalAuth and viewAuth', async () => {
		for (const path of ['/ctx-required', '/ctx-optional', '/ctx-require-auth', '/ctx-view-auth']) {
			const res = await fetch(`${baseUrl}${path}`, { headers: bearer() });
			expect(await res.json()).toEqual({ user: alice.email });
		}
		expect(await (await fetch(`${baseUrl}/ctx-optional`)).json()).toEqual({ user: null });
	});
});

describe('panel.route() bare routes', () => {
	it('serves a bare route with no auth at a top-level path', async () => {
		const res = await fetch(`${baseUrl}/hello`);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ hello: 'world', user: null });
	});

	it('serves HTML from a bare route', async () => {
		const res = await fetch(`${baseUrl}/page`);
		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toContain('text/html');
		expect(await res.text()).toBe('<h1>Hi</h1>');
	});

	it('optionalAuth attaches the user when a token is present', async () => {
		const anon = await fetch(`${baseUrl}/whoami`);
		expect(await anon.json()).toEqual({ user: null });
		const authed = await fetch(`${baseUrl}/whoami`, { headers: bearer() });
		expect(await authed.json()).toEqual({ user: alice.email });
	});
});

describe('auth route option (KJS-13)', () => {
	it("{ auth: 'required' } answers 401 without a token and sets authUser with one", async () => {
		expect((await fetch(`${baseUrl}/me-required`)).status).toBe(401);
		const res = await fetch(`${baseUrl}/me-required`, { headers: bearer() });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ user: alice.email });
	});

	it("{ auth: 'optional' } never blocks", async () => {
		expect(await (await fetch(`${baseUrl}/me-optional`)).json()).toEqual({ user: null });
		expect(await (await fetch(`${baseUrl}/me-optional`, { headers: bearer() })).json()).toEqual({
			user: alice.email,
		});
	});

	it('requireAuth fails closed when the panel has no auth', async () => {
		const other = new InMemoryHttpAdapter();
		const bare = Panel.make('site').httpAdapter(other).adminClient(false);
		bare.route('get', '/private', requireAuth(bare), (_req, reply) => reply.json({ ok: true }));
		bare.route('get', '/private2', { auth: 'required' }, (_req, reply) => reply.json({ ok: true }));
		// adminRoute(panel), with or without { auth: 'required' }, fails closed too
		bare.route('get', '/private3', adminRoute(bare, { auth: 'required' }), (_req, reply) =>
			reply.json({ ok: true }),
		);
		bare.route('get', '/private4', adminRoute(bare), (_req, reply) => reply.json({ ok: true }));
		// { auth: 'optional' } lets anonymous requests through
		bare.route('get', '/public5', adminRoute(bare, { auth: 'optional' }), (_req, reply) =>
			reply.json({ ok: true }),
		);
		await bare.start(0);
		try {
			expect((await fetch(`http://127.0.0.1:${other.getPort()}/private`)).status).toBe(401);
			expect((await fetch(`http://127.0.0.1:${other.getPort()}/private2`)).status).toBe(401);
			expect((await fetch(`http://127.0.0.1:${other.getPort()}/kratosjs/api/private3`)).status).toBe(401);
			const bareAdmin = await fetch(`http://127.0.0.1:${other.getPort()}/kratosjs/api/private4`);
			expect(bareAdmin.status).toBe(401);
			expect(await bareAdmin.json()).toMatchObject({ code: 'auth_not_configured' });
			expect((await fetch(`http://127.0.0.1:${other.getPort()}/kratosjs/api/public5`)).status).toBe(200);
		} finally {
			await bare.stop();
		}
	});

	it('rejects an unknown auth value', () => {
		expect(() => panel.route('get', '/x', { auth: 'yes' as any }, (_req, reply) => reply.json({}))).toThrow(
			/auth must be/,
		);
	});
});

describe('opt-in auth middleware', () => {
	it('requireAuth blocks without a token and passes with one', async () => {
		expect((await fetch(`${baseUrl}/secret`)).status).toBe(401);
		expect((await fetch(`${baseUrl}/secret`, { headers: bearer() })).status).toBe(200);
	});

	it('adminRoute prefixes the base path and requires auth', async () => {
		// Not reachable at the bare path…
		expect((await fetch(`${baseUrl}/authors/special`)).status).toBe(404);
		// …reachable (and auth-gated) under the base path.
		expect((await fetch(`${baseUrl}${basePath}/authors/special`)).status).toBe(401);
		const ok = await fetch(`${baseUrl}${basePath}/authors/special`, { headers: bearer() });
		expect(ok.status).toBe(200);
		expect(await ok.json()).toEqual({ special: true });
	});

	it('adminRoute beats the /:resource pattern (registration order wins)', async () => {
		const res = await fetch(`${baseUrl}${basePath}/authors/special`, { headers: bearer() });
		// Would be a 404 "record not found" if the /:resource/:id CRUD route matched.
		expect(await res.json()).toEqual({ special: true });
	});
});

describe('viewAuth', () => {
	it('redirects a browser navigation to the login page when unauthenticated', async () => {
		const res = await fetch(`${baseUrl}/account`, { redirect: 'manual' });
		expect(res.status).toBe(302);
		expect(res.headers.get('location')).toBe(`/login?redirect=${encodeURIComponent('/account')}`);
	});

	it('409s with X-Kratos-Location for a client-router (view) request', async () => {
		const res = await fetch(`${baseUrl}/account`, { headers: { [VIEW_HEADER]: 'true' } });
		expect(res.status).toBe(409);
		expect(res.headers.get(VIEW_LOCATION_HEADER.toLowerCase())).toContain('/login?redirect=');
	});

	it('passes through when authenticated', async () => {
		const res = await fetch(`${baseUrl}/account`, { headers: bearer() });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ account: true });
	});
});

describe('csrfProtection', () => {
	const submit = (headers: Record<string, string>) =>
		fetch(`${baseUrl}/submit`, { method: 'POST', headers: { Origin: baseUrl, ...headers } });

	it('rejects a non-GET request without a matching token', async () => {
		expect((await submit({})).status).toBe(419);
		expect((await submit({ ...bearer() })).status).toBe(419);
	});

	it("accepts the session's token (5.0: HMAC of the session, no CSRF cookie)", async () => {
		const res = await submit({ ...bearer(), 'X-Kratos-CSRF': csrfToken });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ submitted: true });
	});

	it('refuses a 4.x cookie and header pair (planted by a subdomain)', async () => {
		const token = 'a'.repeat(64);
		const planted = await submit({ 'X-Kratos-CSRF': token, Cookie: `kratosjs_csrf=${token}; ${sessionCookie}` });
		expect(planted.status).toBe(419);
	});
});

describe('registerRoute (deprecated) parity', () => {
	it('still registers a base-path-prefixed, auth-gated admin route', () => {
		const routes = panel.getRegisteredRoutes();
		// The first-registered route is the bare /hello (top-level, not prefixed).
		expect(routes).toContainEqual({ method: 'GET', path: '/hello' });
		expect(routes).toContainEqual({ method: 'GET', path: `${basePath}/authors/special` });
	});
});
