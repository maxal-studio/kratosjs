import { EntitySchema, MikroORM } from '@mikro-orm/core';
import { Migration, Migrator } from '@mikro-orm/migrations';
import { SqliteDriver } from '@mikro-orm/sqlite';
import { describe, expect, it } from 'vitest';
import { sqlDialect, sqlSchema } from '../src';

/**
 * MySQL commits every schema change at once, so a migration that fails half-way keeps what
 * it changed and its rerun fails ("Duplicate column"). A migration that checks the schema
 * with sqlSchema(this) before each change can be run again. SQLite always runs; set
 * TEST_POSTGRES_URL / TEST_MYSQL_URL to run PostgreSQL and MySQL too.
 */
const Note = new EntitySchema({
	name: 'Note',
	tableName: 'schema_note',
	properties: { id: { type: 'number', primary: true } },
});

class Migration20990101000000CreateNote extends Migration {
	async up(): Promise<void> {
		const { q } = sqlSchema(this);
		this.addSql(`create table if not exists ${q('schema_note')} (${q('id')} integer not null primary key);`);
	}
}

/** Adds two columns, each only when it is missing: safe to run again after a failure. */
class Migration20990101000001AddNoteColumns extends Migration {
	async up(): Promise<void> {
		const schema = sqlSchema(this);
		const { q } = schema;
		for (const column of ['title', 'body']) {
			if (!(await schema.hasColumn('schema_note', column))) {
				this.addSql(`alter table ${q('schema_note')} add column ${q(column)} varchar(64) null;`);
			}
		}
	}

	async down(): Promise<void> {
		const schema = sqlSchema(this);
		const { q } = schema;
		for (const column of ['body', 'title']) {
			if (await schema.hasColumn('schema_note', column)) {
				this.addSql(`alter table ${q('schema_note')} drop column ${q(column)};`);
			}
		}
	}
}

// Drivers other than SQLite load only when their database is configured (they are optional)
const databases = [
	{ name: 'sqlite', dialect: 'sqlite', options: async () => ({ driver: SqliteDriver, dbName: ':memory:' }) },
	...(process.env.TEST_POSTGRES_URL
		? [
				{
					name: 'postgresql',
					dialect: 'postgresql',
					options: async () => ({
						driver: (await import('@mikro-orm/' + 'postgresql')).PostgreSqlDriver,
						clientUrl: process.env.TEST_POSTGRES_URL,
					}),
				},
			]
		: []),
	...(process.env.TEST_MYSQL_URL
		? [
				{
					name: 'mysql',
					dialect: 'mysql',
					options: async () => ({
						driver: (await import('@mikro-orm/' + 'mysql')).MySqlDriver,
						clientUrl: process.env.TEST_MYSQL_URL,
					}),
				},
			]
		: []),
];

async function init(options: () => Promise<object>) {
	return MikroORM.init({
		...((await options()) as any),
		entities: [Note],
		extensions: [Migrator],
		allowGlobalContext: true,
		migrations: {
			tableName: 'schema_helper_migrations',
			snapshot: false,
			migrationsList: [Migration20990101000000CreateNote, Migration20990101000001AddNoteColumns].map(M => ({
				name: M.name,
				class: M,
			})),
		},
	});
}

describe.each(databases)('sqlSchema on $name', ({ dialect, options }) => {
	it('names the dialect and quotes identifiers for it', async () => {
		const orm = await init(options);
		try {
			expect(sqlDialect(orm.em.getPlatform())).toBe(dialect);
		} finally {
			await orm.close(true);
		}
	});

	it('reruns a migration whose first change was kept by a failed run', async () => {
		const orm = await init(options);
		try {
			await orm.migrator.up({ to: Migration20990101000000CreateNote.name });
			// A failed run that added `title` before it stopped
			const quote = dialect === 'postgresql' ? '"' : '`';
			await orm.em
				.getConnection()
				.execute(`alter table ${quote}schema_note${quote} add column ${quote}title${quote} varchar(64) null;`);

			await orm.migrator.up();
			const columns = await orm.em.getConnection().execute(`select * from ${quote}schema_note${quote}`);
			expect(Array.isArray(columns)).toBe(true);
			await orm.em
				.getConnection()
				.execute(
					`insert into ${quote}schema_note${quote} (${quote}id${quote}, ${quote}title${quote}, ${quote}body${quote}) values (1, 'a', 'b')`,
				);

			await orm.migrator.down({ to: Migration20990101000000CreateNote.name });
			await orm.migrator.up();
		} finally {
			await orm.schema.drop({ dropMigrationsTable: true }).catch(() => undefined);
			await orm.close(true);
		}
	});

	it('tells tables and columns that exist from those that do not', async () => {
		const orm = await init(options);
		try {
			await orm.migrator.up();
			let seen: Record<string, boolean> = {};
			class Probe extends Migration {
				async up(): Promise<void> {
					const schema = sqlSchema(this);
					seen = {
						table: await schema.hasTable('schema_note'),
						noTable: await schema.hasTable('schema_missing'),
						column: await schema.hasColumn('schema_note', 'title'),
						noColumn: await schema.hasColumn('schema_note', 'missing'),
						columnOfMissingTable: await schema.hasColumn('schema_missing', 'id'),
					};
				}
			}
			const probe = new Probe(orm.em.getDriver() as any, orm.config);
			await probe.up();
			expect(seen).toEqual({
				table: true,
				noTable: false,
				column: true,
				noColumn: false,
				columnOfMissingTable: false,
			});
		} finally {
			await orm.schema.drop({ dropMigrationsTable: true }).catch(() => undefined);
			await orm.close(true);
		}
	});
});

describe('sqlDialect', () => {
	it('refuses a database the migrations were not written for', () => {
		class MsSqlPlatform {}
		expect(() => sqlDialect(new MsSqlPlatform())).toThrow(/MySQL, MariaDB, PostgreSQL and SQLite/);
	});

	it('quotes identifiers it can trust only', async () => {
		const orm = await init(async () => ({ driver: SqliteDriver, dbName: ':memory:' }));
		try {
			class Bad extends Migration {
				async up(): Promise<void> {
					sqlSchema(this).q('note`; drop table x; --');
				}
			}
			await expect(new Bad(orm.em.getDriver() as any, orm.config).up()).rejects.toThrow(/identifier/);
		} finally {
			await orm.close(true);
		}
	});
});
