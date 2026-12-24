/**
 * How the jobs tables reach the app's database: the same rules as the auth store's (see
 * `auth/store/mikroOrm/register.ts`). `driver: 'database'` needs the jobs, schedules and workers
 * tables; `driver: 'redis'` on a SQL app needs only the outbox table (jobs dispatched inside a
 * transaction wait there until the commit).
 */
import type { MikroORM } from '@mikro-orm/core';
import type { OrmSchemaContribution, OrmSetupInfo } from '../panel/OrmManager.js';
import { sqlSchema } from '../orm/sqlSchema.js';
import { fieldOf } from '../auth/store/mikroOrm/schema.js';
import { jobsMigrations, jobsTables } from './store/sql/migrations.js';
import { jobsEntity } from './store/sql/schema.js';

export const JOBS_SCHEMA = 'kratos-jobs';

export function jobsSchema(driver: 'database' | 'redis'): OrmSchemaContribution {
	const tables = jobsTables(driver);
	const list = tables.map(t => t.table).join(', ');
	return {
		name: JOBS_SCHEMA,
		entities: kind => (kind === 'sql' ? tables.map(jobsEntity) : []),
		migrations: () => jobsMigrations(driver),
		beforeInitialize(info) {
			if (info.kind === 'mongo') {
				if (driver === 'database') {
					throw new Error(
						"[kratosjs] jobs({ driver: 'database' }) needs a SQL database (PostgreSQL, MySQL, MariaDB or SQLite). " +
							"On MongoDB use jobs({ driver: { driver: 'redis', url } }).",
					);
				}
				return;
			}
			if (info.migrationsRegistered || info.options.migrate === false || info.options.updateSchema) return;
			throw new Error(
				`[kratosjs] Jobs need their tables (${list}) and @mikro-orm/migrations is not installed, so KratosJs ` +
					'cannot run its migrations. Install @mikro-orm/migrations, or start with panel.orm(config, { updateSchema: true }), ' +
					`or run jobsMigrations('${driver}') in your own migrations and start with { migrate: false }.`,
			);
		},
		async afterInitialize(orm: MikroORM, info: OrmSetupInfo) {
			if (info.kind === 'mongo') {
				if (driver === 'database')
					throw new Error("[kratosjs] jobs({ driver: 'database' }) needs a SQL database.");
				return;
			}
			const em: any = orm.em.fork();
			const schema = sqlSchema({
				execute: (sql, params) => em.getConnection().execute(sql, params ?? [], 'all'),
				getEntityManager: () => em,
			});
			const missing: string[] = [];
			for (const table of tables) {
				if (!(await schema.hasTable(table.table))) {
					missing.push(table.table);
					continue;
				}
				for (const column of table.columns.map(c => fieldOf(c, 'sql'))) {
					if (!(await schema.hasColumn(table.table, column))) missing.push(`${table.table}.${column}`);
				}
			}
			if (missing.length === 0) return;
			const how =
				info.options.migrate === false && !info.options.updateSchema
					? `With { migrate: false, updateSchema: false } KratosJs runs no DDL: add jobsMigrations('${driver}') to your migrations and run them`
					: info.existingOrm
						? `Run jobsMigrations('${driver}') with your migrations, or add ...jobsEntities('${driver}') to your ORM and update its schema`
						: 'Install @mikro-orm/migrations or start with { updateSchema: true }';
			throw new Error(`[kratosjs] The jobs tables are missing in the database: ${missing.join(', ')}. ${how}.`);
		},
	};
}

/** The entities of the jobs tables, for `panel.orm(existingOrm)` apps that build their own ORM. */
export function jobsEntities(driver: 'database' | 'redis') {
	return jobsTables(driver).map(jobsEntity);
}
