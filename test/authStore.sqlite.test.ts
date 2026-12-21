import { MikroORM } from '@mikro-orm/core';
import { Migrator } from '@mikro-orm/migrations';
import { MySqlDriver } from '@mikro-orm/mysql';
import { SqliteDriver } from '@mikro-orm/sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authEntities, authMigrations, MikroOrmAuthStore, runAuthStoreContract } from '../src';

/**
 * The MikroORM auth store on SQL, through the shared store contract. The tables come from the
 * auth migrations (not from updateSchema), so the contract also checks that the migrations match
 * the entities. SQLite always runs; set TEST_MYSQL_URL (for example
 * mysql://root@127.0.0.1:3306/kratos_store_test) to run MySQL too.
 */
const databases = [
	{ name: 'sqlite', options: { driver: SqliteDriver, dbName: ':memory:' } },
	...(process.env.TEST_MYSQL_URL
		? [{ name: 'mysql', options: { driver: MySqlDriver, clientUrl: process.env.TEST_MYSQL_URL } }]
		: []),
];

async function initOrm(options: object): Promise<MikroORM> {
	const orm = await MikroORM.init({
		...(options as any),
		entities: authEntities('sql'),
		extensions: [Migrator],
		allowGlobalContext: true,
		migrations: {
			tableName: 'kratos_store_test_migrations',
			snapshot: false,
			migrationsList: authMigrations().map(c => ({ name: c.name, class: c })),
		},
	});
	await orm.migrator.up();
	return orm;
}

async function empty(orm: MikroORM): Promise<void> {
	const em = orm.em.fork();
	for (const entity of authEntities('sql')) await em.nativeDelete(entity as any, {});
}

describe.each(databases)('MikroOrmAuthStore on $name', ({ options }) => {
	let orm: MikroORM;
	beforeAll(async () => {
		orm = await initOrm(options);
	});
	afterAll(async () => {
		if (!orm) return;
		await orm.migrator.down({ to: 0 }).catch(() => undefined);
		await orm.schema.drop({ dropMigrationsTable: true }).catch(() => undefined);
		await orm.close(true);
	});

	runAuthStoreContract(
		'MikroORM (SQL)',
		async () => {
			await empty(orm);
			return new MikroOrmAuthStore(orm);
		},
		{ describe, it, expect },
	);

	it('deleteUser is one transaction: a failure part way leaves every row (no token outlives the sessions)', async () => {
		await empty(orm);
		const store = new MikroOrmAuthStore(orm);
		const now = new Date();
		const later = new Date(now.getTime() + 3600_000);
		await store.sessions.create({
			idHash: 'atomic-session',
			guard: 'admin',
			userSource: 'admins',
			userId: '5',
			stage: 'active',
			createdAt: now,
			lastSeenAt: now,
			expiresAt: later,
			absoluteExpiresAt: later,
			confirmations: {},
			data: {},
		});
		await store.tokens.create({
			id: 'atomic-token',
			guard: 'api',
			userSource: 'admins',
			userId: '5',
			name: 't',
			secretHash: 'h',
			abilities: [],
			createdAt: now,
			lastUsedAt: null,
			expiresAt: later,
		});
		// The third delete fails (the identities table is gone for a moment)
		await orm.em.getConnection().execute('alter table kratos_identities rename to kratos_identities_away');
		try {
			await expect(store.deleteUser('admins', '5')).rejects.toThrow();
		} finally {
			await orm.em.getConnection().execute('alter table kratos_identities_away rename to kratos_identities');
		}
		expect(await store.sessions.find('atomic-session')).not.toBeNull();
		expect(await store.tokens.find('atomic-token')).not.toBeNull();
		expect(await store.deleteUser('admins', '5')).toEqual({ sessions: 1, tokens: 1, identities: 0 });
	});

	it('prunes in batches', async () => {
		await empty(orm);
		const store = new MikroOrmAuthStore(() => orm, { pruneBatchSize: 2 });
		const now = new Date(Math.floor(Date.now() / 1000) * 1000);
		const past = new Date(now.getTime() - 60_000);
		for (let i = 0; i < 5; i++) {
			await store.sessions.create({
				idHash: `expired-${i}`,
				guard: 'admin',
				userSource: 'admins',
				userId: String(i),
				stage: 'active',
				createdAt: past,
				lastSeenAt: past,
				expiresAt: past,
				absoluteExpiresAt: now,
				confirmations: {},
				data: {},
			});
			await store.counters.increment(`gone-${i}`, 1);
		}
		await store.counters.increment('kept', 60_000);
		await new Promise(resolve => setTimeout(resolve, 20));
		const result = await store.prune(new Date());
		expect(result).toEqual({ sessions: 5, tokens: 0, codes: 0, counters: 5 });
		const em = orm.em.fork();
		const [, , , , Counter] = authEntities('sql');
		expect((await em.find(Counter as any, {})).map((row: any) => row.key)).toEqual(['kept']);
	});

	// prune selects expired keys, then deletes them: a row renewed in between (a counter window
	// that restarted, a code put again) must stay, or the rate limit would start over
	it('prune keeps a row renewed between its select and its delete', async () => {
		await empty(orm);
		const store = new MikroOrmAuthStore(orm);
		await store.counters.increment('renewed', 1);
		await store.counters.increment('renewed', 1);
		await new Promise(resolve => setTimeout(resolve, 20));
		const fork = (store as any).em.bind(store);
		let renewed = false;
		(store as any).em = () => {
			const em = fork();
			const find = em.find.bind(em);
			em.find = async (...args: any[]) => {
				const rows = await find(...args);
				if (!renewed && rows.length > 0) {
					renewed = true;
					await store.counters.increment('renewed', 60_000); // a new window starts
				}
				return rows;
			};
			return em;
		};
		expect(await store.prune(new Date())).toMatchObject({ counters: 0 });
		expect(renewed).toBe(true);
		expect(await store.counters.get('renewed')).toMatchObject({ count: 1 });
	});

	// MySQL: the auth migration makes the tables binary-collated (the default collation ignores
	// case and accents, so 'Abc' and 'abc' would be one OAuth subject)
	it('makes tables whose strings compare exactly', async () => {
		const store = new MikroOrmAuthStore(orm);
		await empty(orm);
		const at = new Date(Math.floor(Date.now() / 1000) * 1000);
		const base = { userSource: 'players', provider: 'oidc', userId: '1', emailAtLink: null, createdAt: at };
		await store.identities.create({ ...base, subject: 'Abc' });
		await store.identities.create({ ...base, subject: 'abc', userId: '2' });
		await store.identities.create({ ...base, subject: 'abé', userId: '3' });
		await store.identities.create({ ...base, subject: 'abe', userId: '4' });
		expect((await store.identities.listForUser('players', '2')).map(i => i.subject)).toEqual(['abc']);
	});

	it('names every table and column explicitly (the migrations match whatever naming strategy)', async () => {
		const tables = [...orm.getMetadata()].map(meta => meta.tableName).sort();
		expect(tables).toEqual([
			'kratos_access_tokens',
			'kratos_auth_codes',
			'kratos_auth_counters',
			'kratos_identities',
			'kratos_sessions',
		]);
		const session = [...orm.getMetadata()].find(meta => meta.className === 'KratosSession')!;
		expect(session.properties.absoluteExpiresAt.fieldNames).toEqual(['absolute_expires_at']);
		expect(session.primaryKeys).toEqual(['idHash']);
	});
});
