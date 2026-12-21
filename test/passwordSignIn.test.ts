import { SqliteDriver } from '@mikro-orm/sqlite';
import { EntitySchema } from '@mikro-orm/core';
import { getRounds, hashSync } from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
	BaseResource,
	FormBuilder,
	Panel,
	TableBuilder,
	TextColumn,
	TextInput,
	entityUsers,
	password,
	sessionGuard,
} from '../src';
import { InMemoryHttpAdapter, MemoryAuthStore, createTestClient } from '../src/http/testing';
import { SECRET } from './authPanel';

/**
 * `password()` sign-in over an entity user source (5.0, plan section 3 "Passwords"):
 * case-insensitive email and a `lazy: true` password field (Gamnoid #28), bcrypt cost 12 with a
 * rehash of lower-cost hashes, the 72-byte limit, a dummy hash for unknown users, and failed
 * attempts counted in the auth store.
 */
const Member = new EntitySchema<any>({
	name: 'Member',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		email: { type: 'string', unique: true },
		name: { type: 'string', nullable: true },
		password: { type: 'string', lazy: true, hidden: true },
		active: { type: 'boolean', default: true },
	} as any,
});

class MemberResource extends BaseResource {
	static slug = 'members';
	static entity = Member;
	static form() {
		return FormBuilder.make().schema([TextInput.make('email').required()]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('email')]);
	}
}

let panel: Panel;
let store: MemoryAuthStore;
const failures: unknown[] = [];

beforeAll(async () => {
	store = new MemoryAuthStore();
	panel = Panel.make('admin')
		.httpAdapter(new InMemoryHttpAdapter())
		.adminClient(false)
		.orm(
			{ driver: SqliteDriver, dbName: ':memory:', entities: [Member], allowGlobalContext: true },
			{ migrate: false, updateSchema: true },
		)
		.resources([MemberResource])
		.auth({
			secret: SECRET,
			users: { members: entityUsers({ entity: Member, canSignIn: user => user.active }) },
			guards: { admin: sessionGuard({ users: 'members' }) },
			methods: [password({ cost: 5, limits: { perIdentifier: 4, perIp: 50 } })],
			store,
		});
	panel.auth().on('sign_in_failed', event => void failures.push(event));
	await panel.start(0);
	const em = panel.getEm().fork();
	// Stored with capitals; the password at a cost below the configured 5
	em.create(Member, { email: 'Mixed.Case@Example.com', name: 'Mixed', password: hashSync('right-password', 4) });
	em.create(Member, {
		email: 'off@example.com',
		name: 'Off',
		password: hashSync('right-password', 5),
		active: false,
	});
	await em.flush();
});

afterAll(async () => {
	await panel.stop({ closeDatabase: true });
});

const storedHash = async (email: string) => {
	const em = panel.getEm().fork();
	const row = await em.findOne(Member, { email }, { populate: ['password'] as any });
	return (row as any)?.password as string;
};

describe('password(): the entity source (Gamnoid #28)', () => {
	it('signs in with a lazy password field and an email in other capitals', async () => {
		const client = createTestClient(panel);
		const session = await client.login({ email: 'mixed.case@example.com', password: 'right-password' });
		expect(session.user).toMatchObject({ id: '1', email: 'Mixed.Case@Example.com' });
		expect(JSON.stringify(session.body)).not.toContain('$2');
	});

	it('rehashes a hash of a lower cost on a good sign-in', async () => {
		const hash = await storedHash('Mixed.Case@Example.com');
		expect(getRounds(hash)).toBe(5); // rehashed by the sign-in above (stored at 4)
	});

	it('answers the same for a wrong password and an unknown email', async () => {
		const client = createTestClient(panel);
		await client.csrfToken();
		const wrong = await client.post('/auth/login', {
			provider: 'password',
			email: 'off@example.com',
			password: 'nope',
		});
		const unknown = await client.post('/auth/login', {
			provider: 'password',
			email: 'nobody@example.com',
			password: 'nope',
		});
		expect(wrong.status).toBe(401);
		expect(unknown.status).toBe(401);
		const { requestId: _a, ...wrongBody } = wrong.body as Record<string, unknown>;
		const { requestId: _b, ...unknownBody } = unknown.body as Record<string, unknown>;
		expect(wrongBody).toEqual(unknownBody);
		expect((wrong.body as any).code).toBe('invalid_credentials');
	});

	it('refuses a user canSignIn refuses (403 account_disabled)', async () => {
		const client = createTestClient(panel);
		await expect(client.login({ email: 'off@example.com', password: 'right-password' })).rejects.toThrow(/403/);
	});

	it('refuses a password over 72 bytes before any check', async () => {
		const client = createTestClient(panel);
		await client.csrfToken();
		const res = await client.post('/auth/login', {
			provider: 'password',
			email: 'mixed.case@example.com',
			password: 'é'.repeat(37),
		});
		expect(res.status).toBe(400);
		expect((res.body as any).code).toBe('password_too_long');
	});

	it('takes the 4.x method name "email" too', async () => {
		const client = createTestClient(panel);
		const session = await client.login({
			provider: 'email',
			email: 'MIXED.case@example.com',
			password: 'right-password',
		});
		expect(session.status).toBe(200);
	});
});

describe('password(): failed attempts and events', () => {
	it('counts failures per email in the auth store and answers 429 past the limit', async () => {
		const client = createTestClient(panel);
		await client.csrfToken();
		const attempt = () =>
			client.post('/auth/login', { provider: 'password', email: 'limited@example.com', password: 'nope' });
		for (let i = 0; i < 4; i++) expect((await attempt()).status).toBe(401);
		const limited = await attempt();
		expect(limited.status).toBe(429);
		expect(limited.headers.get('retry-after')).toMatch(/^\d+$/);
		expect(store.counterKeys().some(key => key.startsWith('login:id:'))).toBe(true);
	});

	it('emits sign_in_failed with the step and the user when it is known', async () => {
		failures.length = 0;
		const client = createTestClient(panel);
		await client.csrfToken();
		await client.post('/auth/login', { provider: 'password', email: 'off@example.com', password: 'secret-guess' });
		await client.post('/auth/login', {
			provider: 'password',
			email: 'ghost@example.com',
			password: 'secret-guess',
		});
		await client.post('/auth/login', { provider: 'password', email: 'off@example.com' });
		await client.post('/auth/login', { provider: 'nope', email: 'off@example.com', password: 'secret-guess' });
		expect(failures).toEqual([
			expect.objectContaining({
				reason: 'invalid_credentials',
				step: 'password',
				userId: '2',
				method: 'password',
			}),
			expect.not.objectContaining({ userId: expect.anything() }),
			expect.objectContaining({ reason: 'bad_request', step: 'request' }),
			expect.objectContaining({ reason: 'unknown_method', step: 'request' }),
		]);
		expect((failures[1] as any).reason).toBe('invalid_credentials');
		expect(JSON.stringify(failures)).not.toContain('secret-guess');
	});
});

describe('deleting a user through its resource', () => {
	it('removes their sessions and tokens', async () => {
		const em = panel.getEm().fork();
		em.create(Member, { email: 'gone@example.com', password: hashSync('pw', 4) });
		await em.flush();
		const gone: any = await em.findOne(Member, { email: 'gone@example.com' });
		const victim = await createTestClient(panel).actingAs({ id: gone.id });
		expect((await store.sessions.listForUser('members', String(gone.id))).length).toBe(1);
		const admin = createTestClient(panel);
		await admin.login({ email: 'mixed.case@example.com', password: 'right-password' });
		const res = await admin.post('/members/bulk-delete', { ids: [gone.id] });
		expect(res.status).toBe(200);
		expect(await store.sessions.listForUser('members', String(gone.id))).toEqual([]);
		expect((await victim.get('/auth/me')).status).toBe(401);
	});
});
