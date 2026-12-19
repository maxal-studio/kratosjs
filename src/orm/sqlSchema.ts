/**
 * Helpers for SQL migrations that run on several databases and can be run again.
 *
 * MySQL and MariaDB commit every schema change (`create`, `alter`, `drop`) at once, outside
 * the migration's transaction. A migration that fails half-way keeps the changes it made,
 * is not recorded as run, and its rerun fails ("Duplicate column"). Check the schema before
 * each change and the rerun finishes the job:
 *
 * ```ts
 * async up() {
 *   const schema = sqlSchema(this);
 *   if (!(await schema.hasColumn('log', 'ip'))) {
 *     this.addSql(`alter table ${schema.q('log')} add column ${schema.q('ip')} varchar(64) null;`);
 *   }
 * }
 * ```
 *
 * PostgreSQL and SQLite undo a failed migration's schema changes, so the checks only cost a
 * query there; they still make a migration safe on a table an earlier `updateSchema` made.
 */

/** The SQL databases KratosJS migrations are written for. MariaDB uses the MySQL statements. */
export type SqlDialect = 'mysql' | 'postgresql' | 'sqlite';

/**
 * The SQL dialect of a MikroORM platform (`this.driver.getPlatform()` in a migration, or
 * `em.getPlatform()`). Throws for other databases, so a migration never runs SQL written for
 * another one.
 */
export function sqlDialect(platform: object): SqlDialect {
	const name = platform.constructor.name.toLowerCase();
	if (name.includes('postgre')) return 'postgresql';
	if (name.includes('sqlite') || name.includes('libsql')) return 'sqlite';
	if (name.includes('mysql') || name.includes('mariadb')) return 'mysql';
	throw new Error(
		`[kratosjs] These migrations support MySQL, MariaDB, PostgreSQL and SQLite, not ${platform.constructor.name}.`,
	);
}

/** What {@link sqlSchema} needs from a MikroORM `Migration` (pass `this`). */
export interface SqlMigrationContext {
	execute(sql: string, params?: unknown[]): Promise<unknown[]>;
	getEntityManager(): { getPlatform(): object };
}

/** The schema of the database a migration runs on. */
export interface SqlSchema {
	dialect: SqlDialect;
	/** Quote a table or column name for this database. Only plain names (letters, digits, `_`). */
	q(identifier: string): string;
	/** Whether the table exists (MySQL: in the current database; PostgreSQL: where the search_path finds it). */
	hasTable(table: string): Promise<boolean>;
	/** Whether the table exists and has the column. */
	hasColumn(table: string, column: string): Promise<boolean>;
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The schema helpers for a migration: `sqlSchema(this)` in `up()` or `down()`. The checks
 * run at once, in the migration's transaction; `this.addSql()` statements run after `up()`
 * returns.
 */
export function sqlSchema(migration: SqlMigrationContext): SqlSchema {
	const dialect = sqlDialect(migration.getEntityManager().getPlatform());
	const count = async (sql: string, params: unknown[]): Promise<boolean> => {
		const rows = (await migration.execute(sql, params)) as Array<{ n?: unknown }>;
		return Number(rows[0]?.n ?? 0) > 0;
	};
	const plain = (name: string): string => {
		if (!IDENTIFIER.test(name)) {
			throw new Error(`[kratosjs] sqlSchema: "${name}" is not a plain SQL identifier (letters, digits, _).`);
		}
		return name;
	};

	return {
		dialect,
		q(identifier) {
			plain(identifier);
			return dialect === 'postgresql' ? `"${identifier}"` : `\`${identifier}\``;
		},
		hasTable(table) {
			plain(table);
			if (dialect === 'sqlite') {
				return count(`select count(*) as n from sqlite_master where type = 'table' and name = ?`, [table]);
			}
			if (dialect === 'postgresql') {
				// The table an unqualified name means: the first on the search_path that has it
				return count(`select count(*) as n from pg_class where oid = to_regclass(?)`, [`"${table}"`]);
			}
			return count(
				`select count(*) as n from information_schema.tables where table_schema = database() and table_name = ?`,
				[table],
			);
		},
		hasColumn(table, column) {
			plain(table);
			plain(column);
			if (dialect === 'sqlite') {
				return count(`select count(*) as n from pragma_table_info(?) where name = ?`, [table, column]);
			}
			if (dialect === 'postgresql') {
				return count(
					`select count(*) as n from pg_attribute where attrelid = to_regclass(?) and attname = ? and attnum > 0 and not attisdropped`,
					[`"${table}"`, column],
				);
			}
			return count(
				`select count(*) as n from information_schema.columns where table_schema = database() and table_name = ? and column_name = ?`,
				[table, column],
			);
		},
	};
}
