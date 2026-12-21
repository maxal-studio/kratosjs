import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EntitySchema, MikroORM } from '@mikro-orm/core';
import { Migration, Migrator } from '@mikro-orm/migrations';
import { MySqlDriver } from '@mikro-orm/mysql';
import { SqliteDriver } from '@mikro-orm/sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AUTH_MIGRATION_NAME, authEntities, authMigrations, scheduleAuthStorePrune } from '../src';
import { registerAuthStore } from '../src/auth/store';
import { createTableSql } from '../src/auth/store/mikroOrm/migrations';
import { AUTH_TABLES } from '../src/auth/store/mikroOrm/schema';
import { migrationsPackageAvailable, OrmManager } from '../src/panel/OrmManager';

/**
 * How the auth store's tables reach the app's database (plan section 3): registered like a
 * plugin's when KratosJs builds the ORM, checked (never created) when the app owns the ORM or
 * its migrations.
 */
const Note = new EntitySchema<any>({
	name: 'Note',
	properties: { id: { type: 'number', primary: true, autoincrement: true }, text: { type: 'string' } } as any,
});

const temp: string[] = [];
afterEach(() => {
	for (const dir of temp.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function tempDb(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-auth-store-'));
	temp.push(dir);
	return path.join(dir, 'app.sqlite');
}

/** Every SQL statement an ORM ran (MikroORM's query log). */
function queryLog(): { queries: string[]; options: Record<string, unknown> } {
	const queries: string[] = [];
	return {
		queries,
		options: {
			debug: ['query'],
			logger: (message: string) => queries.push(message),
		},
	};
}
const ddl = (queries: string[]) => queries.filter(q => /\b(create|alter|drop)\s+(table|index|unique)/i.test(q));

async function tableNames(orm: MikroORM): Promise<string[]> {
	const rows: Array<{ name: string }> = await orm.em
		.getConnection()
		.execute(`select name from sqlite_master where type = 'table' and name like 'kratos_%' order by name`);
	return rows.map(row => row.name);
}

const AUTH_TABLE_NAMES = AUTH_TABLES.map(t => t.table).sort();

class Migration20990101000000PluginTable extends Migration {
	async up(): Promise<void> {
		this.addSql('create table if not exists `plugin_table` (`id` integer not null primary key);');
	}
}

describe('auth store registration: KratosJs builds the ORM', () => {
	it('registers the auth migrations before the plugins and runs them', async () => {
		const manager = new OrmManager();
		manager.configure(
			{
				driver: SqliteDriver,
				dbName: ':memory:',
				entities: [Note],
				allowGlobalContext: true,
				migrations: { snapshot: false },
			},
			{ migrate: true },
		);
		manager.registerMigrations([Migration20990101000000PluginTable]);
		const store = registerAuthStore(manager);
		registerAuthStore(manager); // twice: once
		expect(manager.getSchemaContributions()).toEqual(['kratos-auth-store']);
		await manager.initialize([]);
		try {
			const executed = await manager.getOrm().migrator.getExecuted();
			expect(executed.map(m => m.name)).toEqual([AUTH_MIGRATION_NAME, Migration20990101000000PluginTable.name]);
			expect(await tableNames(manager.getOrm())).toEqual(AUTH_TABLE_NAMES);
			// the store works on the panel's ORM
			await store.counters.increment('k', 60_000);
			expect((await store.counters.get('k'))!.count).toBe(1);
		} finally {
			await manager.getOrm().close(true);
		}
	});

	it('runs an auth migration the app lists itself once (merged by name, any dialect variant)', async () => {
		const manager = new OrmManager();
		manager.configure(
			{
				driver: SqliteDriver,
				dbName: ':memory:',
				entities: [Note],
				extensions: [Migrator],
				allowGlobalContext: true,
				migrations: {
					snapshot: false,
					migrationsList: authMigrations('sqlite').map(c => ({ name: c.name, class: c })),
				},
			},
			{ migrate: true },
		);
		registerAuthStore(manager);
		await manager.initialize([]);
		try {
			const executed = await manager.getOrm().migrator.getExecuted();
			expect(executed.map(m => m.name)).toEqual([AUTH_MIGRATION_NAME]);
		} finally {
			await manager.getOrm().close(true);
		}
	});

	// MikroORM reads a migrations folder only while no migrationsList is set: the panel's list
	// must not hide the app's folder from the app's own migrator
	it("runs its migrations with an app that keeps its own in a folder, and leaves the folder to the app's migrator", async () => {
		const dbName = tempDb();
		const dir = path.dirname(dbName);
		fs.writeFileSync(
			path.join(dir, 'Migration20250101000000App.mjs'),
			`export class Migration20250101000000App {
				constructor(driver, config) { this.queries = []; }
				reset() { this.queries = []; }
				isTransactional() { return true; }
				setTransactionContext(ctx) { this.ctx = ctx; }
				addSql(sql) { this.queries.push(sql); }
				getQueries() { return this.queries; }
				async up() { this.addSql('create table app_table (id integer primary key)'); }
				async down() { this.addSql('drop table app_table'); }
			}`,
		);
		const manager = new OrmManager();
		manager.configure(
			{
				driver: SqliteDriver,
				dbName,
				entities: [Note],
				allowGlobalContext: true,
				extensions: [Migrator],
				migrations: { path: dir, glob: '*.mjs', snapshot: false },
			},
			{ migrate: true },
		);
		registerAuthStore(manager);
		await manager.initialize([]);
		const orm = manager.getOrm();
		try {
			expect(await tableNames(orm)).toEqual(AUTH_TABLE_NAMES);
			expect((await orm.migrator.getPending()).map(m => m.name)).toEqual(['Migration20250101000000App.mjs']);
			await orm.migrator.up();
			const rows = await orm.em
				.getConnection()
				.execute(`select name from sqlite_master where name = 'app_table'`);
			expect(rows).toHaveLength(1);
		} finally {
			await orm.close(true);
		}
	});

	it('without @mikro-orm/migrations, refuses to start unless updateSchema creates the tables', async () => {
		const log = queryLog();
		const manager = new OrmManager();
		manager.migrationsAvailable = async () => false;
		manager.configure(
			{ driver: SqliteDriver, dbName: ':memory:', entities: [Note], allowGlobalContext: true, ...log.options },
			{ migrate: true },
		);
		registerAuthStore(manager);
		await expect(manager.initialize([])).rejects.toThrow(
			/auth store needs its tables .*@mikro-orm\/migrations is not installed.*updateSchema: true/,
		);
		expect(manager.isInitialized()).toBe(false);
		expect(log.queries).toEqual([]);

		const withSchema = new OrmManager();
		withSchema.migrationsAvailable = async () => false;
		withSchema.configure(
			{ driver: SqliteDriver, dbName: ':memory:', entities: [Note], allowGlobalContext: true },
			{ updateSchema: true },
		);
		registerAuthStore(withSchema);
		await withSchema.initialize([]);
		try {
			expect(await tableNames(withSchema.getOrm())).toEqual(AUTH_TABLE_NAMES);
			expect(withSchema.getOrm().config.get('migrations').migrationsList ?? []).toEqual([]);
		} finally {
			await withSchema.getOrm().close(true);
		}
	});

	it('resolves @mikro-orm/migrations when it is installed', async () => {
		expect(await migrationsPackageAvailable()).toBe(true);
	});
});

describe('auth store registration: the app runs its own migrations (migrate: false, updateSchema: false)', () => {
	it('checks the tables exist, names what is missing, and runs no DDL', async () => {
		const dbName = tempDb();
		const log = queryLog();
		const manager = new OrmManager();
		manager.configure(
			{ driver: SqliteDriver, dbName, entities: [Note], allowGlobalContext: true, ...log.options },
			{ migrate: false, updateSchema: false },
		);
		registerAuthStore(manager);
		await expect(manager.initialize([])).rejects.toThrow(
			/auth store's tables are missing in the database: kratos_sessions, kratos_access_tokens, .*runs no DDL: add authMigrations\('sqlite'\)/,
		);
		expect(log.queries.length).toBeGreaterThan(0);
		expect(ddl(log.queries)).toEqual([]);
		expect(await tableNames(manager.getOrm())).toEqual([]);
		await manager.getOrm().close(true);
	});

	it('names a missing column', async () => {
		const dbName = tempDb();
		const setup = await MikroORM.init({ driver: SqliteDriver, dbName, entities: [Note], allowGlobalContext: true });
		for (const table of AUTH_TABLES) {
			for (const sql of createTableSql('sqlite', table)) {
				await setup.em
					.getConnection()
					.execute(table.table === 'kratos_sessions' ? sql.replace(/,\s*`data` text not null/, '') : sql);
			}
		}
		await setup.close(true);

		const manager = new OrmManager();
		manager.configure(
			{ driver: SqliteDriver, dbName, entities: [Note], allowGlobalContext: true },
			{ migrate: false, updateSchema: false },
		);
		registerAuthStore(manager);
		await expect(manager.initialize([])).rejects.toThrow(/missing in the database: kratos_sessions\.data\./);
		await manager.getOrm().close(true);
	});

	it('starts once the app ran authMigrations() itself', async () => {
		const dbName = tempDb();
		const migrate = await MikroORM.init({
			driver: SqliteDriver,
			dbName,
			entities: [Note],
			extensions: [Migrator],
			allowGlobalContext: true,
			migrations: { snapshot: false, migrationsList: authMigrations().map(c => ({ name: c.name, class: c })) },
		});
		await migrate.migrator.up();
		await migrate.close(true);

		const log = queryLog();
		const manager = new OrmManager();
		manager.configure(
			{ driver: SqliteDriver, dbName, entities: [Note], allowGlobalContext: true, ...log.options },
			{ migrate: false, updateSchema: false },
		);
		const store = registerAuthStore(manager);
		await manager.initialize([]);
		try {
			expect(log.queries.some(q => /sqlite_master|pragma_table_info/.test(q))).toBe(true); // checked
			expect(ddl(log.queries)).toEqual([]);
			await store.identities.create({
				userSource: 'admins',
				provider: 'github',
				subject: '1',
				userId: '1',
				emailAtLink: null,
				createdAt: new Date(),
			});
			expect(await store.identities.listForUser('admins', '1')).toHaveLength(1);
		} finally {
			await manager.getOrm().close(true);
		}
	});
});

describe('auth store registration: panel.orm(existingOrm)', () => {
	it('fails clearly when the ORM was built without the auth entities', async () => {
		const orm = await MikroORM.init({
			driver: SqliteDriver,
			dbName: ':memory:',
			entities: [Note],
			allowGlobalContext: true,
		});
		const manager = new OrmManager();
		manager.configure(orm);
		registerAuthStore(manager);
		await expect(manager.initialize([])).rejects.toThrow(
			/panel\.orm\(existingOrm\): the ORM was built without the auth store's entities \(KratosSession is missing; .*Add \.\.\.authEntities\('sql'\)/,
		);
		await orm.close(true);
	});

	it('checks the tables of an ORM that lists authEntities() and does not create them', async () => {
		const log = queryLog();
		const orm = await MikroORM.init({
			driver: SqliteDriver,
			dbName: ':memory:',
			entities: [Note, ...authEntities('sql')],
			allowGlobalContext: true,
			...log.options,
		});
		const manager = new OrmManager();
		manager.configure(orm);
		registerAuthStore(manager);
		await expect(manager.initialize([])).rejects.toThrow(/tables are missing in the database: kratos_sessions/);
		expect(ddl(log.queries)).toEqual([]);

		await orm.schema.update({ safe: true } as any);
		const again = new OrmManager();
		again.configure(orm);
		const store = registerAuthStore(again);
		await again.initialize([]);
		await store.counters.increment('k', 1000);
		expect((await store.counters.get('k'))!.count).toBe(1);
		await orm.close(true);
	});

	it('returns the same auth entities on every call (one schema per table in the process)', () => {
		expect(authEntities('sql')).toEqual(authEntities('sql'));
		expect(authEntities('sql')[0]).toBe(authEntities('sql')[0]);
		expect(authEntities('mongo')[0]).not.toBe(authEntities('sql')[0]);
		expect(() => authEntities('pg' as any)).toThrow(/'sql' or 'mongo'/);
	});
});

const databases = [
	{ name: 'sqlite', options: { driver: SqliteDriver, dbName: ':memory:' } },
	...(process.env.TEST_MYSQL_URL
		? [
				{
					name: 'mysql',
					// a database of its own (made by MikroORM): these tests drop the auth tables, and
					// test/authStore.sqlite.test.ts runs the contract on TEST_MYSQL_URL at the same time
					options: {
						driver: MySqlDriver,
						clientUrl: process.env.TEST_MYSQL_URL,
						dbName: `${new URL(process.env.TEST_MYSQL_URL).pathname.slice(1)}_registration`,
					},
				},
			]
		: []),
];

describe.each(databases)('auth migrations on $name', ({ name, options }) => {
	async function initOrm(list = authMigrations()) {
		return MikroORM.init({
			...(options as any),
			entities: authEntities('sql'),
			extensions: [Migrator],
			allowGlobalContext: true,
			migrations: {
				tableName: 'kratos_auth_migrations_test',
				snapshot: false,
				migrationsList: list.map(c => ({ name: c.name, class: c })),
			},
		});
	}

	// MySQL commits every `create` at once: a run that failed half-way keeps the tables it made
	// and is not recorded, so the rerun must not fail on them
	it('reruns over tables a failed run (or updateSchema) already made', async () => {
		const orm = await initOrm();
		try {
			const dialect = name === 'mysql' ? 'mysql' : 'sqlite';
			for (const sql of createTableSql(dialect, AUTH_TABLES[0])) await orm.em.getConnection().execute(sql);
			await orm.migrator.up();
			expect(await orm.migrator.getPending()).toHaveLength(0);
			// recorded as not run: it runs again over every table
			await orm.em.getConnection().execute('delete from kratos_auth_migrations_test');
			await orm.migrator.up();
			expect((await orm.migrator.getExecuted()).map(m => m.name)).toEqual([AUTH_MIGRATION_NAME]);
			await orm.migrator.down({ to: 0 });
			await expect(orm.em.fork().find(authEntities('sql')[0] as any, {})).rejects.toThrow();
		} finally {
			await orm.schema.drop({ dropMigrationsTable: true }).catch(() => undefined);
			await orm.close(true);
		}
	});

	// Else updateSchema would alter the tables at every start, and a schema-diff migration:create
	// would propose changes to them
	it('makes the tables the entities describe: no schema diff after it', async () => {
		const orm = await initOrm();
		try {
			await orm.migrator.up();
			const generator: any = orm.schema;
			expect((await generator.getUpdateSchemaSQL({ wrap: false })).trim()).toBe('');
		} finally {
			await orm.migrator.down({ to: 0 }).catch(() => undefined);
			await orm.schema.drop({ dropMigrationsTable: true }).catch(() => undefined);
			await orm.close(true);
		}
	});

	it('refuses to run the migration of another dialect', async () => {
		const orm = await initOrm(authMigrations(name === 'mysql' ? 'postgresql' : 'mysql'));
		try {
			await expect(orm.migrator.up()).rejects.toThrow(
				/written for (postgresql|mysql) .*use authMigrations\('(sqlite|mysql)'\)/,
			);
		} finally {
			await orm.schema.drop({ dropMigrationsTable: true }).catch(() => undefined);
			await orm.close(true);
		}
	});

	it('names every dialect variant after the one migration', () => {
		for (const dialect of ['sqlite', 'postgresql', 'mysql', 'mariadb', undefined] as const) {
			const [migration] = authMigrations(dialect);
			expect(migration.name).toBe(AUTH_MIGRATION_NAME);
			expect(new migration({}, {}).name).toBe(AUTH_MIGRATION_NAME);
		}
		expect(authMigrations('mysql')[0]).toBe(authMigrations('mysql')[0]);
		expect(() => authMigrations('oracle' as any)).toThrow(/'sqlite', 'postgresql', 'mysql' or 'mariadb'/);
	});
});

describe('the PostgreSQL migration SQL', () => {
	it('creates the tables and indexes when missing', () => {
		const sql = AUTH_TABLES.flatMap(table => createTableSql('postgresql', table)).join('\n');
		expect(sql).toContain('create table if not exists "kratos_sessions" (');
		expect(sql).toContain('"id_hash" varchar(128) not null primary key');
		expect(sql).toContain('"expires_at" timestamptz(3) not null');
		expect(sql).toContain('"id" serial primary key');
		expect(sql).toContain(
			'create unique index if not exists "kratos_identities_subject_unique" on "kratos_identities" ("user_source", "provider", "subject");',
		);
		expect(sql).toContain(
			'create index if not exists "kratos_sessions_user_idx" on "kratos_sessions" ("user_source", "user_id");',
		);
		expect(sql).toContain('"key" varchar(255) not null primary key');
	});
});

describe('scheduleAuthStorePrune', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("prunes at start and every interval with an unref'd timer, and stop() waits for a running prune", async () => {
		vi.useFakeTimers();
		const calls: Date[] = [];
		let release!: () => void;
		const store = {
			prune: vi.fn(async (now: Date) => {
				calls.push(now);
				if (calls.length === 2) await new Promise<void>(resolve => (release = resolve));
				return { sessions: 1, tokens: 0, codes: 0 };
			}),
		};
		const pruned = vi.fn();
		const unref = vi.spyOn(globalThis, 'setInterval');
		const schedule = scheduleAuthStorePrune(store, { intervalMs: 1000, onPruned: pruned });
		const timer = unref.mock.results[0].value as NodeJS.Timeout;
		expect(timer.hasRef()).toBe(false);
		await vi.advanceTimersByTimeAsync(0);
		expect(store.prune).toHaveBeenCalledTimes(1);
		expect(pruned).toHaveBeenCalledWith({ sessions: 1, tokens: 0, codes: 0 });

		await vi.advanceTimersByTimeAsync(1000);
		expect(store.prune).toHaveBeenCalledTimes(2); // still running
		await vi.advanceTimersByTimeAsync(1000);
		expect(store.prune).toHaveBeenCalledTimes(2); // no overlap

		let stopped = false;
		const stopping = schedule.stop().then(() => (stopped = true));
		await vi.advanceTimersByTimeAsync(0);
		expect(stopped).toBe(false);
		release();
		await stopping;
		await vi.advanceTimersByTimeAsync(5000);
		expect(store.prune).toHaveBeenCalledTimes(2);
		unref.mockRestore();
	});

	it('defaults to 24 hours and reports failures without stopping', async () => {
		vi.useFakeTimers();
		const errors: unknown[] = [];
		const store = { prune: vi.fn(async () => Promise.reject(new Error('db down'))) };
		const schedule = scheduleAuthStorePrune(store, { onError: error => errors.push(error) });
		await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000 - 1);
		expect(store.prune).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(store.prune).toHaveBeenCalledTimes(2);
		expect(errors).toHaveLength(2);
		await schedule.stop();
		expect(() => scheduleAuthStorePrune(store, { intervalMs: 0 })).toThrow(/positive/);
	});
});
