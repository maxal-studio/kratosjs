/**
 * SQL migrations of the jobs tables for SQLite, PostgreSQL, MySQL and MariaDB. Like the auth
 * store's, they create tables and indexes only when missing, and don't load
 * `@mikro-orm/migrations`.
 */
import {
	createTableSql,
	KratosSqlMigration,
	quote,
	type AuthMigrationClass,
} from '../../../auth/store/mikroOrm/migrations.js';
import type { AuthTable } from '../../../auth/store/mikroOrm/schema.js';
import { sqlDialect } from '../../../orm/sqlSchema.js';
import { JOB_OUTBOX_TABLE, JOB_SCHEDULES_TABLE, JOB_WORKERS_TABLE, JOBS_TABLE } from './schema.js';

export const JOBS_MIGRATION_NAME = 'Migration20261223000000KratosJobs';
export const JOB_OUTBOX_MIGRATION_NAME = 'Migration20261223000001KratosJobOutbox';

function tableMigration(name: string, tables: AuthTable[]): AuthMigrationClass {
	const named = {
		[name]: class extends KratosSqlMigration {
			readonly name = name;

			async up(): Promise<void> {
				const dialect = sqlDialect(this.driver.getPlatform());
				for (const table of tables)
					for (const statement of createTableSql(dialect, table)) this.addSql(statement);
			}

			async down(): Promise<void> {
				const dialect = sqlDialect(this.driver.getPlatform());
				for (const table of [...tables].reverse())
					this.addSql(`drop table if exists ${quote(dialect, table.table)};`);
			}
		},
	};
	return named[name];
}

let jobs: AuthMigrationClass | undefined;
let outbox: AuthMigrationClass | undefined;

/**
 * The jobs store's migrations. `driver: 'database'` needs the jobs and schedules tables;
 * `driver: 'redis'` on a SQL app needs only the outbox. Apps that run their own migrations add
 * these to their list:
 *
 * ```ts
 * migrationsList: [...jobsMigrations('database').map(c => ({ name: c.name, class: c })), ...yours]
 * ```
 */
export function jobsMigrations(driver: 'database' | 'redis'): AuthMigrationClass[] {
	if (driver === 'database') {
		jobs ??= tableMigration(JOBS_MIGRATION_NAME, [JOBS_TABLE, JOB_SCHEDULES_TABLE, JOB_WORKERS_TABLE]);
		return [jobs];
	}
	outbox ??= tableMigration(JOB_OUTBOX_MIGRATION_NAME, [JOB_OUTBOX_TABLE]);
	return [outbox];
}

/** The tables a driver needs on a SQL app. */
export function jobsTables(driver: 'database' | 'redis'): AuthTable[] {
	return driver === 'database' ? [JOBS_TABLE, JOB_SCHEDULES_TABLE, JOB_WORKERS_TABLE] : [JOB_OUTBOX_TABLE];
}
