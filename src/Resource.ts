import { SerializedForm } from './formbuilder/types';
import { SerializedTable } from './tablebuilder/types';
import { AdapterReadOptions, DataAdapter } from './adapters/database/DataAdapter';
import { SchemaValidator } from './validators/SchemaValidator';
import { withoutPath } from './utils/readPath';
import { hiddenColumns, TableValidator } from './validators/TableValidator';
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
	ReadEvent,
	ReadOperation,
	RevealEvent,
	ResourceHandlers,
	ScopeEvent,
	ScopeOperation,
	ResourceHandlerContext,
	ValidationError,
} from './resource/types';
import { formatValidationMessage } from './validation/messages';
import { recordKeyOf } from './panel/rowKey';
import { fieldLabel } from './utils/formSchemaTraversal';
import type { BaseResource } from './BaseResource';
import type { RequestContext } from './RequestContext';
import { getRequestContext } from './RequestContextStorage';
import { t } from './i18n/serverT';
import { getLogger } from './http/logger';
import { ForbiddenError, NotFoundError, isHttpError } from './http/HttpError';
import type { EntityManager } from '@mikro-orm/core';

/** How many records `findManyById` loads at once through the find hooks. */
const FIND_CONCURRENCY = 20;

/**
 * A database permission error: PostgreSQL `42501` (insufficient_privilege, also raised by a
 * trigger that guards an append-only table), MySQL/MariaDB `1142` (ER_TABLEACCESS_DENIED).
 */
function isPermissionError(error: unknown, depth = 0): boolean {
	if (!error || typeof error !== 'object' || depth > 3) return false;
	const e = error as Record<string, unknown>;
	if (e.code === '42501' || e.sqlState === '42501') return true;
	if (e.errno === 1142 || e.code === 'ER_TABLEACCESS_DENIED_ERROR') return true;
	return isPermissionError(e.cause, depth + 1) || isPermissionError(e.previous, depth + 1);
}

/** A write's error as the client gets it: a database permission error is a 403 `read_only`. */
function permissionError(error: unknown): unknown {
	if (isHttpError(error) || !isPermissionError(error)) return error;
	return new ForbiddenError(t('core:record.read_only'), { code: 'read_only', cause: error });
}

type Where = Record<string | symbol, any>;

/**
 * Refuse a scope that would widen the read: it must be a where object, and no value in it
 * may be `undefined` (`{ tenant: user.tenantId }` for a user without one would otherwise
 * drop the condition and match every row).
 */
function assertScope(scope: unknown, origin: string, path = '', depth = 0): void {
	if (!isPlainObject(scope)) {
		throw new Error(`[kratosjs] ${origin} must be a where object or undefined, not ${String(scope)}.`);
	}
	if (depth > 8) return;
	for (const key of Reflect.ownKeys(scope)) {
		const value = (scope as any)[key];
		const at = path ? `${path}.${String(key)}` : String(key);
		if (value === undefined) {
			throw new Error(`[kratosjs] ${origin} has "${at}" undefined: it would match every row.`);
		}
		const nested = Array.isArray(value) ? value : [value];
		for (const item of nested) if (isPlainObject(item)) assertScope(item, origin, at, depth + 1);
	}
}

/** A plain object (not an array, a Date, an ObjectId or an entity). */
function isPlainObject(value: unknown): value is Where {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

/**
 * Two scopes ANDed. An empty part (`{}`) matches nothing, so the result is `{}` then (inside
 * an `$and` MikroORM would read it as "everything").
 */
function andScopes(a: Where | undefined, b: Where | undefined): Where | undefined {
	if (a === undefined) return b;
	if (b === undefined) return a;
	if (Reflect.ownKeys(a).length === 0 || Reflect.ownKeys(b).length === 0) return {};
	return { $and: [a, b] };
}

/** The query with a scope ANDed into its `scope` (the client never sets it). */
function withScope<T extends QueryParams>(params: T, scope: Where | undefined): T {
	if (scope === undefined) return params;
	return { ...params, scope: andScopes(params.scope, scope) };
}

/** The read options carrying a scope, if any. */
const scoped = (scope: Where | undefined) => (scope !== undefined ? { scope } : undefined);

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
	private maskedNames?: () => Iterable<string>;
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
		this.maskedNames = config.maskedNames;
	}

	/** The stored values of the masked fields an update leaves out (a form never sends them back). */
	private unsentMasked(sent: Record<string, any>, stored: any): Record<string, any> | undefined {
		if (!stored || !this.maskedNames) return undefined;
		const names = [...this.maskedNames()].filter(name => !(name in (sent ?? {})) && stored[name] !== undefined);
		return names.length > 0 ? Object.fromEntries(names.map(name => [name, stored[name]])) : undefined;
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
	private async executeHooks(
		event: Exclude<keyof ResourceHooks, 'onRead' | 'onReveal' | 'scope'>,
		context: HookContext,
	): Promise<void> {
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

	/** The resource's own write handlers (`static handlers`), if any. */
	private get handlers(): ResourceHandlers | undefined {
		return (this.resourceClass as { handlers?: ResourceHandlers } | undefined)?.handlers;
	}

	/** Refuse a write on a read-only resource (`static readOnly = true`), even when called directly. */
	private assertWritable(): void {
		if ((this.resourceClass as { readOnly?: boolean } | undefined)?.readOnly === true) {
			throw new ForbiddenError(t('core:record.read_only'), { code: 'read_only' });
		}
	}

	/**
	 * Run an app write handler inside `em.transactional()`: its writes commit together when it
	 * returns and roll back when it throws.
	 */
	private async runHandler<A extends object, T>(
		handler: (args: ResourceHandlerContext & A) => T | Promise<T>,
		args: A,
	): Promise<T> {
		const requestContext = this.getContext();
		const em = (requestContext?.em ?? (this.adapter as any).getEm?.()) as EntityManager | undefined;
		if (!em || typeof em.transactional !== 'function') {
			throw new Error('[kratosjs] Resource handlers need a MikroORM entity manager (the panel ORM).');
		}
		return em.transactional(
			async tx =>
				await handler({
					...args,
					em: tx,
					user: requestContext?.user,
					request: requestContext?.request,
					context: requestContext,
					resourceClass: this.resourceClass,
				}),
		);
	}

	/** The key of a record a create handler returned (an entity or a plain object). */
	private keyOf(record: any): unknown {
		if (record === null || typeof record !== 'object') return record ?? undefined;
		return recordKeyOf(this.adapter, record);
	}

	/** Submitted values as the columns hold them (`""` in a number's field is no number). */
	private asStored(data: any, operation: 'create' | 'update'): any {
		return data && typeof data === 'object' ? (this.adapter.toColumnValues?.(data, operation) ?? data) : data;
	}

	/** A failed write as the client gets it, with the field's label of the form. */
	private writeError(error: unknown, operation: 'save' | 'delete', saved?: Record<string, any>): unknown {
		const known = permissionError(error);
		const explained = isHttpError(known) ? known : (this.adapter.explainError?.(known, operation, saved) ?? known);
		if (!(explained instanceof ValidationError) || !explained.field || !explained.messageKey) return explained;
		const label = this.formSchema && fieldLabel(this.formSchema, explained.field);
		if (!label || explained.params?.label !== explained.field) return explained;
		const params = { ...explained.params, label };
		const { field, rule, messageKey } = explained;
		return new ValidationError({
			message: formatValidationMessage(messageKey, params),
			field,
			rule,
			messageKey,
			params,
			cause: (explained as { cause?: unknown }).cause,
		});
	}

	/** Whether the resource has `scope` hooks. */
	hasScope(): boolean {
		return Boolean(this.hooks?.scope?.length);
	}

	/**
	 * The resource's row scope for an operation: the `scope` hooks' where objects ANDed
	 * (undefined without hooks, or when every hook answers undefined). A hook answering
	 * something other than a where object, or one with an `undefined` value, throws.
	 * @param operation - The read (or the write's record load) the scope is for
	 */
	async resolveScope(operation: ScopeOperation): Promise<Where | undefined> {
		const handlers = this.hooks?.scope;
		if (!handlers?.length) return undefined;
		const requestContext = this.getContext();
		const event: ScopeEvent = {
			operation,
			resourceClass: this.resourceClass,
			user: requestContext?.user,
			request: requestContext?.request,
			ip: requestContext?.ip,
			context: requestContext,
		};
		Object.defineProperty(event, 'em', {
			enumerable: false,
			configurable: true,
			get: () => requestContext?.em ?? (this.adapter as any).getEm?.(),
		});
		let scope: Where | undefined;
		for (const handler of handlers) {
			const where = await handler(event);
			if (where === undefined) continue;
			assertScope(where, `The scope hook of "${this.resourceClass?.getSlug?.() ?? 'resource'}"`);
			scope = andScopes(scope, where);
		}
		return scope;
	}

	/** The operation's scope: the `scope` hooks' and the hook-set `ctx.scope`, ANDed. */
	private async operationScope(operation: ScopeOperation, ctx: HookContext): Promise<Where | undefined> {
		if (ctx.scope !== undefined) assertScope(ctx.scope, 'ctx.scope');
		return andScopes(await this.resolveScope(operation), ctx.scope);
	}

	/**
	 * Run the `onRead` hooks: rows of this resource were read for a client and are about to
	 * be sent. The controllers call it once per request, after the panel's `dataFilter`. An
	 * error (a refusal) propagates and the request answers with it.
	 * @param operation - Which read: list, view, search, export or relation
	 * @param records - The rows that are sent
	 */
	async runOnRead(operation: ReadOperation, records: any[]): Promise<void> {
		const handlers = this.hooks?.onRead;
		if (!handlers?.length) return;
		const requestContext = this.getContext();
		const event: ReadEvent = {
			operation,
			records,
			resourceClass: this.resourceClass,
			user: requestContext?.user,
			request: requestContext?.request,
			ip: requestContext?.ip,
			context: requestContext,
		};
		Object.defineProperty(event, 'em', {
			enumerable: false,
			configurable: true,
			get: () => requestContext?.em ?? (this.adapter as any).getEm?.(),
		});
		for (const handler of handlers) {
			await handler(event);
		}
	}

	/**
	 * Run the `onReveal` hooks: the user is about to be shown the value of a masked field. An
	 * error (a refusal, an audit that could not be written) propagates: nothing is revealed.
	 */
	async runOnReveal(field: string, record: any, recordId: string, formData: Record<string, any> = {}): Promise<void> {
		const requestContext = this.getContext();
		const event: RevealEvent = {
			field,
			record,
			recordId,
			formData,
			resourceClass: this.resourceClass,
			user: requestContext?.user,
			request: requestContext?.request,
			ip: requestContext?.ip,
			context: requestContext,
		};
		Object.defineProperty(event, 'em', {
			enumerable: false,
			configurable: true,
			get: () => requestContext?.em ?? (this.adapter as any).getEm?.(),
		});
		for (const handler of this.hooks?.onReveal ?? []) {
			await handler(event);
		}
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
			this.assertWritable();
			// Validate with form schema if available, wrapped in validate hooks
			if (this.formSchema) {
				await this.executeHooks('beforeValidate', ctx);
				const validated = SchemaValidator.validateCreate(
					this.formSchema,
					ctx.input.data?.[0] ?? data,
					options.assign,
				);
				ctx.input.data = [{ ...this.asStored(validated, 'create'), ...(options.assign ?? {}) }];
				await this.executeHooks('afterValidate', ctx);
			} else if (options.assign) {
				ctx.input.data = [{ ...(ctx.input.data?.[0] ?? data), ...options.assign }];
			}

			// beforeCreate - sees validated data, can modify input.data
			await this.executeHooks('beforeCreate', ctx);

			// Save: the app's handler (in a transaction) or the adapter
			const toSave = ctx.input.data?.[0] ?? data;
			let result: any;
			try {
				if (this.handlers?.create) {
					const created = await this.runHandler(this.handlers.create, { data: toSave });
					const key = this.keyOf(created);
					if (key === undefined || key === null) {
						throw new Error(
							'[kratosjs] handlers.create must return the created record (with its primary key).',
						);
					}
					result = (await this.adapter.findById(key, { refresh: true })) ?? created;
				} else {
					result = await this.adapter.create(toSave);
				}
			} catch (error) {
				throw this.writeError(error, 'save', this.handlers?.create ? undefined : toSave);
			}

			// afterCreate sees the stored row (every property); the answer is cut down to the
			// form's fields by the caller (formFields), after the panel's dataFilter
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
			this.assertWritable();
			// Fetch previous record for hooks; with a resource scope, a record outside it is not found
			const scope = await this.resolveScope('update');
			const previousRecord = await this.adapter.findById(id, scoped(scope));
			if (scope !== undefined && !previousRecord) {
				throw new NotFoundError(t('core:record.not_found'), { code: 'record_not_found' });
			}
			ctx.output.previous = previousRecord ? [previousRecord] : [];

			// Validate with form or table schema, wrapped in validate hooks
			if (this.formSchema || this.tableSchema) {
				await this.executeHooks('beforeValidate', ctx);
				const toValidate = ctx.input.data?.[0] ?? data;
				let validated: any;
				if (this.formSchema) {
					validated = SchemaValidator.validateUpdate(
						this.formSchema,
						toValidate,
						previousRecord,
						this.unsentMasked(toValidate, previousRecord),
					);
				} else {
					// For table updates, ensure only editable columns are updated
					validated = TableValidator.validateEditableColumns(this.tableSchema!, toValidate);
					TableValidator.validateColumnValues(this.tableSchema!, validated);
				}
				ctx.input.data = [this.asStored(validated, 'update')];
				await this.executeHooks('afterValidate', ctx);
			}

			// beforeUpdate - sees validated data, can modify input.data
			await this.executeHooks('beforeUpdate', ctx);

			// Save: the app's handler (in a transaction, then the stored row read again) or the adapter
			const toSave = ctx.input.data?.[0] ?? data;
			let result: any;
			try {
				if (this.handlers?.update) {
					await this.runHandler(this.handlers.update, {
						id: String(id),
						data: toSave,
						previous: previousRecord,
					});
					result = await this.adapter.findById(id, { refresh: true });
					if (!result) throw new NotFoundError(t('core:record.not_found'), { code: 'record_not_found' });
				} else {
					result = await this.adapter.update(id, toSave);
				}
			} catch (error) {
				throw this.writeError(error, 'save', this.handlers?.update ? undefined : toSave);
			}

			// afterUpdate sees the stored row and the changed form fields
			ctx.output.records = [result];
			if (this.formSchema && previousRecord) {
				ctx.output.changes = diffFormFields(
					SchemaValidator.filterFields(this.formSchema, previousRecord),
					SchemaValidator.filterFields(this.formSchema, result),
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
	 * @param options - `populate`: relations to load with it, as a list does
	 */
	async findById(id: any, options: Pick<AdapterReadOptions, 'populate'> = {}): Promise<any> {
		return this.findOne(id, await this.resolveScope('findById'), options);
	}

	/** `findById` with the resource's scope already resolved (findManyById resolves it once). */
	private async findOne(
		id: any,
		resourceScope: Where | undefined,
		options: Pick<AdapterReadOptions, 'populate'> = {},
	): Promise<any> {
		const context = this.buildContext('findById', { ids: [String(id)] });

		return this.runOperation(context, async ctx => {
			// beforeFindById - can modify input.ids
			await this.executeHooks('beforeFindById', ctx);

			// Use potentially modified id
			const recordId = ctx.input.ids?.[0] || id;

			// The resource's scope and the hook's ctx.scope
			if (ctx.scope !== undefined) assertScope(ctx.scope, 'ctx.scope');
			const result = await this.adapter.findById(recordId, {
				...scoped(andScopes(resourceScope, ctx.scope)),
				...options,
			});

			if (!result) {
				return null;
			}

			// afterFindById sees the stored row (every property); the answer is cut down to
			// the form's fields by the caller (formFields), after the panel's dataFilter
			ctx.output.records = [result];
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
	 * @returns `records` in the order of `ids` (missing ids left out), as `findById` answers
	 *   them (the stored rows after the find hooks), and `fullRecords`: the stored rows by id
	 *   when they came from the one query (callers that need whole rows then skip a second load)
	 */
	async findManyById(ids: string[]): Promise<{ records: Map<string, any>; fullRecords?: Map<string, any> }> {
		const records = new Map<string, any>();
		if (ids.length === 0) return { records };
		const resourceScope = await this.resolveScope('findById');

		if (!this.hasFindHooks()) {
			const rows = await this.adapter.findByIds(ids, scoped(resourceScope));
			const fullRecords = new Map<string, any>();
			for (const row of rows) {
				const id = String(this.keyOf(row));
				fullRecords.set(id, row);
				records.set(id, row);
			}
			return { records, fullRecords };
		}

		for (let i = 0; i < ids.length; i += FIND_CONCURRENCY) {
			const chunk = ids.slice(i, i + FIND_CONCURRENCY);
			// Only a missing record (null, a hook hiding it, or a 404 from a hook) is left out: a
			// hook's refusal (a 403, a 429) or a failing database fails the whole load
			const found = await Promise.all(
				chunk.map(id =>
					this.findOne(id, resourceScope).catch(error => {
						if (isHttpError(error) && error.status === 404) return null;
						throw error;
					}),
				),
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

			// Use potentially modified params, with the resource's scope and the hooks' ctx.scope
			const queryParams = withScope(ctx.input.params || params, await this.operationScope('list', ctx));

			// Get data from adapter
			const result = await this.adapter.list(queryParams);

			// Expose adapter and list params on request context for widgets/hooks
			const requestContext = getRequestContext();
			if (requestContext) {
				requestContext.databaseAdapter = this.adapter;
				requestContext.listParams = queryParams;
			}

			// afterList sees the rows as loaded; the answer is cut down to the table's columns by
			// the caller (tableColumns), after the panel's dataFilter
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
			const queryParams = withScope(ctx.input.params || params, await this.operationScope('list', ctx));
			const requestContext = getRequestContext();
			if (requestContext) {
				requestContext.databaseAdapter = this.adapter;
				requestContext.listParams = queryParams;
			}
			return queryParams;
		});
	}

	/**
	 * List related records (for hasMany relations). The related resource's list hooks run
	 * too (an app scopes and meters its rows there), with `ctx.operation = 'listRelated'`:
	 * `beforeList` → `beforeListRelated` → adapter → `afterList` → `afterListRelated`. A
	 * hook's `ctx.scope` is ANDed in; the relation's parent cannot be removed by a hook.
	 * @param params - Relation query parameters (parentId, relation, page, perPage, filters, etc.)
	 * @returns Paginated related records
	 */
	async listRelated(params: RelationQueryParams): Promise<QueryResult> {
		const context = this.buildContext('listRelated', { params });

		return this.runOperation(context, async ctx => {
			await this.executeHooks('beforeList', ctx);
			await this.executeHooks('beforeListRelated', ctx);

			// The parent and the relation are the server's: a hook replacing the query keeps them
			const queryParams = withScope(
				{
					...((ctx.input.params || params) as RelationQueryParams),
					parentId: params.parentId,
					parentValue: params.parentValue,
					relation: params.relation,
				},
				await this.operationScope('listRelated', ctx),
			);

			const result = await this.adapter.listRelated(queryParams);

			// Expose adapter and list params on request context (same as list)
			const requestContext = getRequestContext();
			if (requestContext) {
				requestContext.databaseAdapter = this.adapter;
				requestContext.listParams = queryParams;
			}

			ctx.output.records = result.data;
			await this.executeHooks('afterList', ctx);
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
			this.assertWritable();

			// With a resource scope every record must be inside it (else none is deleted)
			const scope = await this.resolveScope('delete');
			if (scope !== undefined) {
				const unique = [...new Set(ids.map(id => String(id)))];
				const inScope = await this.adapter.findByIds(unique, { scope });
				if (inScope.length < unique.length) {
					throw new NotFoundError(t('core:record.not_found'), { code: 'record_not_found' });
				}
			}

			// beforeDelete - can prevent deletion by throwing
			await this.executeHooks('beforeDelete', ctx);

			// Delete: the app's handler (in a transaction) or the adapter
			let result: { deleted: any[] };
			try {
				if (this.handlers?.delete) {
					const answer: any = await this.runHandler(this.handlers.delete, { ids: ctx.input.ids ?? [] });
					result = Array.isArray(answer?.deleted) ? answer : { deleted: ctx.input.ids ?? [] };
				} else {
					result = await this.adapter.delete(ids);
				}
			} catch (error) {
				throw this.writeError(error, 'delete');
			}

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
				ids: records.map(r => String(this.keyOf(r) ?? '')).filter(Boolean),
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
	 * A record as the form shows it: the form's fields plus `id`/`_id` (every property when
	 * there is no form schema). The operations return stored rows (hooks and the panel's
	 * `dataFilter` see every property); answers are cut down with this just before they leave.
	 */
	formFields<T = any>(record: T): T {
		if (record == null || !this.formSchema) return record;
		return SchemaValidator.filterFields(this.formSchema, record, ['id', '_id']);
	}

	/**
	 * Rows as the user's table shows them: its columns, `extraFields` and `id`/`_id`. The list
	 * operations return rows as loaded; answers are cut down with this just before they leave.
	 * A column that `visible` (the table after the panel's filter hook) lacks is not in them, also
	 * when `extraFields` names it.
	 */
	tableColumns(
		rows: any[],
		visible: SerializedTable | undefined = this.tableSchema,
		hiddenNames: string[] = hiddenColumns(this.tableSchema, visible),
	): any[] {
		if (!this.tableSchema || !visible || rows.length === 0) return rows;
		const hidden = new Set(hiddenNames);
		const extraFields = visible.extraFields?.filter(name => !hidden.has(name));
		// A relation is sent as loaded (`populate()`): without what the hidden columns show of it
		const paths = [...hidden].filter(name => name.includes('.')).map(name => name.split('.'));
		const sent = TableValidator.filterColumns({ ...visible, extraFields }, rows);
		return paths.length === 0 ? sent : sent.map(row => paths.reduce(withoutPath, row));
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
