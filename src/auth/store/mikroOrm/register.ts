/**
 * How the auth store's tables reach the app's database (plan section 3, "How core's tables
 * reach the app's database"):
 *
 * - `panel.orm({ ... })` (KratosJs builds the ORM): the auth entities are added like a
 *   plugin's; the auth migrations are registered when `@mikro-orm/migrations` resolves and
 *   `migrate` is not false. Without the package, start needs `updateSchema: true` and says so.
 * - `panel.orm(existingOrm)`: KratosJs cannot add entities; start checks the ORM's metadata
 *   has them (`authEntities(kind)` in the app's config) and fails with what to add.
 * - `migrate: false, updateSchema: false` (the app runs its own migrations, e.g. under another
 *   database role): start checks the tables and columns exist and runs no DDL.
 * - MongoDB: the collections' unique and TTL indexes are ensured at every start, whatever
 *   `updateSchema` says.
 */
import type { MikroORM } from '@mikro-orm/core';
import type { OrmManager, OrmSchemaContribution, OrmSetupInfo } from '../../../panel/OrmManager.js';
import { sqlSchema } from '../../../orm/sqlSchema.js';
import { authMigrations } from './migrations.js';
import { MikroOrmAuthStore, type MikroOrmAuthStoreOptions } from './MikroOrmAuthStore.js';
import { AUTH_TABLES, authEntities, fieldOf, mongoPrimaryIndexName, type AuthTable } from './schema.js';

/** Name of the auth store's schema contribution on the OrmManager. */
export const AUTH_STORE_SCHEMA = 'kratos-auth-store';

const TABLE_LIST = AUTH_TABLES.map(table => table.table).join(', ');

/** Refuse a setup that would leave the auth tables uncreated. */
function beforeInitialize(info: OrmSetupInfo & { migrationsRegistered: boolean }): void {
	if (info.kind !== 'sql' || info.migrationsRegistered) return;
	if (info.options.migrate === false || info.options.updateSchema) return;
	throw new Error(
		`[kratosjs] The auth store needs its tables (${TABLE_LIST}) and @mikro-orm/migrations is not installed, ` +
			'so KratosJs cannot run its migrations. Install @mikro-orm/migrations, or start with ' +
			'panel.orm(config, { updateSchema: true }), or run authMigrations() in your own migrations and ' +
			'start with { migrate: false }.',
	);
}

/** The ORM must know every auth entity, mapped to its table. */
function checkMetadata(orm: MikroORM, info: OrmSetupInfo): void {
	const metadata = [...orm.getMetadata()];
	const problems: string[] = [];
	for (const table of AUTH_TABLES) {
		const meta = metadata.find(m => m.className === table.entity);
		if (!meta) problems.push(`${table.entity} is missing`);
		else if ((meta.tableName || meta.collection) !== table.table) {
			problems.push(`${table.entity} maps to ${meta.tableName || meta.collection}, not ${table.table}`);
		}
	}
	if (problems.length === 0) return;
	throw new Error(
		info.existingOrm
			? `[kratosjs] panel.orm(existingOrm): the ORM was built without the auth store's entities (${problems.join('; ')}). ` +
					`Add ...authEntities('${info.kind}') to the entities of your MikroORM config.`
			: `[kratosjs] The auth store's entities are not set up as expected (${problems.join('; ')}).`,
	);
}

/** SQL: every auth table and column must exist. Read-only (no DDL). */
async function checkSqlTables(orm: MikroORM, info: OrmSetupInfo): Promise<void> {
	const em: any = orm.em.fork();
	const schema = sqlSchema({
		execute: (sql, params) => em.getConnection().execute(sql, params ?? [], 'all'),
		getEntityManager: () => em,
	});
	const missing: string[] = [];
	for (const table of AUTH_TABLES) {
		if (!(await schema.hasTable(table.table))) {
			missing.push(table.table);
			continue;
		}
		const columns = [...(table.primary === 'auto' ? ['id'] : []), ...table.columns.map(c => fieldOf(c, 'sql'))];
		for (const column of columns) {
			if (!(await schema.hasColumn(table.table, column))) missing.push(`${table.table}.${column}`);
		}
	}
	if (missing.length === 0) return;
	const how =
		info.options.migrate === false && !info.options.updateSchema
			? `With { migrate: false, updateSchema: false } KratosJs runs no DDL: add authMigrations('${schema.dialect}') to your migrations and run them`
			: info.existingOrm
				? `Run authMigrations('${schema.dialect}') with your migrations, or update the schema of your ORM`
				: 'Install @mikro-orm/migrations or start with { updateSchema: true }';
	throw new Error(`[kratosjs] The auth store's tables are missing in the database: ${missing.join(', ')}. ${how}.`);
}

/** The MongoDB indexes of one collection, as `createIndex` takes them. */
export function mongoIndexes(
	table: AuthTable,
): Array<{ keys: Record<string, 1>; options: { name: string; unique?: true; expireAfterSeconds?: number } }> {
	const field = (property: string) => fieldOf(table.columns.find(c => c.property === property)!, 'mongo');
	const keys = (properties: string[]) => Object.fromEntries(properties.map(p => [field(p), 1 as const]));
	const indexes: ReturnType<typeof mongoIndexes> = [];
	if (table.primary !== 'auto') {
		indexes.push({ keys: keys([table.primary]), options: { name: mongoPrimaryIndexName(table), unique: true } });
	}
	for (const index of table.indexes) {
		const options: { name: string; unique?: true; expireAfterSeconds?: number } = { name: index.name };
		if (index.unique) options.unique = true;
		else if (index.ttl) options.expireAfterSeconds = 0;
		indexes.push({ keys: keys(index.properties), options });
	}
	return indexes;
}

/** MongoDB: create the unique and TTL indexes (idempotent). */
async function ensureMongoIndexes(orm: MikroORM): Promise<void> {
	const db = (orm.em.getDriver().getConnection() as any).getDb();
	for (const table of AUTH_TABLES) {
		const collection = db.collection(table.table);
		for (const { keys, options } of mongoIndexes(table)) {
			try {
				await collection.createIndex(keys, options);
			} catch (error) {
				const failure = new Error(
					`[kratosjs] Could not create the index ${options.name} on ${table.table}: ${(error as Error)?.message}`,
				);
				(failure as { cause?: unknown }).cause = error;
				throw failure;
			}
		}
	}
}

async function afterInitialize(orm: MikroORM, info: OrmSetupInfo): Promise<void> {
	checkMetadata(orm, info);
	if (info.kind === 'mongo') await ensureMongoIndexes(orm);
	else await checkSqlTables(orm, info);
}

/** The auth store's schema contribution (entities, migrations, start checks). */
export function authStoreSchema(): OrmSchemaContribution {
	return {
		name: AUTH_STORE_SCHEMA,
		entities: kind => authEntities(kind),
		migrations: () => authMigrations(),
		beforeInitialize,
		afterInitialize,
	};
}

/**
 * Register the auth store's tables with a panel's OrmManager (see the rules at the top of this
 * file) and return the store on the panel's ORM. `Panel.auth()` calls it; the store works once
 * `start()` built the ORM. Calling it again registers nothing new.
 */
export function registerAuthStore(ormManager: OrmManager, options?: MikroOrmAuthStoreOptions): MikroOrmAuthStore {
	ormManager.registerSchema(authStoreSchema());
	return new MikroOrmAuthStore(() => ormManager.getOrm(), options);
}
