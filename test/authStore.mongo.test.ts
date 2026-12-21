import { MikroORM } from '@mikro-orm/core';
import { MongoDriver } from '@mikro-orm/mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authEntities, MikroOrmAuthStore, runAuthStoreContract } from '../src';
import { OrmManager } from '../src/panel/OrmManager';
import { registerAuthStore } from '../src/auth/store';

/**
 * The MikroORM auth store on MongoDB (a standalone server: no transactions), through the shared
 * store contract, and the indexes start ensures whatever `updateSchema` says.
 */
let mongod: MongoMemoryServer;
let orm: MikroORM;

beforeAll(async () => {
	mongod = await MongoMemoryServer.create();
	orm = await MikroORM.init({
		driver: MongoDriver,
		clientUrl: mongod.getUri(),
		dbName: 'kratos-auth-store',
		entities: authEntities('mongo'),
		allowGlobalContext: true,
		ensureIndexes: true,
	});
}, 60_000);

afterAll(async () => {
	await orm?.close(true);
	await mongod?.stop();
});

async function empty(): Promise<void> {
	const em = orm.em.fork();
	for (const entity of authEntities('mongo')) await em.nativeDelete(entity as any, {});
}

describe('MikroOrmAuthStore on MongoDB', () => {
	runAuthStoreContract(
		'MikroORM (MongoDB)',
		async () => {
			await empty();
			return new MikroOrmAuthStore(orm);
		},
		{ describe, it, expect },
	);

	it('prunes in batches, counters included', async () => {
		await empty();
		const store = new MikroOrmAuthStore(orm, { pruneBatchSize: 2 });
		for (let i = 0; i < 5; i++) await store.counters.increment(`gone-${i}`, 1);
		await store.counters.increment('kept', 60_000);
		await new Promise(resolve => setTimeout(resolve, 20));
		expect(await store.prune(new Date())).toEqual({ sessions: 0, tokens: 0, codes: 0, counters: 5 });
		const db = (orm.em.getDriver().getConnection() as any).getDb();
		expect(await db.collection('kratos_auth_counters').countDocuments()).toBe(1);
	});
});

describe('auth store indexes on MongoDB', () => {
	it('are ensured at start with updateSchema off', async () => {
		const manager = new OrmManager();
		manager.configure(
			{
				driver: MongoDriver,
				clientUrl: mongod.getUri(),
				dbName: 'kratos-auth-indexes',
				allowGlobalContext: true,
			},
			{ migrate: false, updateSchema: false },
		);
		registerAuthStore(manager);
		await manager.initialize([]);
		try {
			const db = (manager.getOrm().em.getDriver().getConnection() as any).getDb();
			const indexes = async (name: string) =>
				Object.fromEntries(
					(await db.collection(name).indexes()).map((index: any) => [
						index.name,
						{ key: index.key, unique: !!index.unique, ttl: index.expireAfterSeconds },
					]),
				);
			expect(await indexes('kratos_sessions')).toMatchObject({
				kratos_sessions_pk_unique: { key: { id_hash: 1 }, unique: true },
				kratos_sessions_user_idx: { key: { user_source: 1, user_id: 1 }, unique: false },
				kratos_sessions_expires_idx: { key: { expires_at: 1 }, ttl: 0 },
			});
			expect(await indexes('kratos_access_tokens')).toMatchObject({
				kratos_access_tokens_pk_unique: { key: { token_id: 1 }, unique: true },
				kratos_access_tokens_expires_idx: { key: { expires_at: 1 }, ttl: 0 },
			});
			expect(await indexes('kratos_identities')).toMatchObject({
				kratos_identities_subject_unique: { key: { user_source: 1, provider: 1, subject: 1 }, unique: true },
				kratos_identities_user_idx: { key: { user_source: 1, user_id: 1 }, unique: false },
			});
			expect(await indexes('kratos_auth_codes')).toMatchObject({
				kratos_auth_codes_key_unique: { key: { purpose: 1, key_hash: 1 }, unique: true },
				kratos_auth_codes_expires_idx: { key: { expires_at: 1 }, ttl: 0 },
			});
			expect(await indexes('kratos_auth_counters')).toMatchObject({
				kratos_auth_counters_pk_unique: { key: { key: 1 }, unique: true },
				kratos_auth_counters_expires_idx: { key: { expires_at: 1 }, ttl: 0 },
			});

			// A second start ensures them again without a conflict (MikroORM's ensureIndexes too)
			await (manager.getOrm().schema as any).ensureIndexes();
			const again = new OrmManager();
			again.configure(
				{
					driver: MongoDriver,
					clientUrl: mongod.getUri(),
					dbName: 'kratos-auth-indexes',
					allowGlobalContext: true,
				},
				{ migrate: false, updateSchema: true },
			);
			registerAuthStore(again);
			await again.initialize([]);
			await again.getOrm().close(true);
		} finally {
			await manager.getOrm().close(true);
		}
	}, 60_000);
});
