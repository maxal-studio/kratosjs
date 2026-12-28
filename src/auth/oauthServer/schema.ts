/** The table of the OAuth server, its entity and its migration. Only with `oauthServer`. */
import type { EntitySchema } from '@mikro-orm/core';
import type { DriverKind } from '../../panel/OrmManager.js';
import { sqlDialect } from '../../orm/sqlSchema.js';
import { buildEntity, type AuthTable } from '../store/mikroOrm/schema.js';
import {
	createTableSql,
	KratosSqlMigration,
	quote,
	type AuthMigrationClass,
	type AuthMigrationDialect,
} from '../store/mikroOrm/migrations.js';

export const OAUTH_GRANTS_TABLE: AuthTable = {
	entity: 'KratosOAuthGrant',
	table: 'kratos_oauth_grants',
	primary: 'grantId',
	columns: [
		{ property: 'grantId', field: 'id', mongoField: 'grant_id', kind: 'string', length: 64 },
		{ property: 'clientId', field: 'client_id', kind: 'string', length: 100 },
		{ property: 'guard', field: 'guard', kind: 'string', length: 64 },
		{ property: 'userSource', field: 'user_source', kind: 'string', length: 64 },
		{ property: 'userId', field: 'user_id', kind: 'string', length: 255 },
		{ property: 'scopes', field: 'scopes', kind: 'text' },
		{ property: 'redirectUri', field: 'redirect_uri', kind: 'text' },
		{ property: 'codeChallenge', field: 'code_challenge', kind: 'string', length: 64 },
		{ property: 'codeHash', field: 'code_hash', kind: 'string', length: 128 },
		{ property: 'codeExpiresAt', field: 'code_expires_at', kind: 'datetime' },
		{ property: 'codeUsedAt', field: 'code_used_at', kind: 'datetime', nullable: true },
		{ property: 'version', field: 'version', kind: 'int' },
		{ property: 'generation', field: 'generation', kind: 'int' },
		{ property: 'refreshSeed', field: 'refresh_seed', kind: 'string', length: 64 },
		{ property: 'rotatedAt', field: 'rotated_at', kind: 'datetime', nullable: true },
		{ property: 'access', field: 'access', kind: 'text' },
		{ property: 'createdAt', field: 'created_at', kind: 'datetime' },
		{ property: 'lastUsedAt', field: 'last_used_at', kind: 'datetime', nullable: true },
		{ property: 'expiresAt', field: 'expires_at', kind: 'datetime' },
		{ property: 'endsAt', field: 'ends_at', kind: 'datetime' },
	],
	indexes: [
		{ name: 'kratos_oauth_grants_user_idx', properties: ['userSource', 'userId'] },
		{ name: 'kratos_oauth_grants_expires_idx', properties: ['expiresAt'], ttl: true },
	],
};

const entities: Partial<Record<DriverKind, EntitySchema<any>>> = {};

/**
 * The OAuth server's entities, for an app that builds its own MikroORM (`panel.orm(orm)`): add
 * them to its `entities` next to `authEntities(kind)`.
 */
export function oauthServerEntities(kind: DriverKind): EntitySchema<any>[] {
	if (kind !== 'sql' && kind !== 'mongo') {
		throw new Error(`[kratosjs] oauthServerEntities(kind): kind is 'sql' or 'mongo', not ${String(kind)}.`);
	}
	return [(entities[kind] ??= buildEntity(OAUTH_GRANTS_TABLE, kind))];
}

/** Stable name of the migration that creates the OAuth server's table (5.4). */
export const OAUTH_SERVER_MIGRATION_NAME = 'Migration20261228000000KratosOAuthServer';

const DIALECTS = ['sqlite', 'postgresql', 'mysql', 'mariadb'];
const migrations = new Map<string, AuthMigrationClass>();

function createMigration(dialect: AuthMigrationDialect | undefined): AuthMigrationClass {
	const wanted = dialect === 'mariadb' ? 'mysql' : dialect;
	const dialectOf = (platform: object) => {
		const actual = sqlDialect(platform);
		if (wanted === undefined || wanted === actual) return actual;
		throw new Error(
			`[kratosjs] ${OAUTH_SERVER_MIGRATION_NAME} was written for ${dialect} and runs on ` +
				`${platform.constructor.name}: use oauthServerMigrations('${actual}').`,
		);
	};
	return {
		[OAUTH_SERVER_MIGRATION_NAME]: class extends KratosSqlMigration {
			readonly name = OAUTH_SERVER_MIGRATION_NAME;

			async up(): Promise<void> {
				const actual = dialectOf(this.driver.getPlatform());
				for (const statement of createTableSql(actual, OAUTH_GRANTS_TABLE)) this.addSql(statement);
			}

			async down(): Promise<void> {
				const actual = dialectOf(this.driver.getPlatform());
				this.addSql(`drop table if exists ${quote(actual, OAUTH_GRANTS_TABLE.table)};`);
			}
		},
	}[OAUTH_SERVER_MIGRATION_NAME];
}

/**
 * The OAuth server's SQL migrations, for an app that runs its own (`migrate: false`): add them
 * after `authMigrations()`. KratosJs registers them itself when it builds the ORM.
 */
export function oauthServerMigrations(dialect?: AuthMigrationDialect): AuthMigrationClass[] {
	if (dialect !== undefined && !DIALECTS.includes(dialect)) {
		throw new Error(
			`[kratosjs] oauthServerMigrations(dialect): dialect is 'sqlite', 'postgresql', 'mysql' or 'mariadb', not ${String(dialect)}.`,
		);
	}
	const key = dialect ?? 'auto';
	let migration = migrations.get(key);
	if (!migration) migrations.set(key, (migration = createMigration(dialect)));
	return [migration];
}
