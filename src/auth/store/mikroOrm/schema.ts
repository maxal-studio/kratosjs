/**
 * The auth store's tables, described once. The MikroORM entities (SQL and MongoDB), the SQL
 * migrations of every dialect and the MongoDB indexes are all built from this description, so
 * they cannot drift apart. Every table and column name is explicit: an app's naming strategy
 * does not change them (the migrations' SQL must match the entities).
 */
import { EntitySchema } from '@mikro-orm/core';
import type { DriverKind } from '../../../panel/OrmManager.js';

/** Column kinds, mapped to a MikroORM type and to each dialect's SQL type. */
export type AuthColumnKind = 'string' | 'text' | 'mediumtext' | 'int' | 'bigint' | 'datetime';

export interface AuthColumn {
	/** Entity property name (the store's field name). */
	property: string;
	/** Database column (SQL) or document field (MongoDB) name. */
	field: string;
	kind: AuthColumnKind;
	/** varchar length for `string` columns. */
	length?: number;
	/** MongoDB field name when it differs (`id` is MongoDB's own alias of `_id`). */
	mongoField?: string;
	nullable?: boolean;
	default?: number;
}

export interface AuthIndex {
	name: string;
	properties: string[];
	unique?: boolean;
	/** MongoDB: a TTL index (documents go once the date in the field passed). */
	ttl?: boolean;
}

export interface AuthTable {
	/** Entity class name. */
	entity: string;
	table: string;
	/**
	 * The SQL primary key: one natural column, or `auto` (an autoincrement `id`). On MongoDB
	 * every collection is keyed by an ObjectId `_id`; the natural key becomes a unique index.
	 */
	primary: string | 'auto';
	columns: AuthColumn[];
	indexes: AuthIndex[];
}

const datetime = (property: string, field: string, nullable = false): AuthColumn => ({
	property,
	field,
	kind: 'datetime',
	nullable,
});

/** The five auth tables (plan section 3, "Store interface"). */
export const AUTH_TABLES: readonly AuthTable[] = [
	{
		entity: 'KratosSession',
		table: 'kratos_sessions',
		primary: 'idHash',
		columns: [
			{ property: 'idHash', field: 'id_hash', kind: 'string', length: 128 },
			{ property: 'guard', field: 'guard', kind: 'string', length: 64 },
			{ property: 'userSource', field: 'user_source', kind: 'string', length: 64 },
			{ property: 'userId', field: 'user_id', kind: 'string', length: 255, nullable: true },
			{ property: 'stage', field: 'stage', kind: 'string', length: 16 },
			datetime('createdAt', 'created_at'),
			datetime('lastSeenAt', 'last_seen_at'),
			datetime('expiresAt', 'expires_at'),
			datetime('absoluteExpiresAt', 'absolute_expires_at'),
			{ property: 'confirmations', field: 'confirmations', kind: 'text' },
			{ property: 'ip', field: 'ip', kind: 'string', length: 64, nullable: true },
			{ property: 'userAgent', field: 'user_agent', kind: 'text', nullable: true },
			{ property: 'data', field: 'data', kind: 'text' },
			// Set on the old row by `rotate()`: a rotated session is never rotated again or touched
			datetime('rotatedAt', 'rotated_at', true),
		],
		indexes: [
			{ name: 'kratos_sessions_user_idx', properties: ['userSource', 'userId'] },
			{ name: 'kratos_sessions_expires_idx', properties: ['expiresAt'], ttl: true },
		],
	},
	{
		entity: 'KratosAccessToken',
		table: 'kratos_access_tokens',
		primary: 'tokenId',
		columns: [
			{ property: 'tokenId', field: 'id', mongoField: 'token_id', kind: 'string', length: 64 },
			{ property: 'guard', field: 'guard', kind: 'string', length: 64 },
			{ property: 'userSource', field: 'user_source', kind: 'string', length: 64 },
			{ property: 'userId', field: 'user_id', kind: 'string', length: 255 },
			{ property: 'name', field: 'name', kind: 'string', length: 255 },
			{ property: 'secretHash', field: 'secret_hash', kind: 'string', length: 128 },
			{ property: 'abilities', field: 'abilities', kind: 'text' },
			datetime('createdAt', 'created_at'),
			datetime('lastUsedAt', 'last_used_at', true),
			datetime('expiresAt', 'expires_at', true),
		],
		indexes: [
			{ name: 'kratos_access_tokens_user_idx', properties: ['userSource', 'userId'] },
			{ name: 'kratos_access_tokens_expires_idx', properties: ['expiresAt'], ttl: true },
		],
	},
	{
		entity: 'KratosIdentity',
		table: 'kratos_identities',
		primary: 'auto',
		columns: [
			{ property: 'userSource', field: 'user_source', kind: 'string', length: 64 },
			{ property: 'provider', field: 'provider', kind: 'string', length: 64 },
			{ property: 'subject', field: 'subject', kind: 'string', length: 255 },
			{ property: 'userId', field: 'user_id', kind: 'string', length: 255 },
			{ property: 'emailAtLink', field: 'email_at_link', kind: 'string', length: 255, nullable: true },
			datetime('createdAt', 'created_at'),
		],
		indexes: [
			{
				name: 'kratos_identities_subject_unique',
				properties: ['userSource', 'provider', 'subject'],
				unique: true,
			},
			{ name: 'kratos_identities_user_idx', properties: ['userSource', 'userId'] },
		],
	},
	{
		entity: 'KratosAuthCode',
		table: 'kratos_auth_codes',
		primary: 'auto',
		columns: [
			{ property: 'purpose', field: 'purpose', kind: 'string', length: 64 },
			{ property: 'keyHash', field: 'key_hash', kind: 'string', length: 128 },
			{ property: 'codeHash', field: 'code_hash', kind: 'string', length: 128 },
			datetime('expiresAt', 'expires_at'),
			{ property: 'maxAttempts', field: 'max_attempts', kind: 'int' },
			{ property: 'failures', field: 'failures', kind: 'int', default: 0 },
		],
		indexes: [
			{ name: 'kratos_auth_codes_key_unique', properties: ['purpose', 'keyHash'], unique: true },
			{ name: 'kratos_auth_codes_expires_idx', properties: ['expiresAt'], ttl: true },
		],
	},
	{
		entity: 'KratosAuthCounter',
		table: 'kratos_auth_counters',
		primary: 'key',
		columns: [
			{ property: 'key', field: 'key', kind: 'string', length: 255 },
			{ property: 'hits', field: 'hits', kind: 'int' },
			datetime('expiresAt', 'expires_at'),
		],
		indexes: [{ name: 'kratos_auth_counters_expires_idx', properties: ['expiresAt'], ttl: true }],
	},
];

/** The auth tables by entity name. */
export const AUTH_TABLE = Object.fromEntries(AUTH_TABLES.map(table => [table.entity, table])) as Record<
	'KratosSession' | 'KratosAccessToken' | 'KratosIdentity' | 'KratosAuthCode' | 'KratosAuthCounter',
	AuthTable
>;

/** The entity names of the auth store. */
export const AUTH_ENTITY_NAMES = AUTH_TABLES.map(table => table.entity);

/** Name of the unique index MongoDB keeps on a table's natural key. */
export function mongoPrimaryIndexName(table: AuthTable): string {
	return `${table.table}_pk_unique`;
}

/** The column's name in the database of a driver kind. */
export function fieldOf(column: AuthColumn, kind: DriverKind): string {
	return kind === 'mongo' ? (column.mongoField ?? column.field) : column.field;
}

function propertyOf(column: AuthColumn, kind: DriverKind, primary: boolean): Record<string, unknown> {
	const type = {
		string: 'string',
		text: 'text',
		mediumtext: 'text',
		int: 'integer',
		bigint: 'bigint',
		datetime: 'Date',
	}[column.kind];
	const prop: Record<string, unknown> = { type, fieldName: fieldOf(column, kind) };
	if (column.kind === 'string') prop.length = column.length;
	if (column.kind === 'datetime') prop.length = 3; // milliseconds (MySQL: datetime(3))
	if (column.nullable) prop.nullable = true;
	if (column.default !== undefined) prop.default = column.default;
	if (primary) prop.primary = true;
	return prop;
}

/** The MikroORM entity of a table description (also used by the jobs store). @internal */
export function buildEntity(table: AuthTable, kind: DriverKind): EntitySchema<any> {
	const properties: Record<string, unknown> = {};
	if (kind === 'mongo') {
		properties._id = { type: 'ObjectId', primary: true };
	} else if (table.primary === 'auto') {
		properties.id = { type: 'number', primary: true, autoincrement: true, fieldName: 'id' };
	}
	for (const column of table.columns) {
		properties[column.property] = propertyOf(column, kind, kind === 'sql' && table.primary === column.property);
	}
	const uniques: Array<Record<string, unknown>> = [];
	const indexes: Array<Record<string, unknown>> = [];
	if (kind === 'mongo' && table.primary !== 'auto') {
		uniques.push({ name: mongoPrimaryIndexName(table), properties: [table.primary] });
	}
	for (const index of table.indexes) {
		if (index.unique) uniques.push({ name: index.name, properties: index.properties });
		else if (kind === 'mongo' && index.ttl) {
			indexes.push({ name: index.name, properties: index.properties, options: { expireAfterSeconds: 0 } });
		} else indexes.push({ name: index.name, properties: index.properties });
	}
	const options: Record<string, unknown> = { name: table.entity, properties, uniques, indexes };
	if (kind === 'mongo') options.collection = table.table;
	else options.tableName = table.table;
	return new EntitySchema<any>(options as any);
}

// One EntitySchema per entity and driver kind for the whole process: every panel (and an app
// that lists them in its own ORM config) uses the same schemas, so two panels in one process
// never discover two schemas for one table (Gamnoid #48).
const cache: Partial<Record<DriverKind, EntitySchema<any>[]>> = {};

/**
 * The auth store's MikroORM entities for a driver kind (`'sql'` or `'mongo'`). KratosJs adds
 * them itself when it builds the ORM (`panel.orm({ ... })`); an app that passes its own
 * MikroORM instance (`panel.orm(orm)`) lists them in that ORM's `entities`:
 *
 * ```ts
 * const orm = await MikroORM.init({ ...config, entities: [...appEntities, ...authEntities('sql')] });
 * ```
 */
export function authEntities(kind: DriverKind): EntitySchema<any>[] {
	if (kind !== 'sql' && kind !== 'mongo') {
		throw new Error(`[kratosjs] authEntities(kind): kind is 'sql' or 'mongo', not ${String(kind)}.`);
	}
	cache[kind] ??= AUTH_TABLES.map(table => buildEntity(table, kind));
	return [...cache[kind]!];
}
