import fs from 'fs';
import os from 'os';
import path from 'path';
import { MikroORM } from '@mikro-orm/core';
import { SqliteDriver } from '@mikro-orm/sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { authEntities, MikroOrmAuthStore, MikroOrmOAuthServerStore, oauthServerEntities } from '../../src';
import { makeStoredGrant } from '../../src/auth/oauthServer/contract';

/**
 * With `replicas` MikroORM sends reads there. Whether a session, a token or a grant is still
 * alive must come from the primary: here the replica never receives a write.
 */
let dir: string;
let orm: MikroORM;
beforeEach(async () => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-replica-'));
	const entities = [...authEntities('sql'), ...oauthServerEntities('sql')];
	for (const file of ['replica.db', 'primary.db']) {
		const one = await MikroORM.init({ driver: SqliteDriver as any, dbName: path.join(dir, file), entities });
		await one.schema.create();
		await one.close(true);
	}
	orm = await MikroORM.init({
		driver: SqliteDriver as any,
		dbName: path.join(dir, 'primary.db'),
		replicas: [{ driverOptions: { dbName: path.join(dir, 'replica.db') } }] as any,
		entities,
	});
});
afterEach(async () => {
	await orm.close(true);
	fs.rmSync(dir, { recursive: true, force: true });
});

it('reads sessions, tokens, counters and grants from the primary database', async () => {
	const grants = new MikroOrmOAuthServerStore(orm);
	const auth = new MikroOrmAuthStore(orm);
	const soon = new Date(Date.now() + 60_000);
	const grant = makeStoredGrant({ expiresAt: soon });
	await grants.create(grant);
	expect(await orm.em.fork().find(oauthServerEntities('sql')[0], {})).toEqual([]); // a plain read asks the replica
	expect(await grants.find(grant.id)).not.toBe(null);
	expect(await grants.listForUser(grant.userSource, grant.userId)).toHaveLength(1);

	await auth.sessions.create({
		idHash: 'hash',
		userSource: 'default',
		userId: '1',
		guard: 'admin',
		stage: 'active',
		data: {},
		confirmations: {},
		createdAt: new Date(),
		lastSeenAt: new Date(),
		expiresAt: soon,
		absoluteExpiresAt: soon,
	});
	expect(await auth.sessions.find('hash')).not.toBe(null);
	await auth.counters.increment('key', 60_000);
	expect((await auth.counters.get('key'))?.count).toBe(1);
	await auth.codes.put({
		purpose: 'login',
		keyHash: 'key',
		codeHash: 'code',
		maxAttempts: 5,
		expiresAt: soon,
	});
	expect(await auth.codes.consume('login', 'key', 'other', new Date())).not.toBe('missing');
	await auth.tokens.create({
		id: 'token',
		secretHash: 'hash',
		guard: 'api',
		userSource: 'default',
		userId: '1',
		name: 'x',
		abilities: [],
		createdAt: new Date(),
		lastUsedAt: null,
		expiresAt: null,
	});
	expect(await auth.tokens.find('token')).not.toBe(null);
});
