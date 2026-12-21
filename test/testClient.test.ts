import { SqliteDriver } from '@mikro-orm/sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BaseResource, FormBuilder, Panel, TableBuilder, TextColumn, TextInput } from '../src';
import { sessionGuard, tokenGuard } from '../src';
import { InMemoryHttpAdapter, MemoryAuthStore, createTestClient, memoryUsers } from '../src/http/testing';
import { Author } from './entities.sql';

/**
 * `createTestClient(panel)` from `@maxal_studio/kratosjs/testing`: a cookie jar that signs in
 * through the panel's own login route and calls the API the way the admin client does
 * (same-origin `Origin`, JSON bodies, the session's CSRF token on writes), so app tests need
 * no cookie parsing of their own. 5.0: password sign-in over memoryUsers, `actingAs`,
 * `withToken` (4.x: a custom AuthProvider and JWT cookies).
 */
const alice = { id: '1', email: 'alice@example.com', name: 'Alice' };

class AuthorResource extends BaseResource {
	static slug = 'authors';
	static entity = Author;
	static form() {
		return FormBuilder.make().schema([TextInput.make('name').required(), TextInput.make('email')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('name')]);
	}
}

let panel: Panel;

beforeAll(async () => {
	panel = Panel.make('admin')
		.httpAdapter(new InMemoryHttpAdapter())
		.adminClient(false)
		.orm(
			{ driver: SqliteDriver, dbName: ':memory:', entities: [Author], allowGlobalContext: true },
			{ migrate: false, updateSchema: true },
		)
		.resources([AuthorResource])
		.auth({
			secret: 'a-test-secret-that-is-long-enough-0123456789',
			users: { default: memoryUsers([{ ...alice, password: 'secret' }]) },
			guards: { admin: sessionGuard({ users: 'default' }), api: tokenGuard({ users: 'default' }) },
			store: new MemoryAuthStore(),
		});
	panel.route('get', '/hello', (_req, reply) => reply.json({ hello: 'world' }));
	panel.route('post', '/api/ping', { guard: 'api' }, (req, reply) => reply.json({ user: req.auth!.user.id }));
	await panel.start(0);
});

afterAll(async () => {
	await panel.stop({ closeDatabase: true });
});

describe('createTestClient(panel)', () => {
	it('answers 401 before sign-in and keeps the session cookies after login()', async () => {
		const client = createTestClient(panel);
		expect((await client.post('/authors/list', {})).status).toBe(401);

		const login = await client.login({ email: alice.email, password: 'secret' });
		expect(login.status).toBe(200);
		expect(client.cookie('kratos_admin_session')).toBeTruthy();
		expect(login.csrfToken).toBeTruthy();

		// A cookie-authenticated write passes the cross-site check (same-origin Origin) and
		// carries the CSRF token
		const created = await client.post('/authors', { name: 'Ann', email: 'ann@example.com' });
		expect(created.status).toBe(201);
		expect(created.body).toMatchObject({ data: { name: 'Ann' } });

		const list = await client.post('/authors/list', {});
		expect(list.status).toBe(200);
		expect((list.body as { data: unknown[] }).data).toHaveLength(1);
	});

	it('throws on a failed login, with the answer', async () => {
		const client = createTestClient(panel);
		await expect(client.login({ email: alice.email, password: 'wrong' })).rejects.toThrow(/Sign-in failed \(401\)/);
	});

	it('calls routes outside the API base path with an absolute path', async () => {
		const client = createTestClient(panel);
		expect(client.apiUrl).toBe(`${client.baseUrl}/kratosjs/api`);
		const res = await client.get('/hello', { root: true });
		expect(res.body).toEqual({ hello: 'world' });
		expect(res.headers.get('x-request-id')).toBeTruthy();
	});

	it('logout() forgets the session', async () => {
		const client = createTestClient(panel);
		await client.login({ email: alice.email, password: 'secret' });
		client.logout();
		expect(client.cookie('kratos_admin_session')).toBeUndefined();
		expect((await client.post('/authors/list', {})).status).toBe(401);
	});

	it('actingAs() signs in without a password', async () => {
		const client = await createTestClient(panel).actingAs({ id: 1 });
		expect(((await client.get('/auth/me')).body as any).user.email).toBe(alice.email);
		expect((await client.post('/authors/list', {})).status).toBe(200);
	});

	it('withToken() sends a bearer token, no cookies and no CSRF token', async () => {
		const token = await panel.auth().tokens.create({ guard: 'api', user: { id: 1 }, name: 't', expiresIn: '1h' });
		const signedIn = await createTestClient(panel).actingAs({ id: 1 });
		const api = signedIn.withToken(token.plainText);
		const res = await api.post('/api/ping', {}, { root: true });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ user: '1' });
		// The token client never sends the session: the panel API (session guard only) refuses it
		expect((await api.post('/authors/list', {})).status).toBe(401);
	});

	it('keeps Secure __Host- cookies of an https panel (behind a proxy) in its jar', async () => {
		const proxied = Panel.make('admin')
			.httpAdapter(new InMemoryHttpAdapter())
			.adminClient(false)
			.http({ trustProxy: 'loopback' })
			.auth({
				secret: 'a-test-secret-that-is-long-enough-0123456789',
				users: { default: memoryUsers([{ ...alice, password: 'secret' }]) },
				store: new MemoryAuthStore(),
			});
		await proxied.start(0);
		try {
			const client = createTestClient(proxied);
			const https = { headers: { 'X-Forwarded-Proto': 'https' } };
			const csrf = await client.get<{ csrfToken: string }>('/auth/csrf', https);
			const login = await client.post(
				'/auth/login',
				{ provider: 'password', email: alice.email, password: 'secret' },
				{ headers: { ...https.headers, 'X-Kratos-CSRF': csrf.body.csrfToken } },
			);
			expect(login.status).toBe(200);
			expect(login.headers.getSetCookie().join('\n')).toMatch(/__Host-kratos_admin_session=[^;]+;.*Secure/);
			expect(client.cookie('__Host-kratos_admin_session')).toMatch(/^[A-Za-z0-9_-]{43}$/);
			expect(((await client.get('/auth/me', https)).body as any).user.email).toBe(alice.email);
		} finally {
			await proxied.stop();
		}
	});
});
