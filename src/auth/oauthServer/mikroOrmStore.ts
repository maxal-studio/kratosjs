/**
 * The OAuth server's store on the app's database, through MikroORM (SQL and MongoDB). Like the
 * auth store, every call works on its own fork of the EntityManager, a change is one conditional
 * statement, and keys are compared again in JavaScript (a MySQL table made by `updateSchema`
 * compares strings without case).
 */
import type { EntityManager, MikroORM } from '@mikro-orm/core';
import { sqlSchema } from '../../orm/sqlSchema.js';
import type { OrmManager, OrmSchemaContribution, OrmSetupInfo } from '../../panel/OrmManager.js';
import { fieldOf } from '../store/mikroOrm/schema.js';
import { mongoIndexes } from '../store/mikroOrm/register.js';
import type { OAuthGrantPatch, OAuthServerStore, StoredOAuthGrant } from './store.js';
import { OAUTH_GRANTS_TABLE, oauthServerEntities, oauthServerMigrations } from './schema.js';

const TOUCH_INTERVAL_MS = 60_000;
/** A read replica can lag: a grant that just ended must not look alive. */
const FROM_PRIMARY = { connectionType: 'write' } as const;
const PRUNE_BATCH = 5000;

const date = (value: unknown): Date => (value instanceof Date ? value : new Date(value as any));
const optionalDate = (value: unknown): Date | null => (value === null || value === undefined ? null : date(value));

function toGrant(row: any): StoredOAuthGrant {
	return {
		id: row.grantId,
		clientId: row.clientId,
		guard: row.guard,
		userSource: row.userSource,
		userId: row.userId,
		scopes: JSON.parse(row.scopes),
		redirectUri: row.redirectUri,
		codeChallenge: row.codeChallenge,
		codeHash: row.codeHash,
		codeExpiresAt: date(row.codeExpiresAt),
		codeUsedAt: optionalDate(row.codeUsedAt),
		version: row.version,
		generation: row.generation,
		refreshSeed: row.refreshSeed,
		rotatedAt: optionalDate(row.rotatedAt),
		access: JSON.parse(row.access),
		createdAt: date(row.createdAt),
		lastUsedAt: optionalDate(row.lastUsedAt),
		expiresAt: date(row.expiresAt),
		endsAt: date(row.endsAt),
	};
}

export class MikroOrmOAuthServerStore implements OAuthServerStore {
	private readonly getOrm: () => MikroORM;
	private resolved?: { orm: MikroORM; entity: any; mongo: boolean };

	/** @param orm - The MikroORM instance, or a function that returns it. */
	constructor(orm: MikroORM | (() => MikroORM)) {
		this.getOrm = typeof orm === 'function' ? (orm as () => MikroORM) : () => orm;
	}

	private context() {
		const orm = this.getOrm();
		if (this.resolved?.orm !== orm) {
			const meta = [...orm.getMetadata()].find(m => m.className === OAUTH_GRANTS_TABLE.entity);
			if (!meta) {
				throw new Error(
					`[kratosjs] The ORM has no ${OAUTH_GRANTS_TABLE.entity} entity: add oauthServerEntities() to its entities.`,
				);
			}
			const mongo = orm.config.getDriver().constructor.name.includes('Mongo');
			this.resolved = { orm, entity: meta.class, mongo };
		}
		return this.resolved;
	}

	private em(): EntityManager {
		return this.context().orm.em.fork({ clear: true, useContext: false });
	}

	async create(grant: StoredOAuthGrant): Promise<void> {
		const { id, scopes, access, ...rest } = grant;
		await this.em().insert(this.context().entity, {
			...rest,
			grantId: id,
			scopes: JSON.stringify(scopes),
			access: JSON.stringify(access),
		});
	}

	async find(id: string): Promise<StoredOAuthGrant | null> {
		const row: any = await this.em().findOne(this.context().entity, { grantId: id }, FROM_PRIMARY);
		return row && row.grantId === id ? toGrant(row) : null;
	}

	async advance(id: string, version: number, patch: OAuthGrantPatch): Promise<boolean> {
		const { access, ...rest } = patch;
		const changed = await this.em().nativeUpdate(
			this.context().entity,
			{ grantId: id, version },
			{ ...rest, ...(access ? { access: JSON.stringify(access) } : {}), version: version + 1 },
		);
		return changed === 1;
	}

	async touch(id: string, now: Date): Promise<void> {
		await this.em().nativeUpdate(
			this.context().entity,
			{
				grantId: id,
				$or: [{ lastUsedAt: null }, { lastUsedAt: { $lt: new Date(now.getTime() - TOUCH_INTERVAL_MS) } }],
			},
			{ lastUsedAt: now },
		);
	}

	async delete(id: string, version?: number): Promise<boolean> {
		const where = version === undefined ? { grantId: id } : { grantId: id, version };
		return (await this.em().nativeDelete(this.context().entity, where)) === 1;
	}

	async listForUser(userSource: string, userId: string): Promise<StoredOAuthGrant[]> {
		const rows: any[] = await this.em().find(
			this.context().entity,
			{ userSource, userId },
			{ orderBy: { createdAt: 'asc' } as any, ...FROM_PRIMARY },
		);
		return rows.filter(row => row.userSource === userSource && row.userId === userId).map(toGrant);
	}

	async deleteForUser(userSource: string, userId: string): Promise<number> {
		return this.em().nativeDelete(this.context().entity, { userSource, userId });
	}

	async prune(now: Date): Promise<number> {
		const { entity, mongo } = this.context();
		const pk = mongo ? '_id' : 'grantId';
		const expired = { expiresAt: { $lte: now } };
		let total = 0;
		for (;;) {
			const em = this.em();
			const rows: any[] = await em.find(entity, expired, {
				fields: [pk] as any,
				limit: PRUNE_BATCH,
				...FROM_PRIMARY,
			});
			if (rows.length === 0) return total;
			// Still expired when deleted: a code exchanged in between extended the grant
			total += await em.nativeDelete(entity, { $and: [{ [pk]: { $in: rows.map(row => row[pk]) } }, expired] });
			if (rows.length < PRUNE_BATCH) return total;
		}
	}
}

/** Name of the OAuth server's schema contribution on the OrmManager. */
export const OAUTH_SERVER_SCHEMA = 'kratos-oauth-server';

async function checkSqlTable(orm: MikroORM, info: OrmSetupInfo): Promise<void> {
	const em: any = orm.em.fork();
	const schema = sqlSchema({
		execute: (sql, params) => em.getConnection().execute(sql, params ?? [], 'all'),
		getEntityManager: () => em,
	});
	const { table, columns } = OAUTH_GRANTS_TABLE;
	const missing: string[] = [];
	if (!(await schema.hasTable(table))) missing.push(table);
	else {
		for (const column of columns.map(c => fieldOf(c, 'sql'))) {
			if (!(await schema.hasColumn(table, column))) missing.push(`${table}.${column}`);
		}
	}
	if (missing.length === 0) return;
	const how =
		info.options.migrate === false && !info.options.updateSchema
			? `With { migrate: false, updateSchema: false } KratosJs runs no DDL: add oauthServerMigrations('${schema.dialect}') to your migrations and run them`
			: info.existingOrm
				? `Run oauthServerMigrations('${schema.dialect}') with your migrations, or update the schema of your ORM`
				: 'Install @mikro-orm/migrations or start with { updateSchema: true }';
	throw new Error(`[kratosjs] auth({ oauthServer }) needs its table in the database: ${missing.join(', ')}. ${how}.`);
}

/** How the table reaches the app's database: the same rules as the auth store's. */
export function oauthServerSchema(): OrmSchemaContribution {
	const { entity, table } = OAUTH_GRANTS_TABLE;
	return {
		name: OAUTH_SERVER_SCHEMA,
		entities: kind => oauthServerEntities(kind),
		migrations: () => oauthServerMigrations(),
		beforeInitialize(info) {
			if (info.kind !== 'sql' || info.migrationsRegistered) return;
			if (info.options.migrate === false || info.options.updateSchema) return;
			throw new Error(
				`[kratosjs] auth({ oauthServer }) needs its table (${table}) and @mikro-orm/migrations is not installed, ` +
					'so KratosJs cannot run its migration. Install @mikro-orm/migrations, or start with ' +
					'panel.orm(config, { updateSchema: true }), or run oauthServerMigrations() in your own migrations and ' +
					'start with { migrate: false }.',
			);
		},
		async afterInitialize(orm: MikroORM, info: OrmSetupInfo) {
			if (![...orm.getMetadata()].some(m => m.className === entity)) {
				throw new Error(
					`[kratosjs] auth({ oauthServer }) with panel.orm(existingOrm): add ...oauthServerEntities('${info.kind}') ` +
						'to the entities of your MikroORM config.',
				);
			}
			if (info.kind === 'sql') return checkSqlTable(orm, info);
			const collection = (orm.em.getDriver().getConnection() as any).getDb().collection(table);
			for (const { keys, options } of mongoIndexes(OAUTH_GRANTS_TABLE)) {
				await collection.createIndex(keys, options);
			}
		},
	};
}

/** Register the table with a panel's OrmManager and return the store on the panel's ORM. */
export function registerOAuthServerStore(ormManager: OrmManager): MikroOrmOAuthServerStore {
	ormManager.registerSchema(oauthServerSchema());
	return new MikroOrmOAuthServerStore(() => ormManager.getOrm());
}
