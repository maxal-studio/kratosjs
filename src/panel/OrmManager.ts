import {
	MikroORM,
	RequestContext as OrmRequestContext,
	TransactionContext,
	EntityManager,
	EntitySchema,
} from '@mikro-orm/core';
import type { KratosMiddleware } from '../http/types';
import { getLogger } from '../http/logger';

export interface OrmOptions {
	migrate?: boolean;
	updateSchema?: boolean;
}

export type DriverKind = 'mongo' | 'sql';

/** A migration class (MikroORM's `migrationsList` entry class). */
export type MigrationClass = new (...args: any[]) => any;

/** What {@link OrmSchemaContribution} hooks are told about the ORM being set up. */
export interface OrmSetupInfo {
	kind: DriverKind;
	/** `panel.orm(existingOrm)`: KratosJs cannot add entities or migrations to it. */
	existingOrm: boolean;
	options: OrmOptions;
	/** Whether `@mikro-orm/migrations` resolves (SQL only; false on MongoDB). */
	migrationsAvailable: boolean;
}

/**
 * Tables core itself needs in the app's database (the auth store), registered like a plugin's
 * entities and migrations but with checks of their own: see `registerAuthStore()`.
 */
export interface OrmSchemaContribution {
	/** Unique name; a second contribution with the same name is ignored. */
	name: string;
	entities(kind: DriverKind): any[];
	/** SQL migrations, registered only when `@mikro-orm/migrations` resolves and `migrate` is not false. */
	migrations?(): MigrationClass[];
	/** Before the ORM is built (not called with `panel.orm(existingOrm)`): throw to refuse the setup. */
	beforeInitialize?(info: OrmSetupInfo & { migrationsRegistered: boolean }): void;
	/** After the ORM is ready (migrations run, schema updated): check, ensure indexes. */
	afterInitialize?(orm: MikroORM, info: OrmSetupInfo & { migrationsRegistered: boolean }): Promise<void>;
}

/** Whether `@mikro-orm/migrations` can be loaded (replaceable in tests). */
export async function migrationsPackageAvailable(): Promise<boolean> {
	try {
		await import('@mikro-orm/migrations');
		return true;
	} catch {
		return false;
	}
}

/** The schema a relation property points at (`entity: () => X`, or `entity: X`). */
function relationTarget(prop: any): unknown {
	const target = prop?.entity;
	if (typeof target === 'function' && !target.prototype) {
		try {
			return target();
		} catch {
			return undefined;
		}
	}
	return target;
}

/**
 * Gamnoid #48: entity schemas that live for the whole process (an app's module-level `User`)
 * can point a relation at an EntitySchema a plugin built for an earlier panel (the permissions
 * plugin patches `User.role` once per process, and builds a fresh `AdminPermissions` schema at
 * every register). MikroORM then discovers the stale target next to this panel's own schema for
 * the same table, and fails with "Duplicate table names are not allowed". Point such relations
 * at this panel's schema of that name and table. MikroORM copies a schema's metadata at
 * discovery, so an ORM that is already running keeps what it discovered.
 *
 * Only a target that is not itself in `entities` and has the class name AND the table of
 * exactly one listed schema is re-pointed: MikroORM allows two entities with one class name
 * (from two modules), and a relation to one of them must not move to the other's table.
 */
export function relinkStaleRelations(entities: any[]): void {
	const tableOf = (schema: EntitySchema<any>) => {
		const meta: any = schema.meta;
		return `${meta.className}\0${meta.schema ?? ''}\0${meta.tableName ?? meta.collection ?? ''}`;
	};
	const listed = new Set<EntitySchema<any>>();
	const byTable = new Map<string, EntitySchema<any> | null>(); // null: two listed schemas, ambiguous
	for (const entity of entities) {
		if (!EntitySchema.is(entity)) continue;
		listed.add(entity);
		const key = tableOf(entity);
		byTable.set(key, byTable.has(key) ? null : entity);
	}
	for (const entity of listed) {
		for (const prop of Object.values(entity.meta.properties ?? {}) as any[]) {
			if (!prop || !prop.kind || prop.kind === 'scalar' || prop.kind === 'embedded') continue;
			const target = relationTarget(prop);
			if (!EntitySchema.is(target) || listed.has(target)) continue;
			const current = byTable.get(tableOf(target));
			if (current) prop.entity = () => current;
		}
	}
}

/**
 * MikroORM's request context keeps one fork per EntityManager name in a Map and reads
 * it with `map.get(name)`. This Map forks on the first read instead of up front. While
 * it forks, `fork()` itself asks for the current context: it gets the enclosing request
 * context's EntityManager (or none), as an eager fork made at that point would have.
 */
class LazyForkMap extends Map<string, EntityManager> {
	private forking = false;

	constructor(
		private readonly source: EntityManager,
		private readonly outer: OrmRequestContext | undefined,
	) {
		super();
	}

	override get(name: string): EntityManager | undefined {
		if (name === this.source.name && !super.has(name)) {
			if (this.forking) return this.outer?.map.get(name);
			this.forking = true;
			try {
				super.set(name, this.source.fork({ useContext: true }));
			} finally {
				this.forking = false;
			}
		}
		return super.get(name);
	}
}

/** Run `next` inside a MikroORM request context whose fork is made on first use. */
function runInLazyContext(em: EntityManager, next: () => Promise<void>): Promise<void> {
	// `storage` is MikroORM's AsyncLocalStorage (private in its typings): fall back to the
	// eager `RequestContext.create` if a MikroORM release moves it
	const storage = (OrmRequestContext as any).storage;
	if (typeof storage?.run !== 'function') {
		return OrmRequestContext.create(em, next);
	}
	const outer = OrmRequestContext.currentRequestContext();
	return storage.run(new OrmRequestContext(new LazyForkMap(em, outer)), next);
}

/**
 * Owns the MikroORM lifecycle for a Panel:
 * - stores the ORM configuration (or an already-initialized instance)
 * - collects entities and migrations registered by plugins
 * - initializes the ORM, runs migrations and optional schema sync during start()
 * - provides the request-scoped EntityManager middleware
 */
export class OrmManager {
	private _orm?: MikroORM;
	private _config?: Record<string, any>;
	private _options: OrmOptions = {};
	private _pluginEntities: any[] = [];
	private _pluginMigrations: Array<new (...args: any[]) => any> = [];
	private _contributions: OrmSchemaContribution[] = [];
	/** Checks `migrationsPackageAvailable()` by default; tests replace it. */
	migrationsAvailable: () => Promise<boolean> = migrationsPackageAvailable;

	/**
	 * Store the ORM configuration (initialized later) or an already-initialized instance.
	 */
	configure(config: Record<string, any> | MikroORM, options?: OrmOptions): void {
		if (config instanceof MikroORM) {
			this._orm = config;
		} else {
			this._config = config;
		}
		this._options = options || {};
	}

	/**
	 * Whether the ORM instance is available (initialized or provided directly).
	 */
	isInitialized(): boolean {
		return !!this._orm;
	}

	/** Whether `panel.orm(...)` was called (a configuration or an instance). */
	isConfigured(): boolean {
		return !!this._orm || !!this._config;
	}

	/** Entities and migrations plugins registered (they need an ORM). */
	getPluginNeeds(): { entities: number; migrations: number } {
		return { entities: this._pluginEntities.length, migrations: this._pluginMigrations.length };
	}

	/**
	 * Determine the database driver kind ('mongo' or 'sql') from the configuration.
	 * Available as soon as configure() has been called — i.e. before the ORM is
	 * initialized — so plugins can build driver-specific entities during register().
	 */
	getDriverKind(): DriverKind {
		if (this._orm) {
			return this._orm.config.getDriver().constructor.name.includes('Mongo') ? 'mongo' : 'sql';
		}
		if (!this._config) {
			throw new Error('Cannot determine driver kind before panel.orm() is called.');
		}
		const driverName: string = this._config.driver?.name ?? '';
		const clientUrl: string = String(this._config.clientUrl ?? '');
		if (driverName.includes('Mongo') || clientUrl.startsWith('mongodb')) {
			return 'mongo';
		}
		return 'sql';
	}

	/**
	 * Get the MikroORM instance (available after initialize()).
	 */
	getOrm(): MikroORM {
		if (!this._orm) {
			throw new Error(
				this._config
					? 'ORM not initialized. The ORM is initialized during panel.start().'
					: 'No ORM configured. Call panel.orm({ driver, dbName, ... }) before start() to use the database.',
			);
		}
		return this._orm;
	}

	/**
	 * Get the context-aware EntityManager.
	 * Inside a request this resolves to the request-scoped fork.
	 */
	getEm(): EntityManager {
		return this.getOrm().em;
	}

	/**
	 * The EntityManager for core's own lookups (user sources): the request's (or an enclosing
	 * transaction's) inside one, else a fresh fork. Outside a request (the test client's
	 * `actingAs`, a script) the global EntityManager is refused under MikroORM's default
	 * `allowGlobalContext: false`.
	 */
	getContextEm(): EntityManager {
		const em = this.getOrm().em;
		const inContext =
			TransactionContext.getEntityManager(em.name) !== undefined ||
			OrmRequestContext.getEntityManager(em.name) !== undefined;
		return inContext ? em : em.fork();
	}

	/**
	 * Register MikroORM entities (for plugins).
	 * Entities registered here are merged into the ORM configuration during initialize().
	 */
	registerEntities(entities: any[]): void {
		if (this._orm) {
			throw new Error('Cannot register entities after the ORM has been initialized');
		}
		this._pluginEntities.push(...entities);
	}

	/**
	 * Register MikroORM migration classes (for plugins).
	 * Registered migrations are merged into the ORM's migrationsList and executed
	 * (in registration order) during initialize().
	 */
	registerMigrations(migrations: Array<new (...args: any[]) => any>): void {
		if (this._orm) {
			throw new Error('Cannot register migrations after the ORM has been initialized');
		}
		this._pluginMigrations.push(...migrations);
	}

	/**
	 * Register tables core itself needs (the auth store). Unlike plugin entities, this works with
	 * `panel.orm(existingOrm)` too: the contribution then checks the ORM has its entities.
	 */
	registerSchema(contribution: OrmSchemaContribution): void {
		if (this._contributions.some(c => c.name === contribution.name)) return;
		if (this._orm && this._config) {
			throw new Error(`Cannot register ${contribution.name} after the ORM has been initialized`);
		}
		this._contributions.push(contribution);
	}

	/** Names of the registered core schema contributions. */
	getSchemaContributions(): string[] {
		return this._contributions.map(c => c.name);
	}

	/**
	 * Pipeline step that creates a request-scoped MikroORM context. The request's
	 * EntityManager fork is made the first time the request uses it (most requests
	 * that answer from memory, such as `/meta` or a refused one, never fork), and the
	 * same fork serves the rest of the request. The context is bound for the whole
	 * downstream chain (`next` returns its promise).
	 */
	contextStep(): KratosMiddleware {
		return async (_req, _reply, next) => {
			if (this._orm) {
				await runInLazyContext(this._orm.em, next);
			} else {
				await next();
			}
		};
	}

	/**
	 * Initialize the MikroORM instance:
	 * - merges resource entities and plugin entities/migrations into the config
	 * - runs pending migrations
	 * - optionally syncs the schema (development convenience / MongoDB index creation)
	 *
	 * @param resourceEntities - Entities collected from registered resources
	 */
	async initialize(resourceEntities: any[]): Promise<void> {
		if (!this._orm && !this._config) {
			throw new Error(
				'Panel requires a database configuration. Call panel.orm({ driver, dbName, ... }) before start().',
			);
		}
		const existingOrm = !!this._orm;
		const kind = this.getDriverKind();
		const migrationsAvailable =
			kind === 'sql' && this._contributions.some(c => c.migrations) ? await this.migrationsAvailable() : false;
		const registerContributionMigrations =
			!existingOrm && kind === 'sql' && migrationsAvailable && this._options.migrate !== false;
		const setup = {
			kind,
			existingOrm,
			options: this._options,
			migrationsAvailable,
		};
		const setupFor = (c: OrmSchemaContribution) => ({
			...setup,
			migrationsRegistered: registerContributionMigrations && !!c.migrations,
		});
		if (!existingOrm) {
			for (const contribution of this._contributions) contribution.beforeInitialize?.(setupFor(contribution));
		}
		const contributionMigrations = registerContributionMigrations
			? this._contributions.flatMap(c => c.migrations?.() ?? [])
			: [];
		const allMigrations = [...contributionMigrations, ...this._pluginMigrations];

		let runOnlyList: Array<{ name: string }> | undefined;
		if (!this._orm && this._config) {
			// Collect entities: explicit config + resource entities + plugin entities
			const entities = new Set<any>([
				...(this._config.entities || []),
				...resourceEntities,
				...this._pluginEntities,
				...this._contributions.flatMap(c => c.entities(kind)),
			]);
			relinkStaleRelations([...entities]);

			const config: Record<string, any> = {
				...this._config,
				entities: [...entities],
			};

			// Standalone MongoDB (no replica set) does not support transactions,
			// which @mikro-orm/migrations-mongodb uses by default.
			if (kind === 'mongo' && config.migrations?.transactional === undefined) {
				config.migrations = {
					...config.migrations,
					transactional: false,
				};
			}

			// Merge core's own migrations (the auth store, first) and plugin migrations into the
			// migrations list. An app may list them itself (for migration scripts that run
			// without the panel): each name runs once, in the app's position.
			if (allMigrations.length > 0) {
				const appList: Array<{ name: string }> | undefined = config.migrations?.migrationsList;
				const listed = new Set((appList ?? []).map(m => m.name));
				const merged = [
					...(appList ?? []),
					...allMigrations
						.filter(MigrationClass => {
							if (listed.has(MigrationClass.name)) return false;
							listed.add(MigrationClass.name);
							return true;
						})
						.map(MigrationClass => ({ name: MigrationClass.name, class: MigrationClass })),
				];
				// With a migrations folder (`path`/`pathTs`, no list), MikroORM reads the folder only
				// while no `migrationsList` is set: the list is set just for the run below, so the
				// app's own `orm.migrator` (and `migration:up`) still sees its folder afterwards
				const folder = !appList && !!(config.migrations?.path || config.migrations?.pathTs);
				if (folder) runOnlyList = merged;
				else config.migrations = { ...config.migrations, migrationsList: merged };
			}

			this._orm = await MikroORM.init(config as any);
		}

		const orm = this._orm!;

		// Run pending migrations when migrations are configured
		const hasMigrations = allMigrations.length > 0 || !!orm.config.get('migrations')?.migrationsList?.length;
		if (this._options.migrate !== false && hasMigrations) {
			const migrationOptions: any = orm.config.get('migrations');
			const previousList = migrationOptions?.migrationsList;
			try {
				const migrator = orm.migrator;
				if (runOnlyList) {
					// The migrator resolves its folder once, on first use: before the list is set
					await migrator.getExecuted();
					migrationOptions.migrationsList = runOnlyList;
				}
				await migrator.up();
			} catch (error) {
				getLogger().error('Error running migrations', { error });
				throw error;
			} finally {
				if (runOnlyList) migrationOptions.migrationsList = previousList;
			}
		}

		// Optional schema sync (development convenience / MongoDB index creation)
		// safe: true only creates missing tables/columns and never drops anything,
		// so it can coexist with migration-managed tables
		if (this._options.updateSchema) {
			const generator: any = orm.schema;
			// v7 renamed SchemaGenerator.updateSchema() -> update()
			const updateSchema = generator.update ?? generator.updateSchema;
			if (typeof updateSchema === 'function') {
				await updateSchema.call(generator, { safe: true });
			}
			// MongoDB: ensure indexes exist (not supported by SQL drivers)
			if (orm.config.getDriver().constructor.name === 'MongoDriver') {
				try {
					await generator.ensureIndexes();
				} catch (error) {
					getLogger().warn('Failed to ensure indexes', { error });
				}
			}
		}

		for (const contribution of this._contributions) {
			await contribution.afterInitialize?.(orm, setupFor(contribution));
		}
	}
}
