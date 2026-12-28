import { MikroORM } from '@mikro-orm/core';
import { Migrator } from '@mikro-orm/migrations';
import { MongoDriver } from '@mikro-orm/mongodb';
import { MySqlDriver } from '@mikro-orm/mysql';
import { PostgreSqlDriver } from '@mikro-orm/postgresql';
import { SqliteDriver } from '@mikro-orm/sqlite';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
	authEntities,
	authMigrations,
	MikroOrmOAuthServerStore,
	oauthServerEntities,
	oauthServerMigrations,
	oauthServerSchema,
	runOAuthServerStoreContract,
} from '../../src';
import { MemoryOAuthServerStore } from '../../src/http/testing';

/** The store contract in memory, on SQLite and MongoDB, and with TEST_POSTGRES_URL / TEST_MYSQL_URL there too. */
runOAuthServerStoreContract('memory', () => new MemoryOAuthServerStore(), { describe, it, expect });

const env = process.env;
const databases = [
	{ name: 'sqlite', options: { driver: SqliteDriver, dbName: ':memory:' } },
	...(env.TEST_POSTGRES_URL
		? [{ name: 'postgresql', options: { driver: PostgreSqlDriver, clientUrl: env.TEST_POSTGRES_URL } }]
		: []),
	...(env.TEST_MYSQL_URL ? [{ name: 'mysql', options: { driver: MySqlDriver, clientUrl: env.TEST_MYSQL_URL } }] : []),
];

describe.each(databases)('on $name, made by the migrations', ({ name, options }) => {
	let orm: MikroORM;
	beforeAll(async () => {
		orm = await MikroORM.init({
			...(options as any),
			entities: [...authEntities('sql'), ...oauthServerEntities('sql')],
			extensions: [Migrator],
			migrations: {
				tableName: 'kratos_oauth_test_migrations',
				snapshot: false,
				migrationsList: oauthServerMigrations().map(c => ({ name: c.name, class: c })),
			},
		});
		await orm.migrator.up();
	});
	afterAll(async () => {
		await orm?.migrator.down({ to: 0 }).catch(() => undefined);
		await orm?.close(true);
	});

	runOAuthServerStoreContract(
		name,
		async () => {
			await orm.em.fork().nativeDelete(oauthServerEntities('sql')[0], {});
			return new MikroOrmOAuthServerStore(orm);
		},
		{ describe, it, expect },
	);

	it('has the table the entity describes', async () => {
		const update = await orm.schema.getUpdateSchemaSQL({ safe: true });
		expect(update.match(/[^\n]*kratos_oauth_grants[^\n]*/g) ?? []).toEqual([]);
	});

	it('refuses a migration of another dialect', async () => {
		const other = name === 'mysql' ? 'sqlite' : 'mysql';
		const [Migration] = oauthServerMigrations(other);
		const migration = new Migration(orm.em.getDriver(), orm.config);
		await expect(migration.up()).rejects.toThrow(/oauthServerMigrations/);
		expect(authMigrations(other)).toHaveLength(1);
	});
});

describe('on MongoDB', () => {
	let mongod: MongoMemoryServer;
	let orm: MikroORM;
	beforeAll(async () => {
		mongod = await MongoMemoryServer.create();
		orm = await MikroORM.init({
			driver: MongoDriver as any,
			clientUrl: mongod.getUri(),
			dbName: 'kratos-oauth-server',
			entities: oauthServerEntities('mongo'),
		});
		await oauthServerSchema().afterInitialize!(orm, { kind: 'mongo', options: {}, existingOrm: false } as any);
	}, 60_000);
	afterAll(async () => {
		await orm?.close(true);
		await mongod?.stop();
	});

	runOAuthServerStoreContract(
		'mongodb',
		async () => {
			await orm.em.fork().nativeDelete(oauthServerEntities('mongo')[0], {});
			return new MikroOrmOAuthServerStore(orm);
		},
		{ describe, it, expect },
	);

	it('has a unique index on the id and lets expired grants go', async () => {
		const db = (orm.em.getDriver().getConnection() as any).getDb();
		const indexes = await db.collection('kratos_oauth_grants').indexes();
		expect(indexes.find((index: any) => index.key.grant_id)).toMatchObject({ unique: true });
		expect(indexes.find((index: any) => index.key.expires_at)).toMatchObject({ expireAfterSeconds: 0 });
	});
});
