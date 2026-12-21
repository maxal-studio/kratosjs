import { SqliteDriver } from '@mikro-orm/sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
	BaseResource,
	ForbiddenError,
	FormBuilder,
	TableBuilder,
	TextColumn,
	TextInput,
	Panel,
	getRequestContext,
} from '../src';
import { AuthProvider } from '../src/auth/AuthProvider';
import type { AuthUser } from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';
import { Author } from './entities.sql';

/**
 * End-to-end Panel boot on the framework-free InMemoryHttpAdapter.
 * Exercises the whole v2 HTTP stack: route buffering, start() orchestration
 * (init → static → routes → listen), the composed pipeline (orm/locale/auth/
 * resource/context), auth cookies, and custom-route precedence + semantics.
 */

const alice: AuthUser = { id: '1', email: 'alice@example.com', name: 'Alice' };

class TestAuthProvider extends AuthProvider {
	constructor() {
		super({ name: 'test', label: 'Test' });
	}

	async authenticate(credentials: any): Promise<any | null> {
		if (credentials?.email === alice.email && credentials?.password === 'secret') {
			return { ...alice };
		}
		return null;
	}
}

class AuthorResource extends BaseResource {
	static slug = 'authors';
	static entity = Author;
	static label = 'Author';

	static async getNavigationBadge() {
		return { value: 'badge', color: 'info' };
	}

	static form() {
		return FormBuilder.make().schema([
			TextInput.make('name').label('Name'),
			// N3: formatters must see the record, not the { data, message } wrapper
			TextInput.make('email')
				.label('Email')
				.formatStateUsing(value => (typeof value === 'string' ? value.toLowerCase() : value)),
		]);
	}

	static table() {
		return TableBuilder.make().columns([
			TextColumn.make('name').label('Name'),
			TextColumn.make('email').label('Email'),
		]);
	}

	// Errors from the list pipeline go through the shared error handler (typed status,
	// generic 500) instead of a raw `500 { message: error.message }`.
	static hooks() {
		return {
			beforeList: [
				async (ctx: any) => {
					if (ctx.input.params?.search === 'forbidden') throw new ForbiddenError('No listing for you');
					if (ctx.input.params?.search === 'boom') throw new Error('SQLITE_ERROR: secret table detail');
				},
			],
		};
	}
}

const basePath = '/kratosjs/api';
let panel: Panel;
let adapter: InMemoryHttpAdapter;
let baseUrl: string;
let accessToken: string;

beforeAll(async () => {
	adapter = new InMemoryHttpAdapter();

	panel = Panel.make('admin')
		.httpAdapter(adapter)
		.adminClient(false)
		.i18n({ locales: ['en', 'sq'], defaultLocale: 'en' })
		.orm(
			{
				driver: SqliteDriver,
				dbName: ':memory:',
				entities: [Author],
				allowGlobalContext: true,
			},
			{ migrate: false, updateSchema: true },
		)
		.resources([AuthorResource])
		.auth({
			jwt: { secret: 'test-secret', accessTokenExpiry: '15m', refreshTokenExpiry: '7d' },
			providers: [new TestAuthProvider()],
			getUserById: async id => (id === alice.id ? alice : null),
		});

	// Custom route registered BEFORE start — must beat the /:resource pattern.
	panel.registerRoute('get', '/greet', (req, reply) => {
		reply.json({
			hello: (req.query.name as string) || 'there',
			user: req.authUser?.email ?? null,
			locale: getRequestContext()?.activeLocale ?? null,
		});
	});

	await panel.start(0);
	baseUrl = `http://127.0.0.1:${adapter.getPort()}`;

	const login = await fetch(`${baseUrl}${basePath}/auth/login`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ provider: 'test', email: alice.email, password: 'secret' }),
	});
	expect(login.status).toBe(200);

	// Cookie contract: access cookie site-wide, refresh cookie scoped to the endpoint.
	const setCookie = login.headers.getSetCookie();
	const access = setCookie.find(c => c.startsWith('kratosjs_access_token='))!;
	const refresh = setCookie.find(c => c.startsWith('kratosjs_refresh_token='))!;
	expect(access).toContain('Path=/');
	expect(refresh).toContain(`Path=${basePath}/auth/refresh`);

	accessToken = access.split(';')[0].split('=').slice(1).join('=');
});

afterAll(async () => {
	await panel.stop();
	await panel.getOrm().close(true);
});

const authed = () => ({ Authorization: `Bearer ${decodeURIComponent(accessToken)}` });

describe('Panel on InMemoryHttpAdapter', () => {
	it('serves /meta without a token, but only the branding (navigation needs sign-in)', async () => {
		const res = await fetch(`${baseUrl}${basePath}/meta`);
		expect(res.status).toBe(200);
		const anonymous = await res.json();
		expect(anonymous.resources).toEqual([]);
		expect(anonymous.pages).toEqual([]);
		expect(anonymous.basePath).toBe(basePath);

		const signedIn = await (await fetch(`${baseUrl}${basePath}/meta`, { headers: authed() })).json();
		expect(signedIn.resources.some((r: any) => r.slug === 'authors')).toBe(true);
	});

	it('computes no navigation badge before sign-in or for resources the user cannot view', async () => {
		const anonymous = await (await fetch(`${baseUrl}${basePath}/meta/badges`)).json();
		expect(anonymous.resources).toEqual({});

		const signedIn = await (await fetch(`${baseUrl}${basePath}/meta/badges`, { headers: authed() })).json();
		expect(signedIn.resources.authors).toEqual({ value: 'badge', color: 'info' });

		AuthorResource.canView = false;
		try {
			const hidden = await (await fetch(`${baseUrl}${basePath}/meta/badges`, { headers: authed() })).json();
			expect(hidden.resources.authors).toBeNull();
		} finally {
			AuthorResource.canView = undefined;
		}
	});

	it('requires auth on custom routes when auth is configured (v1 parity)', async () => {
		const res = await fetch(`${baseUrl}${basePath}/greet`);
		expect(res.status).toBe(401);
	});

	it('custom route beats the /:resource pattern, sees user, query, and locale context', async () => {
		const res = await fetch(`${baseUrl}${basePath}/greet?name=Dajan&locale=sq`, { headers: authed() });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ hello: 'Dajan', user: alice.email, locale: 'sq' });
	});

	it('performs CRUD through the composed pipeline', async () => {
		const create = await fetch(`${baseUrl}${basePath}/authors`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', ...authed() },
			body: JSON.stringify({ name: 'Bob', email: 'Bob@Example.com' }),
		});
		expect(create.status).toBe(201);
		expect(create.headers.get('X-KratosJs-Refresh-Badges')).toBe('true');
		const created = await create.json();
		// KJS-11: one envelope { data: record, message, metadata } (v3 nested it as data.data)
		expect(created.data.name).toBe('Bob');
		expect(created.data.email).toBe('bob@example.com'); // formatter ran on the record
		expect(created.data.id).toBeDefined();
		expect(created.message).toBe('Record created successfully');
		expect(created.data).not.toHaveProperty('data');

		const update = await fetch(`${baseUrl}${basePath}/authors/update/${created.data.id}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', ...authed() },
			body: JSON.stringify({ name: 'Bobby' }),
		});
		expect(update.status).toBe(200);
		const updated = await update.json();
		expect(updated.data).toMatchObject({ id: created.data.id, name: 'Bobby' });
		expect(updated.message).toBe('Record updated successfully');

		const found = await fetch(`${baseUrl}${basePath}/authors/${created.data.id}`, { headers: authed() });
		expect((await found.json()).data).toMatchObject({ id: created.data.id, name: 'Bobby' });

		const list = await fetch(`${baseUrl}${basePath}/authors/list`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', ...authed() },
			body: JSON.stringify({ page: 1, perPage: 10 }),
		});
		expect(list.status).toBe(200);
		const rows = await list.json();
		expect(rows.data.some((row: any) => row.name === 'Bobby')).toBe(true);
	});

	it('list errors keep their typed status and never leak raw messages', async () => {
		const list = (search: string) =>
			fetch(`${baseUrl}${basePath}/authors/list`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', ...authed() },
				body: JSON.stringify({ page: 1, perPage: 10, search }),
			});
		const forbidden = await list('forbidden');
		expect(forbidden.status).toBe(403);
		expect((await forbidden.json()).message).toBe('No listing for you');

		const boom = await list('boom');
		expect(boom.status).toBe(500);
		expect((await boom.json()).message).toBe('Internal server error');
	});

	it('404s unknown resources through resolveResource', async () => {
		const res = await fetch(`${baseUrl}${basePath}/nope/list`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', ...authed() },
			body: JSON.stringify({}),
		});
		expect(res.status).toBe(404);
	});

	it('refreshes the session from the scoped refresh cookie', async () => {
		const login = await fetch(`${baseUrl}${basePath}/auth/login`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ provider: 'test', email: alice.email, password: 'secret' }),
		});
		const refreshCookie = login.headers.getSetCookie().find(c => c.startsWith('kratosjs_refresh_token='))!;
		const refreshToken = refreshCookie.split(';')[0];

		const res = await fetch(`${baseUrl}${basePath}/auth/refresh`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Cookie: refreshToken },
			body: JSON.stringify({}),
		});
		expect(res.status).toBe(200);
		expect((await res.json()).tokens.expiresIn).toBeGreaterThan(0);
	});

	it('reports the exact route table: custom routes first, then panel routes', async () => {
		const routes = panel.getRegisteredRoutes();
		expect(routes[0]).toEqual({ method: 'GET', path: `${basePath}/greet` });
		expect(routes).toContainEqual({ method: 'GET', path: `${basePath}/meta` });
		expect(routes).toContainEqual({ method: 'POST', path: `${basePath}/auth/login` });
		expect(routes).toContainEqual({ method: 'POST', path: `${basePath}/:resource/list` });
	});
});

describe('Panel with a custom panelPath', () => {
	let p: Panel;
	let a: InMemoryHttpAdapter;
	let url: string;

	beforeAll(async () => {
		a = new InMemoryHttpAdapter();
		p = Panel.make('admin')
			.httpAdapter(a)
			.adminClient(false)
			.panelPath('/admin/') // trailing slash normalizes to '/admin'
			.orm(
				{ driver: SqliteDriver, dbName: ':memory:', entities: [Author], allowGlobalContext: true },
				{ migrate: false, updateSchema: true },
			)
			.resources([AuthorResource])
			.auth({
				jwt: { secret: 'test-secret', accessTokenExpiry: '15m', refreshTokenExpiry: '7d' },
				providers: [new TestAuthProvider()],
				getUserById: async id => (id === alice.id ? alice : null),
			});

		await p.start(0);
		url = `http://127.0.0.1:${a.getPort()}`;
	});

	afterAll(async () => {
		await p.stop();
		await p.getOrm().close(true);
	});

	it('normalizes the panel path (trailing slash stripped)', () => {
		expect(p.getPanelPath()).toBe('/admin');
	});

	it('leaves the API path independent and reachable', async () => {
		const res = await fetch(`${url}/kratosjs/api/meta`);
		expect(res.status).toBe(200);
		expect((await res.json()).basePath).toBe('/kratosjs/api');
	});

	it("leaves the root free (panelPath does not take over '/')", async () => {
		// With the UI scoped to /admin, an unmatched root GET 404s instead of being
		// swallowed by the SPA — the app is free to serve '/' via the raw adapter instance.
		const res = await fetch(`${url}/`);
		expect(res.status).toBe(404);
	});

	it('still logs in (auth unaffected by the UI path)', async () => {
		const res = await fetch(`${url}/kratosjs/api/auth/login`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ provider: 'test', email: alice.email, password: 'secret' }),
		});
		expect(res.status).toBe(200);
		expect((await res.json()).status).toBe('authenticated');
	});
});

describe('auth routes take JSON only (#13)', () => {
	let p: Panel;
	let url: string;

	beforeAll(async () => {
		const adapter = new InMemoryHttpAdapter();
		p = Panel.make('admin')
			.httpAdapter(adapter)
			.adminClient(false)
			.orm(
				{ driver: SqliteDriver, dbName: ':memory:', entities: [Author], allowGlobalContext: true },
				{ migrate: false, updateSchema: true },
			)
			.auth({
				jwt: { secret: 'test-secret', accessTokenExpiry: '15m', refreshTokenExpiry: '7d' },
				providers: [new TestAuthProvider()],
				getUserById: async id => (id === alice.id ? alice : null),
			});
		await p.start(0);
		url = `http://127.0.0.1:${adapter.getPort()}`;
	});

	afterAll(async () => {
		await p.stop();
		await p.getOrm().close(true);
	});

	it('answers 415 to a urlencoded sign-in before the body is read', async () => {
		const res = await fetch(`${url}/kratosjs/api/auth/login`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ provider: 'test', email: alice.email, password: 'secret' }).toString(),
		});
		expect(res.status).toBe(415);
		expect(await res.json()).toMatchObject({ code: 'unsupported_media_type' });
	});

	it('answers 415 to a body without a content type', async () => {
		const res = await fetch(`${url}/kratosjs/api/auth/login`, {
			method: 'POST',
			body: new Blob([JSON.stringify({ provider: 'test', email: alice.email, password: 'secret' })]),
		});
		expect(res.status).toBe(415);
	});
});

describe('viewsOnly() keeps the auth routes (#35)', () => {
	it('lists app routes and /auth/*, no resource API', () => {
		const p = Panel.make('site')
			.httpAdapter(new InMemoryHttpAdapter())
			.viewsOnly()
			.auth({
				jwt: { secret: 'test-secret', accessTokenExpiry: '15m', refreshTokenExpiry: '7d' },
				providers: [new TestAuthProvider()],
				getUserById: async id => (id === alice.id ? alice : null),
			});
		p.route('get', '/', (_req, reply) => reply.html('<p>home</p>'));
		const routes = p.printRoutes();
		expect(routes).toContain('GET / (app)');
		expect(routes).toContain('POST /kratosjs/api/auth/login (auth)');
		expect(routes).not.toMatch(/\/kratosjs\/api\/(meta|:resource|media\/upload)/);
		// Signed private-media links on view pages keep working (the token is the check)
		expect(routes).toContain('GET /kratosjs/api/media/file/:bucket/:token (panel)');
		expect(routes.split('\n').filter(line => !/ \((app|auth)\)$/.test(line))).toEqual([
			'GET /kratosjs/api/media/file/:bucket/:token (panel)',
		]);
	});
});
