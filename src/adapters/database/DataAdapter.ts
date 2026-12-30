import { QueryParams, QueryResult, RelationQueryParams } from '../../resource/types';
import type { PopulateOption } from '../../tablebuilder/types';

/**
 * Options of the adapter's reads by id.
 */
export interface AdapterReadOptions {
	/**
	 * A filter the record must also match (a hook's `ctx.scope`): a record outside it is
	 * "not found". An adapter must apply it; one that ignores it serves records out of scope.
	 */
	scope?: Record<string | symbol, any>;
	/** Read the stored row again even when the request's identity map holds it. */
	refresh?: boolean;
	/** `findById`: the relations to load, each with the fields a list would show of it. */
	populate?: PopulateOption[];
}

/**
 * Abstract base class for database adapters
 * The built-in implementation is MikroOrmAdapter, which supports both SQL
 * (MySQL, MariaDB, PostgreSQL, SQLite) and NoSQL (MongoDB) via MikroORM drivers.
 */
export abstract class DataAdapter {
	/**
	 * Create a new record
	 * @param data - The data to create
	 * @returns The created record
	 */
	abstract create(data: any): Promise<any>;

	/**
	 * Find a single record by ID
	 * @param id - The record ID
	 * @param options - `scope`: a filter the record must also match
	 * @returns The record, or null when no record has this id (or it is out of `scope`). A
	 *   malformed id is not found; any other failure (the database) must throw.
	 */
	abstract findById(id: any, options?: AdapterReadOptions): Promise<any | null>;

	/**
	 * Find multiple records by IDs (batch operation)
	 * @param ids - Array of record IDs
	 * @param options - `scope`: a filter the records must also match
	 * @returns Array of records (in same order as IDs where possible)
	 */
	abstract findByIds(ids: any[], options?: AdapterReadOptions): Promise<any[]>;

	/** The primary key's property name in the records this adapter returns. Default `id`. */
	getPrimaryKeyName(): string {
		return 'id';
	}

	/** Whether this is a name of the records' primary key (`id` and `_id` always are). */
	isPrimaryKey(name: string): boolean {
		return name === 'id' || name === '_id' || name === this.getPrimaryKeyName();
	}

	/** Whether the records have this property; false also when the adapter cannot tell. */
	hasProperty(_name: string): boolean {
		return false;
	}

	/**
	 * The stored value of one property of a record, of a relation its key; undefined when there is
	 * no such property, or when the adapter cannot tell (the record as read is used then).
	 */
	async readProperty(_id: any, _name: string): Promise<unknown> {
		return undefined;
	}

	/** Whether a list's rows can hold this property; undefined when the adapter cannot tell. */
	isLoadedInLists(_name: string): boolean | undefined {
		return undefined;
	}

	/**
	 * When `path` (`game`, `sale.game`) is a relation to one record: the names its key goes by,
	 * the primary key's own first. Undefined for anything else, or when the adapter cannot tell.
	 */
	relationKeyNames(_path: string): string[] | undefined {
		return undefined;
	}

	/**
	 * The key of a record as loaded: what the panel sends back to `findById`, `update` and
	 * `delete`. Undefined when the record holds none.
	 */
	recordKey(record: any): unknown {
		return record?.[this.getPrimaryKeyName()] ?? record?.id ?? record?._id;
	}

	/**
	 * Submitted values (text, from a form) as the columns hold them: `""` in a number's field is
	 * `null`, or left out of a new record when it has a default; `"7"` is `7`. A value that cannot
	 * be converted stays: hooks may still change it, and the write refuses it.
	 */
	toColumnValues(data: Record<string, any>, _operation: 'create' | 'update'): Record<string, any> {
		return data;
	}

	/**
	 * A failed write as the client should get it (a `ValidationError` with the field's name, an
	 * `HttpError`), or the error itself, which is answered with a 500. `saved` is what `create` or
	 * `update` was given; without it a handler of the app wrote, and the error may be about anything.
	 */
	explainError(error: unknown, _operation: 'save' | 'delete', _saved?: Record<string, any>): unknown {
		return error;
	}

	/** Whether several properties make up the primary key: `getPrimaryKeyName()` is only the first then. */
	hasCompositeKey(): boolean {
		return false;
	}

	/**
	 * Update a single record
	 * @param id - The record ID
	 * @param data - The data to update
	 * @returns The updated record
	 */
	abstract update(id: any, data: any): Promise<any>;

	/**
	 * Delete one or more records
	 * @param ids - Array of record IDs to delete
	 * @returns Object containing deleted IDs
	 */
	abstract delete(ids: any[]): Promise<{ deleted: any[] }>;

	/**
	 * List records with filtering, sorting, and pagination
	 * @param params - Query parameters
	 * @returns Paginated query result
	 */
	abstract list(params: QueryParams): Promise<QueryResult>;

	/**
	 * Builds a database-specific query/filter from QueryParams for use in widgets/hooks.
	 * It must include `params.scope` (ANDed) and fail closed: a value it cannot apply
	 * throws, an empty list matches nothing, only `undefined` means "no filter".
	 * This allows widgets to build queries with the same filters as the current list view.
	 *
	 * For MikroOrmAdapter this returns a MikroORM `where` object usable with
	 * em.find()/em.count() on both SQL and MongoDB drivers.
	 *
	 * @param params - Generic query parameters (filters, search, queryBuilders, etc.)
	 * @returns Database-specific filter/query object
	 *
	 * @example
	 * // In a widget:
	 * const ctx = getRequestContext();
	 * const where = await ctx.databaseAdapter?.buildFiltersQuery(ctx.listParams);
	 * const count = await em.count(entity, { ...where, active: true });
	 */
	abstract buildFiltersQuery(params: QueryParams): Promise<any>;

	/**
	 * Query related records based on relation configuration
	 * @param params - Relation query parameters
	 * @returns Paginated query result
	 */
	abstract listRelated(params: RelationQueryParams): Promise<QueryResult>;

	/**
	 * Global search across specified fields with OR logic (case-insensitive)
	 * @param query - Search query string
	 * @param searchableFields - Array of field names to search
	 * @param limit - Maximum number of results to return (default: 5)
	 * @returns Array of matching records
	 */
	abstract globalSearch(query: string, searchableFields: string[], limit?: number): Promise<any[]>;
}
