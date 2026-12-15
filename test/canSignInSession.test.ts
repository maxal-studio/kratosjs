import { SqliteDriver } from '@mikro-orm/sqlite';
import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EmailAuthProvider, Panel, hashPassword } from '../src';
import { InMemoryHttpAdapter, createTestClient } from '../src/http/testing';

/**
 * `canSignIn` refused a deactivated user at sign-in only: an existing session kept
 * refreshing (a new refresh token each time) and `/auth/me` kept answering.
 */
const Member = new EntitySchema<any>({
	name: 'Member',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		email: { type: 'string' },
		password: { type: 'string' },
		name: { type: 'string', nullable: true },
		active: { type: 'boolean', default: true },
	} as any,
});

let panel: Panel;

beforeAll(async () => {
	panel = Panel.make('admin')
		.httpAdapter(new InMemoryHttpAdapter())
		.adminClient(false)
		.orm(
			{ driver: SqliteDriver, dbName: ':memory:', entities: [Member], allowGlobalContext: true },
			{ migrate: false, updateSchema: true },
		)
		.auth({
			jwt: { secret: 'a-test-secret-that-is-long-enough-0123456789', accessTokenExpiry: '15m' },
			userEntity: Member,
			providers: [new EmailAuthProvider()],
			canSignIn: (member: any) => member.active === true,
		});
	await panel.start(0);
	const em = panel.getEm().fork();
	em.create(Member, { email: 'ann@example.com', password: await hashPassword('secret-pass'), active: true });
	await em.flush();
});

afterAll(async () => {
	await panel.stop({ closeDatabase: true });
});

describe('canSignIn on an existing session', () => {
	it('ends refresh and /auth/me once the user is deactivated', async () => {
		const client = createTestClient(panel);
		await client.login({ email: 'ann@example.com', password: 'secret-pass' });
		expect((await client.get('/auth/me')).status).toBe(200);
		expect((await client.post('/auth/refresh')).status).toBe(200);

		await panel.getEm().fork().nativeUpdate(Member, { email: 'ann@example.com' }, { active: false });

		expect((await client.post('/auth/refresh')).status).toBe(401);
		expect((await client.get('/auth/me')).status).toBe(401);
	});
});
