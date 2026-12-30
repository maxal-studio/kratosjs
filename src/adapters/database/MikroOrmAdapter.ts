import { EntityManager, EntityMetadata, EntityName, MikroORM, Utils, raw, wrap } from '@mikro-orm/core';
import { DataAdapter, type AdapterReadOptions } from './DataAdapter';
import { explainWriteError, refuseValue, toColumnValue, USE_DEFAULT } from './columnValues';
import { joinKeyParts, keyPartsOf, readKeyPart, splitKeyParts } from './recordKeys';
import { NotFoundError } from '../../http/HttpError';
import { QueryParams, QueryResult, RelationQueryParams, QueryBuilderRule, SearchMode } from '../../resource/types';
import type {
	CountMetric,
	SumMetric,
	AvgMetric,
	MinMetric,
	MaxMetric,
	RatioMetric,
	FirstMetric,
	LastMetric,
	CountDistinctMetric,
	PopulateOption,
	GroupingConfig,
} from '../../tablebuilder/types';
import { getLogger } from '../../http/logger';
import { sqlDialect, type SqlDialect } from '../../orm/sqlSchema';

/** Escape special regex characters for safe use inside a RegExp */
const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Escape special LIKE characters (%, _, \) with a backslash (MikroORM's `$like`/`$ilike`, no ESCAPE clause) */
const escapeLike = (value: string): string => value.replace(/[\\%_]/g, '\\$&');

/** The SQL dialects the search fragments are written for (MariaDB uses MySQL's). */
export type SearchDialect = SqlDialect;

/**
 * The escape character of the search fragments. Not a backslash: MySQL reads a backslash in a
 * string literal as an escape itself (`ESCAPE '\'` is a syntax error there unless
 * NO_BACKSLASH_ESCAPES is set), SQLite has no default LIKE escape at all.
 */
const LIKE_ESCAPE = '!';

/**
 * The SQL fragment and the bound LIKE pattern a search term needs on a dialect: `?? like ?
 * escape '!'` (SQLite, MySQL, MariaDB; case-insensitive for ASCII there) or `?? ilike ? escape
 * '!'` (PostgreSQL), with `%`, `_` and `!` in the term escaped. `??` is the column (an
 * identifier the ORM quotes), `?` the pattern (a bound parameter). Gamnoid #17.
 */
export function searchFragment(
	dialect: SearchDialect,
	mode: 'contains' | 'prefix' | 'suffix',
	term: string,
): { sql: string; pattern: string } {
	const escaped = String(term).replace(/[!%_]/g, `${LIKE_ESCAPE}$&`);
	const pattern = mode === 'prefix' ? `${escaped}%` : mode === 'suffix' ? `%${escaped}` : `%${escaped}%`;
	const operator = dialect === 'postgresql' ? 'ilike' : 'like';
	return { sql: `?? ${operator} ? escape '${LIKE_ESCAPE}'`, pattern };
}

/** A `{ from, to }` range filter value: a plain object with only `from`/`to` keys. */
function isRangeValue(value: unknown): value is { from?: any; to?: any } {
	if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof Date) return false;
	if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return false;
	const keys = Object.keys(value);
	return keys.length > 0 && keys.every(key => key === 'from' || key === 'to');
}

/** Whether query-builder input holds at least one rule. */
function hasQueryBuilderRules(input: Record<string, QueryBuilderRule[]> | QueryBuilderRule[]): boolean {
	if (Array.isArray(input)) return input.length > 0;
	return Object.values(input).some(rules => Array.isArray(rules) && rules.length > 0);
}

/** The own keys of a where object, symbols (raw SQL fragments) included. */
function whereEntries(where: Record<string | symbol, any>): [string | symbol, any][] {
	return Reflect.ownKeys(where).map(key => [key, (where as any)[key]]);
}

/** Numeric-ish property types used to coerce string ids to numbers */
const NUMERIC_TYPES = new Set([
	'number',
	'integer',
	'int',
	'smallint',
	'mediumint',
	'bigint',
	'tinyint',
	'float',
	'double',
	'decimal',
]);

/**
 * Database adapter backed by MikroORM.
 * Works with both SQL drivers (MySQL, MariaDB, PostgreSQL, SQLite) and the MongoDB driver,
 * branching on the platform only where backends genuinely differ
 * (case-insensitive search and grouped/aggregated queries).
 */

/** Related-row properties never sent without an explicit `select` (they look like secrets). */
const SECRET_PROPERTY = /pass(word)?|secret|token|api_?key|hash|salt|otp|recovery/i;

/** Whether an entity has a stored property of this name beside its key (MongoDB's `id` stands for `_id`). */
const isOtherProperty = (meta: any, name: string): boolean => {
	const prop = meta.properties[name];
	return prop !== undefined && !prop.serializedPrimaryKey && prop.persist !== false;
};

export class MikroOrmAdapter extends DataAdapter {
	private orm: MikroORM;
	private entity: EntityName<any>;
	private entityName: string;
	private searchableFields: string[];

	/**
	 * @param orm - The MikroORM instance (owned by the Panel)
	 * @param entity - The entity (EntitySchema or class) to operate on
	 * @param searchableFields - Fields to search when a search query is provided
	 */
	constructor(orm: MikroORM, entity: EntityName<any>, searchableFields: string[] = []) {
		super();
		this.orm = orm;
		// v7 no longer accepts string entity references in EM methods, so keep the
		// actual entity reference and derive the name only for metadata lookups/messages.
		this.entity = entity;
		this.entityName = Utils.className(entity);
		this.searchableFields = searchableFields;
	}

	/**
	 * Get the context-aware EntityManager.
	 * When called inside a request handled by the Panel, this resolves to the
	 * request-scoped fork created by MikroORM's RequestContext middleware.
	 */
	getEm(): EntityManager {
		return this.orm.em;
	}

	/**
	 * Get the underlying MikroORM instance
	 */
	getOrm(): MikroORM {
		return this.orm;
	}

	/**
	 * Get the entity name this adapter operates on
	 */
	getEntityName(): string {
		return this.entityName;
	}

	private get em(): EntityManager {
		return this.orm.em;
	}

	private get meta(): EntityMetadata {
		return this.orm.getMetadata().get(this.entity);
	}

	private get pk(): string {
		return this.meta.primaryKeys[0];
	}

	private isMongo(): boolean {
		return this.orm.config.getDriver().constructor.name === 'MongoDriver';
	}

	/**
	 * Map an external field name to the entity property name.
	 * Handles `_id`/`id` aliases for both SQL (pk `id`) and Mongo (pk `_id`).
	 */
	private mapField(field: string, meta: EntityMetadata = this.meta): string {
		const prop = meta.properties[field];
		if (prop) {
			// Serialized PK alias (Mongo `id` -> `_id`)
			if ((prop as any).serializedPrimaryKey) return meta.primaryKeys[0];
			return field;
		}
		if (field === '_id' || field === 'id') return meta.primaryKeys[0];
		return field;
	}

	/**
	 * Coerce string ids to numbers when the primary key is numeric (SQL auto-increment)
	 */
	private coerceId(id: any, meta: EntityMetadata = this.meta): any {
		const prop = meta.properties[meta.primaryKeys[0]];
		const type = String(prop?.type ?? '').toLowerCase();
		const runtimeType = String((prop as any)?.runtimeType ?? '').toLowerCase();
		if (NUMERIC_TYPES.has(type) || runtimeType === 'number') {
			const n = Number(id);
			return Number.isNaN(n) ? id : n;
		}
		return id;
	}

	/**
	 * Serialize an entity to a plain object, aliasing `id`/`_id` so both keys
	 * are always present regardless of the underlying driver.
	 */
	private serialize(entity: any): any {
		const obj = wrap(entity).toObject();
		return this.aliasIds(obj);
	}

	private aliasIds(value: any, depth = 0): any {
		if (value == null || depth > 4) return value;
		if (Array.isArray(value)) return value.map(v => this.aliasIds(v, depth));
		if (value instanceof Date) return value;
		if (typeof value === 'object') {
			if (value.id !== undefined && value._id === undefined) {
				value._id = value.id;
			} else if (value._id !== undefined && value.id === undefined) {
				value.id = value._id;
			}
			for (const [k, v] of Object.entries(value)) {
				if (v && typeof v === 'object' && !(v instanceof Date)) {
					value[k] = this.aliasIds(v, depth + 1);
				}
			}
		}
		return value;
	}

	/**
	 * Keep only properties known to the entity (mapping `_id`/`id` aliases to the pk), each as its
	 * column holds it. A value the column cannot take is refused with the field's name.
	 */
	private pickKnownProps(data: Record<string, any>, operation: 'create' | 'update'): Record<string, any> {
		const result: Record<string, any> = {};
		for (const [key, value] of Object.entries(data)) {
			if (value === undefined) continue;
			const mapped = this.mapField(key);
			const prop: any = this.meta.properties[mapped];
			if (!prop || (operation === 'update' && prop.primary)) continue;
			const stored = toColumnValue(prop, value, { operation, dialect: this.searchDialect(), native: true });
			if ('messageKey' in stored) throw refuseValue(key, stored);
			if (stored.value !== USE_DEFAULT) result[mapped] = stored.value;
		}
		return result;
	}

	toColumnValues(data: Record<string, any>, operation: 'create' | 'update'): Record<string, any> {
		if (data === null || typeof data !== 'object' || Array.isArray(data)) return data;
		const result: Record<string, any> = {};
		for (const [key, value] of Object.entries(data)) {
			const prop: any = this.meta.properties[this.mapField(key)];
			const stored =
				prop && value !== undefined && toColumnValue(prop, value, { operation, dialect: this.searchDialect() });
			if (stored && 'value' in stored) {
				if (stored.value !== USE_DEFAULT) result[key] = stored.value;
			} else {
				// (an empty field a hook may fill in: the write refuses it if none does)
				const isEmpty = stored && stored.messageKey === 'validation.required';
				result[key] = isEmpty ? null : value;
			}
		}
		return result;
	}

	explainError(error: unknown, operation: 'save' | 'delete', saved?: Record<string, any>): unknown {
		return explainWriteError(error, this.meta, operation, saved);
	}

	/**
	 * Create a new record
	 */
	async create(data: any): Promise<any> {
		const payload = this.pickKnownProps(data, 'create');
		const entity = this.em.create(this.entity, payload as never);
		this.em.persist(entity);
		await this.em.flush();
		return this.serialize(entity);
	}

	/**
	 * Find a single record by ID. A malformed id (not a number for a numeric key, not an
	 * ObjectId for a Mongo key) is not found; any other failure (the database) throws.
	 * `options.scope` is ANDed into the lookup.
	 */
	async findById(id: any, options: AdapterReadOptions = {}): Promise<any | null> {
		const byKey = this.keyWhere(id);
		if (!byKey) return null;
		const where = await this.scopedWhere(byKey, options.scope);
		const populate = this.buildPopulate(options.populate);
		const entity = await this.em.findOne(this.entity, where as any, {
			...(options.refresh ? { refresh: true } : {}),
			...(populate.length > 0 ? { populate: populate as any } : {}),
		});
		return entity ? this.reducePopulated(this.serialize(entity), options.populate) : null;
	}

	isPrimaryKey(name: string): boolean {
		return !this.hasCompositeKey() && this.mapField(name) === this.pk;
	}

	hasProperty(name: string): boolean {
		return this.meta.properties[this.mapField(name)] !== undefined;
	}

	async readProperty(id: any, name: string): Promise<unknown> {
		const prop: any = this.meta.properties[this.mapField(name)];
		if (!prop || prop.kind === '1:m' || prop.kind === 'm:n') return undefined;
		const where = this.keyWhere(id);
		if (!where) return undefined;
		const entity: any = await this.em.findOne(this.entity, where as any, {
			// (a lazy property is loaded on request only)
			...(prop.lazy ? { populate: [prop.name] as any } : {}),
		});
		const value = entity?.[prop.name];
		// A relation: the key of the record it points to
		return value && prop.targetMeta ? wrap(value, true).getPrimaryKey() : value;
	}

	isLoadedInLists(name: string): boolean | undefined {
		const prop: any = this.meta.properties[this.mapField(name)];
		if (!prop) return undefined;
		return !prop.hidden && !prop.lazy && prop.kind !== '1:m' && prop.kind !== 'm:n';
	}

	relationKeyNames(path: string): string[] | undefined {
		let meta: any = this.meta;
		for (const [index, name] of path.split('.').entries()) {
			const prop: any = meta?.properties[index === 0 ? this.mapField(name) : name];
			if (!prop?.targetMeta || prop.kind === '1:m' || prop.kind === 'm:n') return undefined;
			meta = prop.targetMeta;
		}
		// (a composite key is no id to open a record by)
		if (meta.primaryKeys.length !== 1) return [];
		const [pk] = meta.primaryKeys as string[];
		return [pk, ...['id', '_id'].filter(name => name !== pk && !isOtherProperty(meta, name))];
	}

	/**
	 * Find multiple records by IDs (batch operation). Returns records in the same order as
	 * the input IDs; ids that are missing, malformed or out of `options.scope` are left out.
	 */
	async findByIds(ids: any[], options: AdapterReadOptions = {}): Promise<any[]> {
		const where = this.keysWhere(ids);
		if (!where) return [];
		const entities = await this.em.find(this.entity, (await this.scopedWhere(where, options.scope)) as any);
		const map = new Map<string, any>();
		for (const entity of entities) {
			const record = this.serialize(entity);
			map.set(String(this.hasCompositeKey() ? this.recordKey(record) : (entity as any)[this.pk]), record);
		}
		return ids.map(id => map.get(String(id))).filter((doc): doc is any => doc !== undefined);
	}

	/** The condition for one record's key; undefined when no record can have it. */
	private keyWhere(id: any, meta: EntityMetadata = this.meta): Record<string, any> | undefined {
		const keys = meta.primaryKeys as string[];
		if (keys.length === 1) return this.isUsableId(id, meta) ? { [keys[0]]: this.coerceId(id, meta) } : undefined;
		const parts = keyPartsOf(meta);
		const texts = splitKeyParts(id, parts.length);
		if (!texts) return undefined;
		const where: Record<string, any> = {};
		for (const [index, { path, prop }] of parts.entries()) {
			const value = toColumnValue(prop, texts[index], {
				operation: 'update',
				dialect: this.searchDialect(),
				native: true,
			});
			if ('messageKey' in value) return undefined;
			const holder = path.slice(0, -1).reduce((at, name) => (at[name] ??= {}), where);
			holder[path[path.length - 1]] = prop.runtimeType === 'Date' ? new Date(texts[index]) : value.value;
		}
		return where;
	}

	/** The condition for several records' keys; undefined when no record can have one of them. */
	private keysWhere(ids: any[]): Record<string, any> | undefined {
		const each = ids.map(id => this.keyWhere(id)).filter(where => where !== undefined);
		if (each.length === 0) return undefined;
		return this.hasCompositeKey() ? { $or: each } : { [this.pk]: { $in: each.map(where => where[this.pk]) } };
	}

	recordKey(record: any): unknown {
		if (!this.hasCompositeKey()) return super.recordKey(record);
		return joinKeyParts(keyPartsOf(this.meta).map(part => readKeyPart(record, part)));
	}

	/**
	 * Whether `id` can be a key of this entity: a number for a numeric key, a 24-hex string
	 * (or an ObjectId) for a Mongo ObjectId key. Such an id matches no record; any other id
	 * is queried, and a failing query is an error, not "not found".
	 */
	private isUsableId(id: any, meta: EntityMetadata = this.meta): boolean {
		if (id === null || id === undefined || id === '') return false;
		const prop: any = (meta.properties as any)[meta.primaryKeys[0]];
		const type = String(prop?.type ?? '').toLowerCase();
		const isNumeric = NUMERIC_TYPES.has(type) || String(prop?.runtimeType ?? '').toLowerCase() === 'number';
		if (isNumeric) return !Number.isNaN(Number(id));
		// Only an ObjectId key needs 24 hex characters: a string `_id` (a slug, a UUID) is any string
		if (this.isMongo() && type === 'objectid') {
			if (typeof id === 'string') return /^[0-9a-f]{24}$/i.test(id);
			return typeof id === 'object'; // an ObjectId instance
		}
		return true;
	}

	/** `base` ANDed with a scope (a hook's `ctx.scope`), relation filters resolved. */
	private async scopedWhere(base: Record<string, any>, scope?: Record<string | symbol, any>): Promise<any> {
		if (scope === undefined) return base;
		return this.resolveRelationFilters(this.mergeWhere([base, scope]));
	}

	/** The primary key's property name (`id`, `_id`, or e.g. `code`). */
	getPrimaryKeyName(): string {
		return this.pk;
	}

	hasCompositeKey(): boolean {
		return this.meta.primaryKeys.length > 1;
	}

	/**
	 * Update a single record
	 */
	async update(id: any, data: any): Promise<any> {
		const where = this.keyWhere(id);
		const entity = where && (await this.em.findOne(this.entity, where as any));

		if (!entity) {
			throw new NotFoundError(`Record with id ${id} not found`, { code: 'record_not_found' });
		}

		const payload = this.pickKnownProps(data, 'update');

		if (Object.keys(payload).length > 0) {
			this.em.assign(entity, payload as never);
			await this.em.flush();
		}

		return this.serialize(entity);
	}

	/**
	 * Delete one or more records
	 */
	async delete(ids: any[]): Promise<{ deleted: any[] }> {
		const where = this.keysWhere(ids);
		if (where) await this.em.nativeDelete(this.entity, where as any);
		return { deleted: ids };
	}

	// ============================================================================
	// Where-clause building
	// ============================================================================

	/** The SQL dialect of the search fragments (undefined: another platform, `$like` is used). */
	private searchDialect(): SearchDialect | undefined {
		try {
			return sqlDialect(this.em.getPlatform());
		} catch {
			return undefined;
		}
	}

	/**
	 * A case-insensitive "contains" / "starts with" / "ends with" condition on a field, as a
	 * where object. MongoDB: a RegExp with the term escaped. SQL: a raw `LIKE ? ESCAPE '!'`
	 * (`ILIKE` on PostgreSQL) on the field's column, so `%` and `_` in the term match only
	 * themselves on every dialect. A relation path (`a->b`, `a.b`) nests the same fragment
	 * under the relations (the ORM joins them and gives the fragment the join's alias). Only
	 * a property without a column of its own (a formula, `persist: false`) keeps MikroORM's
	 * `$like`/`$ilike`, backslash-escaped and without an ESCAPE clause (SQLite then matches a
	 * `%` or `_` in the term literally only if the stored text holds the backslash).
	 */
	private likeWhere(field: string, mode: 'contains' | 'prefix' | 'suffix', term: string): any {
		const value = String(term);
		if (this.isMongo()) {
			const body = escapeRegex(value);
			const source = mode === 'prefix' ? `^${body}` : mode === 'suffix' ? `${body}$` : body;
			return { [this.mapField(field)]: new RegExp(source, 'i') };
		}
		const dialect = this.searchDialect();
		const target = this.columnOf(field);
		if (!dialect || !target) {
			const escaped = escapeLike(value);
			const pattern = mode === 'prefix' ? `${escaped}%` : mode === 'suffix' ? `%${escaped}` : `%${escaped}%`;
			return {
				[field.includes('->') ? field : this.mapField(field)]: {
					[dialect === 'postgresql' ? '$ilike' : '$like']: pattern,
				},
			};
		}
		const fragment = searchFragment(dialect, mode, value);
		const condition = {
			[raw((alias: string) => `${alias}.${fragment.sql}`, [target.column, fragment.pattern]) as any]: [],
		};
		return target.relations.reduceRight<any>((inner, relation) => ({ [relation]: inner }), condition);
	}

	/**
	 * The column a field (or a relation path `a->b`, `a.b.c`) is stored in, with the relations
	 * leading to it. Undefined when a part is unknown, a step is not a relation, or the last
	 * property has no column of its own (a formula, `persist: false`).
	 */
	private columnOf(field: string): { relations: string[]; column: string } | undefined {
		const parts = field.split(/->|\./).filter(Boolean);
		if (parts.length === 0) return undefined;
		let meta: EntityMetadata | undefined = this.meta;
		const relations: string[] = [];
		for (const part of parts.slice(0, -1)) {
			const prop: any = meta?.properties[part];
			if (!prop?.targetMeta || prop.kind === 'embedded') return undefined;
			relations.push(part);
			meta = prop.targetMeta;
		}
		if (!meta) return undefined;
		const prop: any = meta.properties[this.mapField(parts[parts.length - 1], meta)];
		const column = prop?.fieldNames?.[0];
		if (!column || prop.persist === false || prop.formula) return undefined;
		return { relations, column };
	}

	/**
	 * Build a where object from KratosJs filters. Strict: the filters reach here after the
	 * hooks (the client's empty values were removed before them), so every value is applied
	 * as given and only `undefined` means "no filter":
	 * - `null` is `IS NULL`, `''` an equality, an array `$in` (an empty one matches nothing);
	 * - a `{ from, to }` range applies the ends that are set; a range with neither throws.
	 */
	private buildInternalFiltersQuery(filters: Record<string, any>): any {
		const query: any = {};
		const empty = (v: unknown) => v === undefined || v === null || v === '';

		for (const [rawKey, value] of Object.entries(filters)) {
			if (value === undefined) {
				continue;
			}

			// The keys of records with a composite key
			if (this.hasCompositeKey() && ['id', '_id'].includes(rawKey) && !this.meta.properties[rawKey]) {
				query.$or = [this.keysWhere([value].flat()) ?? this.matchNothing()];
				continue;
			}

			// Relation filter keys (a->b) are resolved later
			const key = rawKey.includes('->') ? rawKey : this.mapField(rawKey);

			// Date range filters ({ from, to })
			if (isRangeValue(value)) {
				const range: any = {};
				if (!empty(value.from)) {
					range.$gte = new Date(value.from);
				}
				if (!empty(value.to)) {
					const toDate = new Date(value.to);
					toDate.setHours(23, 59, 59, 999);
					range.$lte = toDate;
				}
				if (Object.keys(range).length === 0) {
					throw new Error(
						`[kratosjs] Filter "${rawKey}" on "${this.entityName}" is a range with neither "from" nor "to": ` +
							'set an end or leave the filter undefined.',
					);
				}
				query[key] = range;
			}
			// Arrays (multi-select filters): an empty one matches nothing
			else if (Array.isArray(value)) {
				query[key] = { $in: value };
			}
			// Scalars (booleans, strings, numbers, null)
			else {
				query[key] = value;
			}
		}

		return query;
	}

	/**
	 * Build search conditions across searchable fields.
	 * Space-separated terms are AND'ed; each term must match at least one field.
	 */
	private buildInternalSearchQuery(search: string, fields: string[], modes: Record<string, SearchMode> = {}): any {
		if (!search || fields.length === 0) {
			return {};
		}

		const whole = search.trim();
		const terms = whole.split(/\s+/).filter(term => term.length > 0);

		if (terms.length === 0) {
			return {};
		}

		// Fields in `exact` mode match the whole search text; the others every term
		const exact = fields.filter(field => modes[field] === 'exact');
		const fuzzy = fields.filter(field => modes[field] !== 'exact');
		const alternatives: any[] = [];

		if (fuzzy.length > 0) {
			const termCondition = (term: string) => ({
				$or: fuzzy.map(field => this.likeWhere(field, modes[field] === 'prefix' ? 'prefix' : 'contains', term)),
			});
			alternatives.push(terms.length === 1 ? termCondition(terms[0]) : { $and: terms.map(termCondition) });
		}
		for (const field of exact) {
			alternatives.push({ [this.mapField(field)]: whole });
		}

		return alternatives.length === 1 ? alternatives[0] : { $or: alternatives };
	}

	/**
	 * Build where conditions from query builder rules
	 * Supports nested groups and OR conditions
	 */
	private buildInternalQueryBuilderQuery(
		input: Record<string, QueryBuilderRule[]> | QueryBuilderRule[] | undefined,
	): any {
		if (!input) {
			return {};
		}

		let rules: QueryBuilderRule[];
		if (Array.isArray(input)) {
			rules = input;
		} else {
			rules = [];
			for (const filterRules of Object.values(input)) {
				if (Array.isArray(filterRules) && filterRules.length > 0) {
					rules.push(...filterRules);
				}
			}
		}

		if (rules.length === 0) {
			return {};
		}

		const conditions: any[] = [];

		for (const rule of rules) {
			const { type, dataType, data } = rule;

			// OR groups
			if (type === 'or' && data.groups) {
				const orConditions: any[] = [];
				for (const group of data.groups) {
					const groupQuery = this.buildInternalQueryBuilderQuery(group.rules);
					if (Reflect.ownKeys(groupQuery).length > 0) {
						orConditions.push(groupQuery);
					}
				}
				if (orConditions.length > 0) {
					conditions.push({ $or: orConditions });
				}
				continue;
			}

			const { operator, settings } = data;
			if (!settings) continue;

			const rawField = settings.field || (type && type !== 'or' ? type : undefined);
			if (!rawField) {
				getLogger().warn('QueryBuilderRule missing field in settings.field');
				continue;
			}
			const field = rawField.includes('->') ? rawField : this.mapField(rawField);
			let value = settings.value;

			const needsArrayValue = ['between', 'notBetween', 'not_between', 'in', 'notIn', 'not_in'].includes(
				operator || '',
			);

			if (!needsArrayValue && value !== null && value !== undefined && value !== '') {
				switch (dataType) {
					case 'number':
						value = Number(value);
						if (isNaN(value)) {
							getLogger().warn(`Invalid number value for field ${field}: ${settings.value}`);
							continue;
						}
						break;
					case 'date':
						// Date values are handled per-operator below
						break;
					case 'boolean':
						if (typeof value === 'string') {
							value = value === 'true' || value === '1';
						}
						value = Boolean(value);
						break;
					default:
						break;
				}
			}

			// A number property compared with text, as a select or a list sends it, finds nothing in MongoDB
			if ((this.meta.properties[this.mapField(field)] as any)?.runtimeType === 'number') {
				const asNumber = (item: unknown) =>
					typeof item === 'string' && item.trim() !== '' && Number.isFinite(Number(item))
						? Number(item)
						: item;
				value = Array.isArray(value) ? value.map(asNumber) : asNumber(value);
			}

			switch (operator) {
				case 'equals':
				case '=':
					if (dataType === 'date' && value) {
						const dateValue = new Date(value);
						dateValue.setHours(0, 0, 0, 0);
						const endOfDay = new Date(dateValue);
						endOfDay.setHours(23, 59, 59, 999);
						conditions.push({ [field]: { $gte: dateValue, $lte: endOfDay } });
					} else {
						conditions.push({ [field]: value });
					}
					break;

				case 'notEquals':
				case 'not_equals':
				case '!=':
					if (dataType === 'date' && value) {
						const dateValue = new Date(value);
						dateValue.setHours(0, 0, 0, 0);
						const endOfDay = new Date(dateValue);
						endOfDay.setHours(23, 59, 59, 999);
						conditions.push({
							$or: [{ [field]: { $lt: dateValue } }, { [field]: { $gt: endOfDay } }],
						});
					} else {
						conditions.push({ [field]: { $ne: value } });
					}
					break;

				case 'contains':
					if (value) {
						conditions.push(this.likeWhere(field, 'contains', value));
					}
					break;

				case 'startsWith':
				case 'starts_with':
					if (value) {
						conditions.push(this.likeWhere(field, 'prefix', value));
					}
					break;

				case 'endsWith':
				case 'ends_with':
					if (value) {
						conditions.push(this.likeWhere(field, 'suffix', value));
					}
					break;

				case 'greaterThan':
				case 'greater_than':
				case '>':
					conditions.push({ [field]: { $gt: value } });
					break;

				case 'greaterThanOrEqual':
				case 'greater_than_or_equal':
				case '>=':
					conditions.push({ [field]: { $gte: value } });
					break;

				case 'lessThan':
				case 'less_than':
				case '<':
					conditions.push({ [field]: { $lt: value } });
					break;

				case 'lessThanOrEqual':
				case 'less_than_or_equal':
				case '<=':
					conditions.push({ [field]: { $lte: value } });
					break;

				case 'in':
					// An empty list matches nothing (the client's empty rules are removed before the hooks)
					if (Array.isArray(value)) {
						conditions.push({ [field]: { $in: value } });
					}
					break;

				case 'notIn':
				case 'not_in':
					if (Array.isArray(value) && value.length > 0) {
						conditions.push({ [field]: { $nin: value } });
					}
					break;

				case 'isNull':
				case 'is_null':
					conditions.push({ [field]: null });
					break;

				case 'isNotNull':
				case 'is_not_null':
					conditions.push({ [field]: { $ne: null } });
					break;

				case 'between':
					if (dataType === 'date') {
						if (typeof value === 'object' && value.from !== undefined && value.to !== undefined) {
							const fromDate = new Date(value.from);
							const toDate = new Date(value.to);
							toDate.setHours(23, 59, 59, 999);
							conditions.push({ [field]: { $gte: fromDate, $lte: toDate } });
						} else if (Array.isArray(value) && value.length === 2) {
							const fromDate = new Date(value[0]);
							const toDate = new Date(value[1]);
							toDate.setHours(23, 59, 59, 999);
							conditions.push({ [field]: { $gte: fromDate, $lte: toDate } });
						}
					} else if (dataType === 'number') {
						if (Array.isArray(value) && value.length === 2) {
							const min =
								value[0] !== '' && value[0] !== null && value[0] !== undefined
									? Number(value[0])
									: null;
							const max =
								value[1] !== '' && value[1] !== null && value[1] !== undefined
									? Number(value[1])
									: null;

							if (min !== null && max !== null && !isNaN(min) && !isNaN(max)) {
								conditions.push({ [field]: { $gte: min, $lte: max } });
							} else if (min !== null && !isNaN(min)) {
								conditions.push({ [field]: { $gte: min } });
							} else if (max !== null && !isNaN(max)) {
								conditions.push({ [field]: { $lte: max } });
							}
						}
					} else {
						if (Array.isArray(value) && value.length === 2) {
							conditions.push({ [field]: { $gte: value[0], $lte: value[1] } });
						}
					}
					break;

				case 'notBetween':
				case 'not_between':
					if (dataType === 'date') {
						if (typeof value === 'object' && value.from !== undefined && value.to !== undefined) {
							const fromDate = new Date(value.from);
							const toDate = new Date(value.to);
							toDate.setHours(23, 59, 59, 999);
							conditions.push({
								$or: [{ [field]: { $lt: fromDate } }, { [field]: { $gt: toDate } }],
							});
						} else if (Array.isArray(value) && value.length === 2) {
							const fromDate = new Date(value[0]);
							const toDate = new Date(value[1]);
							toDate.setHours(23, 59, 59, 999);
							conditions.push({
								$or: [{ [field]: { $lt: fromDate } }, { [field]: { $gt: toDate } }],
							});
						}
					} else if (dataType === 'number') {
						if (Array.isArray(value) && value.length === 2) {
							const min =
								value[0] !== '' && value[0] !== null && value[0] !== undefined
									? Number(value[0])
									: null;
							const max =
								value[1] !== '' && value[1] !== null && value[1] !== undefined
									? Number(value[1])
									: null;

							if (min !== null && max !== null && !isNaN(min) && !isNaN(max)) {
								conditions.push({
									$or: [{ [field]: { $lt: min } }, { [field]: { $gt: max } }],
								});
							}
						}
					} else {
						if (Array.isArray(value) && value.length === 2) {
							conditions.push({
								$or: [{ [field]: { $lt: value[0] } }, { [field]: { $gt: value[1] } }],
							});
						}
					}
					break;

				case 'before':
					if (value) {
						if (dataType === 'date') {
							const beforeDate = new Date(value);
							beforeDate.setHours(0, 0, 0, 0);
							conditions.push({ [field]: { $lt: beforeDate } });
						} else {
							conditions.push({ [field]: { $lt: value } });
						}
					}
					break;

				case 'after':
					if (value) {
						if (dataType === 'date') {
							const afterDate = new Date(value);
							afterDate.setHours(23, 59, 59, 999);
							conditions.push({ [field]: { $gt: afterDate } });
						} else {
							conditions.push({ [field]: { $gt: value } });
						}
					}
					break;

				default:
					getLogger().warn(`Unknown operator: ${operator}`);
					break;
			}
		}

		if (conditions.length === 0) {
			return {};
		}

		return conditions.length === 1 ? conditions[0] : { $and: conditions };
	}

	/**
	 * Resolve relation filter keys (`relation->field`, `relation->nested->field`).
	 * SQL: a condition on the relation (`{ author: { name: value } }`), which MikroORM
	 * joins into the same query (to-many relations are paginated through a subquery).
	 * MongoDB (no joins): the related ids are loaded first and the condition becomes an
	 * `$in` on the relation.
	 *
	 * Fails closed: a filter on an unknown relation (or one without target metadata, or
	 * whose lookup fails) throws instead of being dropped, which would widen the list.
	 */
	private async resolveRelationFilters(query: any): Promise<any> {
		if (!query || typeof query !== 'object' || Reflect.ownKeys(query).length === 0) {
			return query;
		}

		const resolved: any = {};
		const add = (key: string, condition: any) => {
			// Two filters on one relation both apply
			if (key in resolved) resolved.$and = [...(resolved.$and ?? []), { [key]: condition }];
			else resolved[key] = condition;
		};

		for (const [key, value] of whereEntries(query)) {
			if (typeof key === 'string' && key.includes('->')) {
				const [relationPath, ...nestedParts] = key.split('->');
				const nestedField = nestedParts.join('.');
				const prop = this.meta.properties[relationPath];

				if (!prop || !prop.type) {
					throw new Error(
						`[kratosjs] Relation "${relationPath}" not found on entity "${this.entityName}": ` +
							`cannot apply the filter "${key}".`,
					);
				}

				const targetMeta = prop.targetMeta;
				if (!targetMeta) {
					throw new Error(
						`[kratosjs] "${relationPath}" on "${this.entityName}" is not a relation: ` +
							`cannot apply the filter "${key}".`,
					);
				}
				const targetField = this.mapField(nestedField, targetMeta);

				if (!this.isMongo()) {
					// { author: { name: value } } / { author: { company: { name: value } } }
					const condition = targetField
						.split('.')
						.reduceRight<any>((inner, part) => ({ [part]: inner }), value);
					add(relationPath, condition);
					continue;
				}

				const targetPk = targetMeta.primaryKeys[0];
				const matching = await this.em.find(targetMeta.class, { [targetField]: value } as any, {
					fields: [targetPk] as any,
				});
				const ids = matching.map((doc: any) => doc[targetPk]);
				add(relationPath, { $in: ids });
			} else if (key === '$and' || key === '$or') {
				if (Array.isArray(value)) {
					const conditions = await Promise.all(
						value.map(condition => this.resolveRelationFilters(condition)),
					);
					resolved[key] = key === '$and' && resolved.$and ? [...resolved.$and, ...conditions] : conditions;
				} else {
					resolved[key] = value;
				}
			} else {
				resolved[key] = value;
			}
		}

		return resolved;
	}

	/** A condition no record matches. */
	private matchNothing(): Record<string, any> {
		return { [this.pk]: { $in: [] } };
	}

	/**
	 * Merge where parts into one (all must match); conflicting top-level keys are pushed
	 * into `$and`. `undefined`/`null` parts are skipped (nothing was asked); an **empty**
	 * part (`{}`) matches nothing: it stands for a condition that was asked for and came
	 * out empty, and dropping it would widen the query.
	 */
	private mergeWhere(parts: any[]): any {
		const result: any = {};
		const and: any[] = [];

		for (const given of parts) {
			if (given === undefined || given === null) continue;
			const part = typeof given === 'object' && Reflect.ownKeys(given).length === 0 ? this.matchNothing() : given;
			for (const [key, value] of whereEntries(part)) {
				if (key === '$and' && Array.isArray(result.$and)) {
					result.$and = [...result.$and, ...(value as any[])];
				} else if (key in result) {
					and.push({ [key]: value });
				} else {
					result[key] = value;
				}
			}
		}

		if (and.length > 0) {
			result.$and = [...(result.$and || []), ...and];
		}

		return result;
	}

	/**
	 * Builds a MikroORM where object from QueryParams for use in widgets/hooks.
	 * Returns the same where object used in list queries; can be passed to em.count()/em.find().
	 * Includes `params.scope` (a hook's `ctx.scope`).
	 */
	async buildFiltersQuery(params: QueryParams): Promise<any> {
		const parts: any[] = [];

		// A part is added only when something was asked for: it then must come out non-empty
		if (params.filters && Object.values(params.filters).some(value => value !== undefined)) {
			parts.push(this.buildInternalFiltersQuery(params.filters));
		}

		if (params.queryBuilders && hasQueryBuilderRules(params.queryBuilders)) {
			parts.push(this.buildInternalQueryBuilderQuery(params.queryBuilders));
		}

		const searchFields = params.searchFields ?? this.searchableFields;
		if (params.search && params.search.trim() !== '' && searchFields.length > 0) {
			parts.push(this.buildInternalSearchQuery(params.search, searchFields, params.searchModes));
		}

		if (params.scope !== undefined) {
			parts.push(params.scope);
		}

		const merged = this.mergeWhere(parts);
		return this.resolveRelationFilters(merged);
	}

	/**
	 * Build the orderBy object, falling back to the primary key
	 */
	private buildOrderBy(sort?: string, direction: 'asc' | 'desc' = 'asc'): Record<string, 'asc' | 'desc'> {
		let field = sort ? this.mapField(sort) : this.pk;
		if (!field.includes('.') && !this.meta.properties[field]) {
			field = this.pk;
		}
		return { [field]: direction };
	}

	/**
	 * Reduce each populated relation of a serialized row to what a table may show.
	 * With `select` ('name email' or ['name', 'email']) only those fields (and the
	 * key) are kept. Without it, the related row keeps its scalar and embedded
	 * properties except those the entity marks `hidden` or `lazy` and those named like
	 * a secret (password, secret, token, api key, hash): a populated user does not
	 * carry its password hash to the browser.
	 */
	private reducePopulated(
		row: any,
		populate: PopulateOption[] | undefined,
		meta: EntityMetadata = this.meta,
		depth = 0,
	): any {
		if (!row || typeof row !== 'object' || !populate?.length || depth > 4) return row;
		for (const option of populate) {
			const prop = meta?.properties[option.path];
			const target = prop?.targetMeta;
			if (!target || row[option.path] == null) continue;
			const nested = option.populate
				? Array.isArray(option.populate)
					? option.populate
					: [option.populate]
				: [];
			const keep = new Set<string>([...target.primaryKeys, 'id', '_id', ...nested.map(n => n.path)]);
			const selected =
				typeof option.select === 'string'
					? option.select.split(/[\s,]+/).filter(Boolean)
					: Array.isArray(option.select)
						? (option.select as string[])
						: undefined;
			if (selected) {
				for (const field of selected) keep.add(field);
			} else {
				for (const p of Object.values(target.properties) as any[]) {
					const shown = p.kind === 'scalar' || p.kind === 'embedded' || p.kind === 'm:1';
					if (shown && !p.hidden && !p.lazy && !SECRET_PROPERTY.test(p.name)) keep.add(p.name);
				}
			}
			const reduce = (value: any) => {
				if (!value || typeof value !== 'object' || value instanceof Date) return value;
				const out: any = {};
				for (const key of Object.keys(value)) if (keep.has(key)) out[key] = value[key];
				return nested.length ? this.reducePopulated(out, nested, target, depth + 1) : out;
			};
			row[option.path] = Array.isArray(row[option.path])
				? row[option.path].map(reduce)
				: reduce(row[option.path]);
		}
		return row;
	}

	/**
	 * Convert PopulateOption[] into MikroORM populate paths (e.g. ['author', 'transaction.receiver']).
	 * Unknown relation paths are skipped with a warning.
	 */
	private buildPopulate(populate?: PopulateOption[]): string[] {
		if (!populate || populate.length === 0) {
			return [];
		}

		const paths: string[] = [];

		const walk = (options: PopulateOption[], prefix: string, meta: EntityMetadata | undefined) => {
			for (const option of options) {
				const prop = meta?.properties[option.path];
				if (!prop || prop.kind === 'scalar' || prop.kind === 'embedded') {
					getLogger().warn(
						`Cannot populate "${prefix ? `${prefix}.` : ''}${option.path}": not a relation on "${meta?.className}"`,
					);
					continue;
				}

				const fullPath = prefix ? `${prefix}.${option.path}` : option.path;
				paths.push(fullPath);

				if (option.populate) {
					const nested = Array.isArray(option.populate) ? option.populate : [option.populate];
					walk(nested, fullPath, prop.targetMeta);
				}
			}
		};

		walk(populate, '', this.meta);
		return paths;
	}

	/**
	 * The `fields` option for a list that uses only `select` (and the populated relations):
	 * the key, the stored properties named, and each populated relation whole (`author.*`).
	 * Undefined (load every column) without `select` or when a name is a computed property
	 * (`persist: false`, formula, embeddable), whose value may need columns not named.
	 * Names that are no property are skipped (nothing is stored under them); `lazy`
	 * properties stay unloaded, as without a projection.
	 */
	private projection(select: string[] | undefined, populate: PopulateOption[] | undefined): string[] | undefined {
		if (!select || select.length === 0) return undefined;
		const meta = this.meta;
		const fields = new Set<string>(meta.primaryKeys);
		const populated = new Set((populate ?? []).map(option => option.path));

		for (const name of select) {
			const prop: any = meta.properties[this.mapField(name)];
			if (!prop) continue;
			if (prop.persist === false || prop.formula || prop.kind === 'embedded') return undefined;
			if (populated.has(prop.name)) continue; // added below with its fields
			if (prop.lazy || prop.kind === '1:m' || prop.kind === 'm:n') continue;
			fields.add(prop.name);
		}

		const walk = (options: PopulateOption[], prefix: string, target: EntityMetadata | undefined) => {
			for (const option of options) {
				const prop: any = target?.properties[option.path];
				if (!prop || prop.kind === 'scalar' || prop.kind === 'embedded') continue;
				const path = `${prefix}${option.path}`;
				const nested = option.populate
					? Array.isArray(option.populate)
						? option.populate
						: [option.populate]
					: [];
				const selected =
					typeof option.select === 'string'
						? option.select.split(/[\s,]+/).filter(Boolean)
						: Array.isArray(option.select)
							? option.select
							: undefined;
				const related: EntityMetadata | undefined = prop.targetMeta;
				const plain = (name: string) => {
					const p: any = related?.properties[name];
					return p && p.persist !== false && !p.formula && p.kind !== 'embedded';
				};
				if (related && selected && selected.every(name => !related.properties[name] || plain(name))) {
					// The related fields the answer keeps (reducePopulated): its key, `select`
					// and the nested relations
					for (const pk of related.primaryKeys) fields.add(`${path}.${pk}`);
					for (const name of selected) if (related.properties[name]) fields.add(`${path}.${name}`);
					for (const inner of nested) if (related.properties[inner.path]) fields.add(`${path}.${inner.path}`);
				} else {
					fields.add(`${path}.*`);
				}
				if (nested.length > 0) walk(nested, `${path}.`, related);
			}
		};
		walk(populate ?? [], '', meta);

		return [...fields];
	}

	/**
	 * List records with filtering, sorting, and pagination
	 * Supports both regular queries and grouped/aggregated queries
	 */
	async list(params: QueryParams): Promise<QueryResult> {
		if (params.grouping) {
			return this.listGrouped(params);
		}

		const where = await this.buildFiltersQuery(params);
		const orderBy = this.buildOrderBy(params.sort, params.sortDirection || 'asc');
		const populate = this.buildPopulate(params.populate);

		const limit = params.perPage || 10;
		const page = params.page || 1;
		const offset = (page - 1) * limit;

		const fields = this.projection(params.select, params.populate);
		const options = {
			orderBy: orderBy as any,
			limit,
			offset,
			populate: populate as any,
			...(fields ? { fields: fields as any } : {}),
		};
		if (params.skipCount) {
			// No count: one row more than the page tells whether a next page exists
			const found = await this.em.find(this.entity, where, { ...options, limit: limit + 1 });
			const hasNext = found.length > limit;
			const entities = hasNext ? found.slice(0, limit) : found;
			return {
				data: entities.map(entity => this.reducePopulated(this.serialize(entity), params.populate)),
				pagination: {
					page,
					limit,
					total: offset + entities.length,
					pages: hasNext ? page + 1 : page,
					hasNext,
					hasPrev: page > 1,
					counted: false,
				},
			};
		}

		// The count needs no populated relations (a join per populate otherwise); one
		// query at a time on the request's entity manager
		const entities = await this.em.find(this.entity, where, options);
		const total = await this.em.count(this.entity, where);
		const pages = Math.ceil(total / limit);

		return {
			data: entities.map(entity => this.reducePopulated(this.serialize(entity), params.populate)),
			pagination: {
				page,
				limit,
				total,
				pages,
				hasNext: page < pages,
				hasPrev: page > 1,
			},
		};
	}

	/**
	 * List grouped/aggregated records.
	 * SQL: GROUP BY via the query builder. Mongo: aggregation pipeline.
	 * Ratio metrics, sorting and pagination are applied in a shared post-processing step.
	 */
	private async listGrouped(params: QueryParams): Promise<QueryResult> {
		const grouping = params.grouping;
		if (!grouping) {
			throw new Error('Grouping configuration is required for grouped queries');
		}

		const where = await this.buildFiltersQuery(params);

		const rows = this.isMongo()
			? await this.aggregateGroupsMongo(where, grouping)
			: await this.aggregateGroupsSql(where, grouping);

		// Compute ratio metrics in post-processing (uniform across platforms)
		const ratioMetrics = grouping.metrics.filter((m): m is RatioMetric => m.op === 'ratio');
		for (const row of rows) {
			for (const metric of ratioMetrics) {
				const precision = metric.precision ?? 2;
				const numerator = Number(row[metric.numerator]) || 0;
				const rawDenominator = Number(row[metric.denominator]) || 0;
				const denominator = rawDenominator === 0 ? 1 : rawDenominator;
				const factor = Math.pow(10, precision);
				row[metric.name] = Math.round((numerator / denominator) * factor) / factor;
			}
		}

		// Sort
		const sortField = params.sort || grouping.by[0];
		const direction = params.sortDirection === 'desc' ? -1 : 1;
		rows.sort((a, b) => {
			const av = a[sortField];
			const bv = b[sortField];
			if (av == null && bv == null) return 0;
			if (av == null) return -direction;
			if (bv == null) return direction;
			if (av < bv) return -direction;
			if (av > bv) return direction;
			return 0;
		});

		// Paginate
		const total = rows.length;
		const limit = params.perPage || 10;
		const page = params.page || 1;
		const pages = Math.ceil(total / limit);
		const data = rows.slice((page - 1) * limit, (page - 1) * limit + limit);

		return {
			data,
			pagination: {
				page,
				limit,
				total,
				pages,
				hasNext: page < pages,
				hasPrev: page > 1,
			},
		};
	}

	/** Get the database column name for a property (SQL) */
	private columnName(field: string): string {
		const prop = this.meta.properties[this.mapField(field)];
		return prop?.fieldNames?.[0] ?? field;
	}

	/**
	 * Grouped aggregation for SQL platforms using the query builder
	 */
	private async aggregateGroupsSql(where: any, grouping: GroupingConfig): Promise<any[]> {
		const em = this.em as any; // SqlEntityManager
		const qb = em.createQueryBuilder(this.entity, 'e');

		const selects: any[] = [];

		for (const field of grouping.by) {
			selects.push(raw(`\`e\`.\`${this.columnName(field)}\` as \`${field}\``));
		}

		for (const metric of grouping.metrics) {
			switch (metric.op) {
				case 'count': {
					const m = metric as CountMetric;
					if (m.field && m.notNull) {
						selects.push(raw(`count(\`e\`.\`${this.columnName(m.field)}\`) as \`${metric.name}\``));
					} else {
						selects.push(raw(`count(*) as \`${metric.name}\``));
					}
					break;
				}
				case 'sum': {
					const m = metric as SumMetric;
					selects.push(raw(`sum(\`e\`.\`${this.columnName(m.field)}\`) as \`${metric.name}\``));
					break;
				}
				case 'avg': {
					const m = metric as AvgMetric;
					selects.push(raw(`avg(\`e\`.\`${this.columnName(m.field)}\`) as \`${metric.name}\``));
					break;
				}
				case 'min': {
					const m = metric as MinMetric;
					selects.push(raw(`min(\`e\`.\`${this.columnName(m.field)}\`) as \`${metric.name}\``));
					break;
				}
				case 'max': {
					const m = metric as MaxMetric;
					selects.push(raw(`max(\`e\`.\`${this.columnName(m.field)}\`) as \`${metric.name}\``));
					break;
				}
				// SQL has no positional first/last aggregates - min/max are the closest equivalents
				case 'first': {
					const m = metric as FirstMetric;
					selects.push(raw(`min(\`e\`.\`${this.columnName(m.field)}\`) as \`${metric.name}\``));
					break;
				}
				case 'last': {
					const m = metric as LastMetric;
					selects.push(raw(`max(\`e\`.\`${this.columnName(m.field)}\`) as \`${metric.name}\``));
					break;
				}
				case 'countDistinct': {
					const m = metric as CountDistinctMetric;
					selects.push(raw(`count(distinct \`e\`.\`${this.columnName(m.field)}\`) as \`${metric.name}\``));
					break;
				}
				case 'ratio':
					// Computed in post-processing
					break;
			}
		}

		qb.select(selects);

		if (where && Reflect.ownKeys(where).length > 0) {
			qb.where(where);
		}

		qb.groupBy(grouping.by.map(field => this.mapField(field)));

		const rows: any[] = await qb.execute('all', false);

		// Coerce numeric aggregates (drivers may return strings for SUM/AVG)
		const numericMetrics = grouping.metrics.filter(m => m.op !== 'ratio').map(m => m.name);
		for (const row of rows) {
			for (const name of numericMetrics) {
				if (row[name] !== null && row[name] !== undefined && typeof row[name] === 'string') {
					const n = Number(row[name]);
					if (!Number.isNaN(n)) row[name] = n;
				}
			}
		}

		return rows;
	}

	/**
	 * Grouped aggregation for MongoDB using an aggregation pipeline.
	 * Matching ids are pre-resolved with em.find() so all value conversions
	 * (ObjectId, dates) are handled by the ORM.
	 */
	private async aggregateGroupsMongo(where: any, grouping: GroupingConfig): Promise<any[]> {
		const em = this.em as any; // MongoEntityManager
		const pipeline: any[] = [];

		if (where && Reflect.ownKeys(where).length > 0) {
			const matched = await this.em.find(this.entity, where, { fields: [this.pk] as any });
			const ids = matched.map((doc: any) => doc[this.pk]);
			pipeline.push({ $match: { _id: { $in: ids } } });
		}

		const fieldName = (field: string) => {
			const prop = this.meta.properties[this.mapField(field)];
			return prop?.fieldNames?.[0] ?? field;
		};

		// $group stage
		const groupStage: any = {
			_id:
				grouping.by.length === 1
					? `$${fieldName(grouping.by[0])}`
					: Object.fromEntries(grouping.by.map(field => [field, `$${fieldName(field)}`])),
		};

		for (const metric of grouping.metrics) {
			switch (metric.op) {
				case 'count': {
					const m = metric as CountMetric;
					if (m.field && m.notNull) {
						groupStage[metric.name] = {
							$sum: { $cond: [{ $ne: [`$${fieldName(m.field)}`, null] }, 1, 0] },
						};
					} else {
						groupStage[metric.name] = { $sum: 1 };
					}
					break;
				}
				case 'sum':
					groupStage[metric.name] = { $sum: `$${fieldName((metric as SumMetric).field)}` };
					break;
				case 'avg':
					groupStage[metric.name] = { $avg: `$${fieldName((metric as AvgMetric).field)}` };
					break;
				case 'min':
					groupStage[metric.name] = { $min: `$${fieldName((metric as MinMetric).field)}` };
					break;
				case 'max':
					groupStage[metric.name] = { $max: `$${fieldName((metric as MaxMetric).field)}` };
					break;
				case 'first':
					groupStage[metric.name] = { $first: `$${fieldName((metric as FirstMetric).field)}` };
					break;
				case 'last':
					groupStage[metric.name] = { $last: `$${fieldName((metric as LastMetric).field)}` };
					break;
				case 'countDistinct':
					groupStage[`${metric.name}_set`] = {
						$addToSet: `$${fieldName((metric as CountDistinctMetric).field)}`,
					};
					break;
				case 'ratio':
					// Computed in post-processing
					break;
			}
		}

		pipeline.push({ $group: groupStage });

		// $project stage - reshape output
		const projectStage: any = { _id: 0 };

		if (grouping.by.length === 1) {
			projectStage[grouping.by[0]] = '$_id';
		} else {
			for (const field of grouping.by) {
				projectStage[field] = `$_id.${field}`;
			}
		}

		for (const metric of grouping.metrics) {
			if (metric.op === 'countDistinct') {
				projectStage[metric.name] = { $size: `$${metric.name}_set` };
			} else if (metric.op !== 'ratio') {
				projectStage[metric.name] = 1;
			}
		}

		pipeline.push({ $project: projectStage });

		return em.aggregate(this.entity, pipeline);
	}

	/**
	 * Query related records based on relation configuration
	 */
	async listRelated(params: RelationQueryParams): Promise<QueryResult> {
		const { parentId, parentValue, relation, ...queryParams } = params;

		const fkProp: any = this.meta.properties[this.mapField(relation.foreignKey)];
		let parent = parentValue === undefined ? parentId : parentValue;
		if (parentValue === null) {
			parent = []; // the parent has no key: it has no related records
		} else if (fkProp && fkProp.targetMeta) {
			// Coerce the parent id to the related entity's FK type when numeric
			parent =
				fkProp.targetMeta.primaryKeys.length > 1
					? (this.keyWhere(parent, fkProp.targetMeta) ?? [])
					: this.coerceId(parent, fkProp.targetMeta);
		} else if (parentValue !== undefined) {
			// The two properties may have different types (a number and a text column)
			if (fkProp?.runtimeType === 'string') parent = String(parentValue);
			else if (fkProp?.runtimeType === 'number') {
				const number = Number(parentValue);
				parent = Number.isNaN(number) ? [] : number; // (text is no number: nothing has it)
			}
		}

		const mergedParams: QueryParams = {
			...queryParams,
			filters: {
				...queryParams.filters,
				[relation.foreignKey]: parent,
			},
		};

		return this.list(mergedParams);
	}

	/**
	 * Set searchable fields for search functionality
	 */
	setSearchableFields(fields: string[]): this {
		this.searchableFields = fields;
		return this;
	}

	/**
	 * Global search across specified fields with OR logic (case-insensitive)
	 * @param query - Search query string
	 * @param searchableFields - Array of field names to search
	 * @param limit - Maximum number of results to return (default: 5)
	 */
	async globalSearch(query: string, searchableFields: string[], limit: number = 5): Promise<any[]> {
		if (!query || !searchableFields || searchableFields.length === 0) {
			return [];
		}

		const where = {
			$or: searchableFields.map(field => this.likeWhere(field, 'contains', query)),
		};

		const entities = await this.em.find(this.entity, where as any, { limit });
		return entities.map(entity => this.serialize(entity));
	}
}
