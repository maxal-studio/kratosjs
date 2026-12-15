import { SerializedForm } from './formbuilder/types';
import { SerializedTable } from './tablebuilder/types';
import { DataAdapter } from './adapters/database/DataAdapter';
import { SchemaValidator } from './validators/SchemaValidator';
import { TableValidator } from './validators/TableValidator';
import {
	ResourceConfig,
	QueryParams,
	QueryResult,
	RelationQueryParams,
	CreateResult,
	UpdateResult,
	DeleteResult,
	ResourceHooks,
	HookContext,
} from './resource/types';
import type { BaseResource } from './BaseResource';
import type { RequestContext } from './RequestContext';
import { getRequestContext } from './RequestContextStorage';
import { t } from './i18n/serverT';
import { getLogger } from './http/logger';

/** How many records `findManyById` loads at once through the find hooks. */
const FIND_CONCURRENCY = 20;

/** The fields of `after` whose value differs from `before` (compared as JSON). */
function diffFormFields(before: Record<string, any>, after: Record<string, any>) {
	const changes: Record<string, { from: unknown; to: unknown }> = {};
	const norm = (v: unknown) => {
		if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
			const id = (v as any).id ?? (v as any)._id;
			if (id !== undefined) return id; // a related record: compare by its key
		}
		return v;
	};
	for (const key of Object.keys(after ?? {})) {
		if (key === 'id' || key === '_id') continue;
		const from = norm(before?.[key]);
		const to = norm(after[key]);
		if (JSON.stringify(from ?? null) !== JSON.stringify(to ?? null)) changes[key] = { from, to };
	}
	return changes;
}

/**
 * Unified Resource class for managing data operations
 * Handles validation, filtering, and CRUD operations for both forms and tables
 */
export class Resource {
	private adapter: DataAdapter;
	private _formSchema?: SerializedForm;
	private _tableSchema?: SerializedTable;
	private formSchemaSource?: () => SerializedForm;
	private tableSchemaSource?: () => SerializedTable;
	private hooks?: ResourceHooks;
	private resourceClass: typeof BaseResource;
	private _context?: RequestContext;

	/**
	 * Create a new Resource
	 * @param config - Resource configuration
	 */
	constructor(config: ResourceConfig) {
		this.adapter = config.adapter;
		if (typeof config.formSchema === 'function') this.formSchemaSource = config.formSchema;
		else this._formSchema = config.formSchema;
		if (typeof config.tableSchema === 'function') this.tableSchemaSource = config.tableSchema;
		else this._tableSchema = config.tableSchema;
		this.hooks = config.hooks;
		this.resourceClass = config.resourceClass;
	}

	/** The form schema, built on first use when the config gave a function. */
	private get formSchema(): SerializedForm {
		if (this.formSchemaSource) {
			this._formSchema = this.formSchemaSource();
			this.formSchemaSource = undefined;
		}
		return this._formSchema as SerializedForm;
	}

	/** The table schema, built on first use when the config gave a function. */
	private get tableSchema(): SerializedTable {
		if (this.tableSchemaSource) {
			this._tableSchema = this.tableSchemaSource();
			this.tableSchemaSource = undefined;
		}
		return this._tableSchema as SerializedTable;
	}

	/**
	 * Get the request context (user, query, body, headers, resolveMediaUrl, etc.).
	 * Returns instance context when set, otherwise the current request context from storage.
	 * @returns The request context if available
	 */
	getContext(): RequestContext | undefined {
		return this._context ?? getRequestContext();
	}

	/**
	 * Execute hooks for a given event.
	 * Errors propagate to the caller; onError handling is owned by runOperation()
	 * so it fires exactly once per failure (whether thrown by a hook or the adapter).
	 * @param event - The hook event name
	 * @param context - The hook context
	 */
	private async executeHooks(event: keyof ResourceHooks, context: HookContext): Promise<void> {
		const handlers = this.hooks?.[event];
		if (!handlers?.length) return;

		for (const handler of handlers) {
			await handler(context);
		}
	}

	/**
	 * Run an operation's work inside the shared hook error boundary.
	 * On any throw (from a before/after hook or the adapter) the onError hooks
	 * run once and the error is rethrown.
	 * @param context - The hook context for the operation
	 * @param work - The operation body (before hook → adapter → after hook)
	 */
	private async runOperation<T>(context: HookContext, work: (ctx: HookContext) => Promise<T>): Promise<T> {
		try {
			return await work(context);
		} catch (error) {
			// Copy with the property descriptors: a spread would drop the `em` getter
			const errorContext = Object.defineProperties({}, Object.getOwnPropertyDescriptors(context)) as HookContext;
			errorContext.error = error as HookContext['error'];
			await this.executeErrorHooks(errorContext);
			throw error;
		}
	}

	/**
	 * Build a base hook context for an operation.
	 */
	private buildContext(
		operation: HookContext['operation'],
		input: HookContext['input'],
		extra: Partial<HookContext> = {},
	): HookContext {
		const requestContext = this.getContext();
		const context: HookContext = {
			resourceClass: this.resourceClass!,
			adapter: this.adapter,
			operation,
			input,
			output: { records: [] },
			user: requestContext?.user,
			context: requestContext,
			request: requestContext?.request,
			ip: requestContext?.ip,
			...extra,
		};
		// The request's entity manager, else the adapter's (a hook outside a request)
		Object.defineProperty(context, 'em', {
			enumerable: false,
			configurable: true,
			get: () => requestContext?.em ?? (this.adapter as any).getEm?.(),
		});
		return context;
	}

	/**
	 * Execute onError hooks
	 * @param context - The hook context with error
	 */
	private async executeErrorHooks(context: HookContext): Promise<void> {
		const handlers = this.hooks?.onError;
		if (!handlers?.length) return;

		for (const handler of handlers) {
			try {
				await handler(context);
			} catch (error) {
				// If onError hook itself throws, log it but don't throw again to avoid infinite loops
				getLogger().error('Error in onError hook', { error });
			}
		}
	}

	/**
	 * Create a new record (form operation).
	 *
	 * Order: beforeValidate → validate (form schema) → afterValidate → beforeCreate →
	 * save → afterCreate. `beforeCreate` sees validated data and may add server-side
	 * fields that are not in the form (they are saved as given).
	 * @param data - The data to create (from the client: validated against the form)
	 * @param options.assign - Values the server sets itself (e.g. a relation's foreign
	 *   key). They are merged after validation, so they need no field in the form and
	 *   a locked field does not drop them.
	 */
	async create(data: any, options: { assign?: Record<string, any> } = {}): Promise<CreateResult> {
		const context = this.buildContext('create', { data: [data] });

		return this.runOperation(context, async ctx => {
			// Validate with form schema if available, wrapped in validate hooks
			if (this.formSchema) {
				await this.executeHooks('beforeValidate', ctx);
				const validated = SchemaValidator.validateCreate(this.formSchema, ctx.input.data?.[0] ?? data);
				ctx.input.data = [{ ...validated, ...(options.assign ?? {}) }];
				await this.executeHooks('afterValidate', ctx);
			} else if (options.assign) {
				ctx.input.data = [{ ...(ctx.input.data?.[0] ?? data), ...options.assign }];
			}

			// beforeCreate - sees validated data, can modify input.data
			await this.executeHooks('beforeCreate', ctx);

			// Create record using adapter
			let result = await this.adapter.create(ctx.input.data?.[0] ?? data);

			// Filter fields if form schema is available
			if (this.formSchema) {
				result = SchemaValidator.filterFields(this.formSchema, result, ['id', '_id']);
			}

			// afterCreate - populate output.records
			ctx.output.records = [result];
			await this.executeHooks('afterCreate', ctx);

			return {
				data: ctx.output.records[0],
				message: t('core:record.created'),
			};
		});
	}

	/**
	 * Update an existing record (form or table operation).
	 *
	 * Order: beforeValidate → validate (form or editable table columns) → afterValidate →
	 * beforeUpdate → save → afterUpdate. `ctx.output.previous` holds the stored record
	 * from the start.
	 * @param id - The record ID to update
	 * @param data - The data to update
	 */
	async update(id: any, data: any): Promise<UpdateResult> {
		const context = this.buildContext('update', { data: [data], ids: [String(id)] });

		return this.runOperation(context, async ctx => {
			// Fetch previous record for hooks
			const previousRecord = await this.adapter.findById(id);
			ctx.output.previous = previousRecord ? [previousRecord] : [];

			// Validate with form or table schema, wrapped in validate hooks
			if (this.formSchema || this.tableSchema) {
				await this.executeHooks('beforeValidate', ctx);
				const toValidate = ctx.input.data?.[0] ?? data;
				let validated: any;
				if (this.formSchema) {
					validated = SchemaValidator.validateUpdate(this.formSchema, toValidate, previousRecord);
				} else {
					// For table updates, ensure only editable columns are updated
					validated = TableValidator.validateEditableColumns(this.tableSchema!, toValidate);
					TableValidator.validateColumnValues(this.tableSchema!, validated);
				}
				ctx.input.data = [validated];
				await this.executeHooks('afterValidate', ctx);
			}

			// beforeUpdate - sees validated data, can modify input.data
			await this.executeHooks('beforeUpdate', ctx);

			// Update record using adapter
			let result = await this.adapter.update(id, ctx.input.data?.[0] ?? data);

			// Filter fields if form schema is available
			if (this.formSchema) {
				result = SchemaValidator.filterFields(this.formSchema, result, ['id', '_id']);
			}

			// afterUpdate - populate output.records and the changed form fields
			ctx.output.records = [result];
			if (this.formSchema && previousRecord) {
				ctx.output.changes = diffFormFields(
					SchemaValidator.filterFields(this.formSchema, previousRecord),
					result,
				);
			}
			await this.executeHooks('afterUpdate', ctx);

			return {
				data: ctx.output.records[0],
				message: t('core:record.updated'),
			};
		});
	}

	/**
	 * Find a single record by ID
	 * @param id - The record ID to find
	 * @param user - Optional authenticated user
	 */
	async findById(id: any): Promise<any> {
		const context = this.buildContext('findById', { ids: [String(id)] });

		return this.runOperation(context, async ctx => {
			// beforeFindById - can modify input.ids
			await this.executeHooks('beforeFindById', ctx);

			// Use potentially modified id
			const recordId = ctx.input.ids?.[0] || id;

			const result = await this.adapter.findById(recordId);

			if (!result) {
				return null;
			}

			// Filter fields if form schema is available
			let filteredResult = result;
			if (this.formSchema) {
				filteredResult = SchemaValidator.filterFields(this.formSchema, result, ['id', '_id']);
			}

			// afterFindById - populate output.records
			ctx.output.records = [filteredResult];
			await this.executeHooks('afterFindById', ctx);

			return ctx.output.records[0];
		});
	}

	/**
	 * Whether `findById` runs hooks (`beforeFindById`/`afterFindById`), which see one
	 * record at a time: loading many records must then go through them one by one.
	 */
	hasFindHooks(): boolean {
		return Boolean(this.hooks?.beforeFindById?.length || this.hooks?.afterFindById?.length);
	}

	/**
	 * Load records the way `findById` loads one, for many ids at once. Without find hooks
	 * it is one query (`adapter.findByIds`); with them each id goes through `findById`
	 * (a few at a time), since those hooks are written for one record.
	 * @returns `records` in the order of `ids` (missing ids left out), the form's fields as
	 *   `findById` answers them, and `fullRecords`: the stored rows by id when they came
	 *   from the one query (callers that need whole rows then skip a second load)
	 */
	async findManyById(ids: string[]): Promise<{ records: Map<string, any>; fullRecords?: Map<string, any> }> {
		const records = new Map<string, any>();
		if (ids.length === 0) return { records };

		if (!this.hasFindHooks()) {
			const rows = await this.adapter.findByIds(ids);
			const fullRecords = new Map<string, any>();
			const pk = this.adapter.getPrimaryKeyName?.() ?? 'id';
			for (const row of rows) {
				const id = String(row?.[pk] ?? row?.id ?? row?._id);
				fullRecords.set(id, row);
				records.set(
					id,
					this.formSchema ? SchemaValidator.filterFields(this.formSchema, row, ['id', '_id']) : row,
				);
			}
			return { records, fullRecords };
		}

		for (let i = 0; i < ids.length; i += FIND_CONCURRENCY) {
			const chunk = ids.slice(i, i + FIND_CONCURRENCY);
			const found = await Promise.all(
				chunk.map(async id => {
					try {
						return await this.findById(id);
					} catch {
						return null;
					}
				}),
			);
			found.forEach((record, index) => {
				if (record) records.set(chunk[index], record);
			});
		}
		return { records };
	}

	/**
	 * List records with filtering, sorting, and pagination (table operation)
	 * Filters columns based on table schema
	 * @param params - Query parameters
	 * @param user - Optional authenticated user
	 */
	async list(params: QueryParams): Promise<QueryResult> {
		const context = this.buildContext('list', { params });

		return this.runOperation(context, async ctx => {
			// beforeList - can modify input.params
			await this.executeHooks('beforeList', ctx);

			// Use potentially modified params
			const queryParams = ctx.input.params || params;

			// Get data from adapter
			const result = await this.adapter.list(queryParams);

			// Expose adapter and list params on request context for widgets/hooks
			const requestContext = getRequestContext();
			if (requestContext) {
				requestContext.databaseAdapter = this.adapter;
				requestContext.listParams = queryParams;
			}

			// Filter columns if table schema is available
			if (this.tableSchema && result.data.length > 0) {
				result.data = TableValidator.filterColumns(this.tableSchema, result.data);
			}

			// afterList - populate output.records
			ctx.output.records = result.data;
			await this.executeHooks('afterList', ctx);

			return {
				data: ctx.output.records,
				pagination: result.pagination,
			};
		});
	}

	/**
	 * Settle a list query without listing: the resource's `beforeList` hooks run (they may
	 * change or refuse the query, as for `list()`), and the result is exposed as the request
	 * context's `listParams` (with its `databaseAdapter`) for widgets. Used by the widgets
	 * request, which filters like the list but loads no rows.
	 * @returns The query as the hooks left it
	 */
	async prepareList(params: QueryParams): Promise<QueryParams> {
		const context = this.buildContext('list', { params });

		return this.runOperation(context, async ctx => {
			await this.executeHooks('beforeList', ctx);
			const queryParams = ctx.input.params || params;
			const requestContext = getRequestContext();
			if (requestContext) {
				requestContext.databaseAdapter = this.adapter;
				requestContext.listParams = queryParams;
			}
			return queryParams;
		});
	}

	/**
	 * List related records (for hasMany relations)
	 * Same flow as list(): hooks run, listParams/databaseAdapter set on context
	 * @param params - Relation query parameters (parentId, relation, page, perPage, filters, etc.)
	 * @returns Paginated related records
	 */
	async listRelated(params: RelationQueryParams): Promise<QueryResult> {
		const context = this.buildContext('listRelated', { params });

		return this.runOperation(context, async ctx => {
			await this.executeHooks('beforeListRelated', ctx);

			const queryParams = (ctx.input.params || params) as RelationQueryParams;

			const result = await this.adapter.listRelated(queryParams);

			// Expose adapter and list params on request context (same as list)
			const requestContext = getRequestContext();
			if (requestContext) {
				requestContext.databaseAdapter = this.adapter;
				requestContext.listParams = queryParams;
			}

			if (this.tableSchema && result.data.length > 0) {
				result.data = TableValidator.filterColumns(this.tableSchema, result.data);
			}

			ctx.output.records = result.data;
			await this.executeHooks('afterListRelated', ctx);

			return {
				data: ctx.output.records,
				pagination: result.pagination,
			};
		});
	}

	/**
	 * Delete one or more records (table operation)
	 * @param ids - Array of record IDs to delete
	 * @param user - Optional authenticated user
	 */
	async delete(ids: any[]): Promise<DeleteResult> {
		const context = this.buildContext('delete', { ids: ids.map(id => String(id)) });

		return this.runOperation(context, async ctx => {
			// beforeDelete - can prevent deletion by throwing
			await this.executeHooks('beforeDelete', ctx);

			// Delete records using adapter
			const result = await this.adapter.delete(ids);

			// afterDelete - populate output.records with deleted records
			ctx.output.records = result.deleted;
			await this.executeHooks('afterDelete', ctx);

			return {
				deleted: ctx.output.records,
				message: t('core:record.deleted_count', { count: ctx.output.records.length }),
			};
		});
	}

	/**
	 * Run a custom/bulk/header action through the hook pipeline.
	 * Fires beforeAction → handler → afterAction, and onError on failure, so
	 * actions participate in the same lifecycle as CRUD operations (logging, etc.).
	 * @param name - The registered action name
	 * @param handler - The action handler to execute
	 * @param handlerData - Data passed to the handler ({ records, formData })
	 * @returns The handler's result (afterAction hooks may modify ctx.output.action)
	 */
	async runAction<T = any>(
		name: string,
		handler: (data: { records: any[]; formData?: any; [key: string]: any }) => Promise<T> | T,
		handlerData: { records: any[]; formData?: any; [key: string]: any },
	): Promise<T> {
		const records = handlerData.records ?? [];
		const context = this.buildContext(
			'action',
			{
				data: records,
				ids: records
					.map(r => String(r?.[this.adapter.getPrimaryKeyName?.() ?? 'id'] ?? r?.id ?? r?._id ?? ''))
					.filter(Boolean),
			},
			{ action: { name, formData: handlerData.formData } },
		);

		return this.runOperation(context, async ctx => {
			// beforeAction - can inspect/modify records or throw to abort
			await this.executeHooks('beforeAction', ctx);

			// Execute the action handler
			const result = await handler(handlerData);

			// afterAction - expose handler result on the context for hooks (e.g. logging)
			ctx.output.action = result;
			await this.executeHooks('afterAction', ctx);

			return result;
		});
	}

	/**
	 * Set or update the form schema
	 */
	setFormSchema(schema: SerializedForm): this {
		this._formSchema = schema;
		this.formSchemaSource = undefined;
		return this;
	}

	/**
	 * Set or update the table schema
	 */
	setTableSchema(schema: SerializedTable): this {
		this._tableSchema = schema;
		this.tableSchemaSource = undefined;
		return this;
	}

	/**
	 * Get the underlying data adapter
	 */
	getAdapter(): DataAdapter {
		return this.adapter;
	}

	/**
	 * Get the form schema
	 */
	getFormSchema(): SerializedForm {
		return this.formSchema;
	}

	/**
	 * Get the table schema
	 */
	getTableSchema(): SerializedTable {
		return this.tableSchema;
	}
}
