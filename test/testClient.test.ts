import { SqliteDriver } from '@mikro-orm/sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BaseResource, FormBuilder, Panel, TableBuilder, TextColumn, TextInput } from '../src';
import type { AuthUser } from '../src';
import { AuthProvider } from '../src/auth/AuthProvider';
import { InMemoryHttpAdapter, createTestClient } from '../src/http/testing';
import { Author } from './entities.sql';

/**
 * `createTestClient(panel)` from `@maxal_studio/kratosjs/testing`: a cookie jar that signs in
 * through the panel's own login route and calls the API the way the admin client does
 * (same-origin `Origin`, JSON bodies), so app tests need no cookie parsing of their own.
 */
const alice: AuthUser = { id: '1', email: 'alice@example.com', name: 'Alice' };

class TestAuthProvider extends AuthProvider {
	constructor() {
		super({ name: 'test', label: 'Test' });
	}
	async authenticate(credentials: any): Promise<any | null> {
		return credentials?.email === alice.email && credentials?.password === 'secret' ? { ...alice } : null;
	}
}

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
			jwt: { secret: 'a-test-secret-that-is-long-enough-0123456789', accessTokenExpiry: '15m' },
			providers: [new TestAuthProvider()],
			getUserById: async id => (String(id) === alice.id ? alice : null),
		});
	panel.route('get', '/hello', (_req, reply) => reply.json({ hello: 'world' }));
	await panel.start(0);
});

afterAll(async () => {
	await panel.stop({ closeDatabase: true });
});

describe('createTestClient(panel)', () => {
	it('answers 401 before sign-in and keeps the session cookies after login()', async () => {
		const client = createTestClient(panel);
		expect((await client.post('/authors/list', {})).status).toBe(401);

		const login = await client.login({ provider: 'test', email: alice.email, password: 'secret' });
		expect(login.status).toBe(200);
		expect(client.cookie('kratosjs_access_token')).toBeTruthy();

		// A cookie-authenticated write passes the cross-site check (same-origin Origin)
		const created = await client.post('/authors', { name: 'Ann', email: 'ann@example.com' });
		expect(created.status).toBe(201);
		expect(created.body).toMatchObject({ data: { name: 'Ann' } });

		const list = await client.post('/authors/list', {});
		expect(list.status).toBe(200);
		expect((list.body as { data: unknown[] }).data).toHaveLength(1);
	});

	it('throws on a failed login, with the answer', async () => {
		const client = createTestClient(panel);
		await expect(client.login({ provider: 'test', email: alice.email, password: 'wrong' })).rejects.toThrow(
			/Sign-in failed \(401\)/,
		);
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
		await client.login({ provider: 'test', email: alice.email, password: 'secret' });
		client.logout();
		expect(client.cookie('kratosjs_access_token')).toBeUndefined();
		expect((await client.post('/authors/list', {})).status).toBe(401);
	});
});
