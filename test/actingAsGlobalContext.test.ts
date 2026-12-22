import { SqliteDriver } from '@mikro-orm/sqlite';
import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Panel, entityUsers } from '../src';
import { hashPassword } from '../src/auth/password';
import { InMemoryHttpAdapter, createTestClient } from '../src/http/testing';

/**
 * `createTestClient(panel).actingAs(user)` under MikroORM's default `allowGlobalContext: false`
 * (E2 review: every `actingAs` of the 2FA plugin's real-flow tests failed). `actingAs` runs
 * outside a request, and the user source looked the user up on the global EntityManager, which
 * MikroORM refuses there ("Using global EntityManager instance methods for context specific
 * actions is disallowed"). Outside a request a user source now gets a fork.
 */
const ActingUser = new EntitySchema<any>({
	name: 'ActingUser',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		email: { type: 'string' },
		password: { type: 'string' },
	} as any,
});

let panel: Panel;
let userId: number;

beforeAll(async () => {
	panel = Panel.make('admin')
		.httpAdapter(new InMemoryHttpAdapter())
		.adminClient(false)
		.orm(
			{ driver: SqliteDriver, dbName: ':memory:', entities: [ActingUser], allowGlobalContext: false },
			{ migrate: false, updateSchema: true },
		)
		// The default store: core's tables in the same database
		.auth({
			secret: 'a-test-secret-that-is-long-enough-0123456789',
			users: { default: entityUsers({ entity: ActingUser }) },
		});
	await panel.start(0);
	const em = panel.getEm().fork();
	const user = em.create(ActingUser as any, {
		email: 'alice@example.com',
		password: await hashPassword('secret', 4),
	});
	await em.flush();
	userId = (user as any).id;
});

afterAll(async () => {
	await panel?.stop();
});

describe('actingAs with allowGlobalContext: false', () => {
	it('signs the user in and a GET answers 200', async () => {
		const client = await createTestClient(panel).actingAs({ id: userId });
		const me = await client.get<{ user?: { email?: string } }>('/auth/me');
		expect(me.status).toBe(200);
		expect(JSON.stringify(me.body)).toContain('alice@example.com');
	});

	it('still answers "no user" for an id that does not exist', async () => {
		await expect(createTestClient(panel).actingAs({ id: 999 })).rejects.toThrow(/actingAs: no user "999"/);
	});

	it('a password sign-in and a GET still work (inside requests the request context is used)', async () => {
		const client = createTestClient(panel);
		expect((await client.login({ email: 'alice@example.com', password: 'secret' })).status).toBe(200);
		expect((await client.get('/auth/me')).status).toBe(200);
	});
});
