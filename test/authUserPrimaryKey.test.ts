import { SqliteDriver } from '@mikro-orm/sqlite';
import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Panel } from '../src';
import { hashPassword } from '../src/auth/password';
import { InMemoryHttpAdapter } from '../src/http/testing';

/**
 * KJS-04: the default getUserById must not cast the token's user id with Number():
 * UUID primary keys resolved to { id: NaN } and /me + /refresh logged users out.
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
		.auth({ jwt: { secret: 'a-test-secret-of-enough-length' }, userEntity: entity });
	await panel.start(0);
	const em = panel.getEm().fork();
	em.create(entity as any, {
		...(id ? { id } : {}),
		email: 'alice@example.com',
		password: await hashPassword('secret', 4),
	});
	await em.flush();
	return { adapter, base: `http://127.0.0.1:${adapter.getPort()}/kratosjs/api/auth` };
}

async function loginAndMe(base: string) {
	const login = await fetch(`${base}/login`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ provider: 'email', email: 'alice@example.com', password: 'secret' }),
	});
	expect(login.status).toBe(200);
	const cookie = login.headers
		.getSetCookie()
		.map(c => c.split(';')[0])
		.join('; ');
	return fetch(`${base}/me`, { headers: { cookie } });
}

describe('default getUserById primary keys', () => {
	const adapters: InMemoryHttpAdapter[] = [];
	afterAll(async () => {
		await Promise.all(adapters.map(a => a.close()));
	});

	it('resolves a UUID primary key from the token (no Number() cast)', async () => {
		const id = '0190b2a4-7c1e-7d3a-9f00-1234567890ab';
		const { adapter, base } = await boot(UuidUser, id);
		adapters.push(adapter);
		const me = await loginAndMe(base);
		expect(me.status).toBe(200);
		const body = await me.json();
		expect(JSON.stringify(body)).toContain(id);
	});

	it('still resolves a numeric primary key', async () => {
		const { adapter, base } = await boot(NumericUser);
		adapters.push(adapter);
		const me = await loginAndMe(base);
		expect(me.status).toBe(200);
		expect(JSON.stringify(await me.json())).toContain('alice@example.com');
	});
});
