/**
 * SQL migrations of the auth store, for SQLite, PostgreSQL, MySQL and MariaDB. Each can run
 * again: tables and indexes are created only when missing (`if not exists`), as the 4.0 plugin
 * migrations do, so a table an earlier `updateSchema` made, or a MySQL run that failed half-way
 * (MySQL commits each `create` at once), does not fail the rerun.
 *
 * The classes do not extend `Migration` from `@mikro-orm/migrations` (an optional peer that the
 * core barrel must not load): they implement what MikroORM's migration runner calls, the same
 * members as that class. Use them in your own migration list like any other migration:
 *
 * ```ts
 * migrations: { migrationsList: [...authMigrations('postgresql').map(c => ({ name: c.name, class: c })), ...yours] }
 * ```
 */
import { sqlDialect, type SqlDialect } from '../../../orm/sqlSchema.js';
import { AUTH_TABLES, type AuthColumn, type AuthTable } from './schema.js';

/** The dialects the auth migrations are written for. MariaDB runs the MySQL statements. */
export type AuthMigrationDialect = 'sqlite' | 'postgresql' | 'mysql' | 'mariadb';

/** A migration class MikroORM's `migrationsList` accepts. */
export type AuthMigrationClass = new (driver: any, config: any) => any;

/**
 * What MikroORM's migration runner calls on a migration (the members of `Migration` in
 * `@mikro-orm/migrations` 7): queries collected by `up()`/`down()` with `addSql`, then run in
 * the transaction it set.
 */
/** @internal Shared with the jobs store's migration. */
export abstract class KratosSqlMigration {
	private readonly queries: string[] = [];
	ctx: unknown;
	private em: any;

	constructor(
		protected readonly driver: any,
		protected readonly config: any,
	) {}

	abstract up(): Promise<void>;
	abstract down(): Promise<void>;

	isTransactional(): boolean {
		return true;
	}

	addSql(sql: string): void {
		this.queries.push(sql);
	}

	reset(): void {
		this.queries.length = 0;
		this.ctx = undefined;
	}

	setTransactionContext(ctx: unknown): void {
		this.ctx = ctx;
	}

	execute(sql: string, params?: unknown[]): Promise<any[]> {
		return this.driver.execute(sql, params, 'all', this.ctx);
	}

	getEntityManager(): any {
		if (!this.em) {
			this.em = this.driver.createEntityManager();
			this.em.setTransactionContext(this.ctx);
		}
		return this.em;
	}

	getQueries(): string[] {
		return this.queries;
	}
}

/** @internal */
export function quote(dialect: SqlDialect, name: string): string {
	return dialect === 'postgresql' ? `"${name}"` : `\`${name}\``;
}

function columnType(dialect: SqlDialect, column: AuthColumn): string {
	switch (column.kind) {
		case 'string':
			return dialect === 'sqlite' ? 'text' : `varchar(${column.length})`;
		case 'text':
			return 'text';
		case 'mediumtext':
			return dialect === 'mysql' ? 'mediumtext' : 'text';
		case 'int':
			return dialect === 'sqlite' ? 'integer' : 'int';
		case 'bigint':
			return dialect === 'sqlite' ? 'integer' : 'bigint';
		case 'datetime':
			return dialect === 'sqlite' ? 'datetime' : dialect === 'postgresql' ? 'timestamptz(3)' : 'datetime(3)';
	}
}

function columnSql(dialect: SqlDialect, table: AuthTable, column: AuthColumn): string {
	const parts = [quote(dialect, column.field), columnType(dialect, column)];
	parts.push(column.nullable ? 'null' : 'not null');
	if (column.default !== undefined) parts.push(`default ${column.default}`);
	if (table.primary === column.property) parts.push('primary key');
	return parts.join(' ');
}

function fieldsOf(table: AuthTable, properties: string[]): string[] {
	return properties.map(property => table.columns.find(column => column.property === property)!.field);
}

/** The statements that create one table and its indexes, when missing. */
export function createTableSql(dialect: SqlDialect, table: AuthTable): string[] {
	const q = (name: string) => quote(dialect, name);
	const lines: string[] = [];
	if (table.primary === 'auto') {
		lines.push(
			dialect === 'sqlite'
				? `${q('id')} integer not null primary key autoincrement`
				: dialect === 'postgresql'
					? `${q('id')} serial primary key`
					: `${q('id')} int unsigned not null auto_increment primary key`,
		);
	}
	for (const column of table.columns) lines.push(columnSql(dialect, table, column));
	if (dialect === 'mysql') {
		// MySQL has no `create index if not exists`: the indexes come with the table
		for (const index of table.indexes) {
			const columns = fieldsOf(table, index.properties).map(q).join(', ');
			lines.push(`${index.unique ? 'unique key' : 'key'} ${q(index.name)} (${columns})`);
		}
	}
	// MySQL: binary collation, so hashes, token ids, OAuth subjects and counter keys compare
	// exactly (the default `utf8mb4_0900_ai_ci` ignores case and accents)
	const tail = dialect === 'mysql' ? ' default character set utf8mb4 collate utf8mb4_bin engine = InnoDB' : '';
	const statements = [`create table if not exists ${q(table.table)} (\n\t${lines.join(',\n\t')}\n)${tail};`];
	if (dialect !== 'mysql') {
		for (const index of table.indexes) {
			const columns = fieldsOf(table, index.properties).map(q).join(', ');
			statements.push(
				`create ${index.unique ? 'unique ' : ''}index if not exists ${q(index.name)} on ${q(table.table)} (${columns});`,
			);
		}
	}
	return statements;
}

/** Stable name of the migration that creates the auth tables (5.0). */
export const AUTH_MIGRATION_NAME = 'Migration20261221000000KratosAuthStore';

function resolveDialect(dialect: AuthMigrationDialect | undefined, platform: object): SqlDialect {
	const actual = sqlDialect(platform);
	if (dialect === undefined) return actual;
	const wanted: SqlDialect = dialect === 'mariadb' ? 'mysql' : dialect;
	if (wanted !== actual) {
		throw new Error(
			`[kratosjs] ${AUTH_MIGRATION_NAME} was written for ${dialect} and runs on ${platform.constructor.name}: ` +
				`use authMigrations('${actual}').`,
		);
	}
	return wanted;
}

function createMigration(dialect: AuthMigrationDialect | undefined): AuthMigrationClass {
	// The class is named after the migration (MikroORM records that name), whatever the dialect:
	// the variants are one migration, and an app's list and the panel's merge by it
	const named = {
		[AUTH_MIGRATION_NAME]: class extends KratosSqlMigration {
			readonly name = AUTH_MIGRATION_NAME;

			async up(): Promise<void> {
				const actual = resolveDialect(dialect, this.driver.getPlatform());
				for (const table of AUTH_TABLES) {
					for (const statement of createTableSql(actual, table)) this.addSql(statement);
				}
			}

			async down(): Promise<void> {
				const actual = resolveDialect(dialect, this.driver.getPlatform());
				for (const table of [...AUTH_TABLES].reverse()) {
					this.addSql(`drop table if exists ${quote(actual, table.table)};`);
				}
			}
		},
	};
	return named[AUTH_MIGRATION_NAME];
}

const migrationCache = new Map<string, AuthMigrationClass[]>();

/**
 * The auth store's SQL migrations, in order. KratosJs registers them itself when it builds the
 * ORM and `@mikro-orm/migrations` is installed; apps that run their own migrations (for
 * example `migrate: false` under a separate database owner) add them to their list.
 *
 * @param dialect - `'sqlite' | 'postgresql' | 'mysql' | 'mariadb'`. Left out, the migration
 *   picks the dialect of the database it runs on. Given, it refuses to run on another one.
 */
export function authMigrations(dialect?: AuthMigrationDialect): AuthMigrationClass[] {
	if (dialect !== undefined && !['sqlite', 'postgresql', 'mysql', 'mariadb'].includes(dialect)) {
		throw new Error(
			`[kratosjs] authMigrations(dialect): dialect is 'sqlite', 'postgresql', 'mysql' or 'mariadb', not ${String(dialect)}.`,
		);
	}
	const key = dialect ?? 'auto';
	if (!migrationCache.has(key)) migrationCache.set(key, [createMigration(dialect)]);
	return [...migrationCache.get(key)!];
}
