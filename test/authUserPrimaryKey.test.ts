import { SqliteDriver } from '@mikro-orm/sqlite';
import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Panel, entityUsers } from '../src';
import { hashPassword } from '../src/auth/password';
import { InMemoryHttpAdapter, MemoryAuthStore, createTestClient } from '../src/http/testing';

/**
 * KJS-04: the user lookup must not cast the stored user id with Number(): UUID primary keys
 * resolved to { id: NaN } and logged users out. 5.0: entityUsers() reads the session row's
 * user id (a string) by the entity's primary key; actingAs() and tokens take the same path.
 */
const UuidUser = new EntitySchema<any>({
	name: 'UuidUser',
	properties: {
		id: { type: 'uuid', primary: true },
		email: { type: 'string' },
		password: { type: 'string' },
		firstname: { type: 'string', nullable: true },
	} as any,
});

const NumericUser = new EntitySchema<any>({
	name: 'NumericUser',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		email: { type: 'string' },
		password: { type: 'string' },
	} as any,
});

async function boot(entity: EntitySchema<any>, id?: string) {
	const adapter = new InMemoryHttpAdapter();
	const panel = Panel.make('admin')
		.httpAdapter(adapter)
		.adminClient(false)
		.orm(
			{ driver: SqliteDriver, dbName: ':memory:', entities: [UuidUser, NumericUser], allowGlobalContext: true },
			{ migrate: false, updateSchema: true },
		)
		.auth({
			secret: 'a-test-secret-that-is-long-enough-0123456789',
			users: { default: entityUsers({ entity }) },
			store: new MemoryAuthStore(),
		});
	await panel.start(0);
	const em = panel.getEm().fork();
	em.create(entity as any, {
		...(id ? { id } : {}),
		email: 'alice@example.com',
		password: await hashPassword('secret', 4),
	});
	await em.flush();
	return { adapter, panel };
}

async function loginAndMe(panel: Panel) {
	const client = createTestClient(panel);
	expect((await client.login({ email: 'alice@example.com', password: 'secret' })).status).toBe(200);
	return client.get('/auth/me');
}

describe('entityUsers primary keys', () => {
	const adapters: InMemoryHttpAdapter[] = [];
	afterAll(async () => {
		await Promise.all(adapters.map(a => a.close()));
	});

	it('resolves a UUID primary key from the token (no Number() cast)', async () => {
		const id = '0190b2a4-7c1e-7d3a-9f00-1234567890ab';
		const { adapter, panel } = await boot(UuidUser, id);
		adapters.push(adapter);
		const me = await loginAndMe(panel);
		expect(me.status).toBe(200);
		expect(JSON.stringify(me.body)).toContain(id);
		const acting = await createTestClient(panel).actingAs({ id });
		expect(JSON.stringify((await acting.get('/auth/me')).body)).toContain(id);
	});

	it('still resolves a numeric primary key', async () => {
		const { adapter, panel } = await boot(NumericUser);
		adapters.push(adapter);
		const me = await loginAndMe(panel);
		expect(me.status).toBe(200);
		expect(JSON.stringify(me.body)).toContain('alice@example.com');
	});
});
