import { SerializedForm } from '../formbuilder/types';
import { SerializedTable, PopulateOption, GroupingConfig, SearchMode } from '../tablebuilder/types';
import type { QueryBuilderRule } from '../tablebuilder/table/filters/QueryBuilderFilter';
import { DataAdapter } from '../adapters/database/DataAdapter';
import type { BaseResource } from '../BaseResource';
import { RequestContext } from '../RequestContext';
import type { KratosRequest } from '../http/types';
import type { EntityManager } from '@mikro-orm/core';

/**
 * Configuration for creating a Resource
 */
export interface ResourceConfig {
	adapter: DataAdapter;
	/** The form schema, or a function that builds it when it is first needed */
	formSchema: SerializedForm | (() => SerializedForm);
	/** The table schema, or a function that builds it when it is first needed */
	tableSchema: SerializedTable | (() => SerializedTable);
	hooks?: ResourceHooks;
	resourceClass: typeof BaseResource;
	/**
	 * The names of the fields shown masked. An update that leaves one out keeps its value, and
	 * the other fields' rule conditions still read it.
	 */
	maskedNames?: () => Iterable<string>;
}

/** Structured initializer for a {@link ValidationError}. */
export interface ValidationErrorInit {
	/** Default English message (for `Error.message`, logs, and non-i18n consumers). */
	message: string;
	field?: string;
	rule?: string;
	/** i18n key (e.g. `validation.required`) so the client can render it in the active locale. */
	messageKey?: string;
	/** Interpolation params for `messageKey` (e.g. `{ label, param }`). */
	params?: Record<string, unknown>;
	/** The error behind it (the database's), for the app's own logs. */
	cause?: unknown;
}

/**
 * Custom validation error.
 *
 * Carries a rendered English `message` (for logs / `toThrow` matchers) plus the
 * structured `messageKey` + `params`, so the HTTP layer can hand the client what
 * it needs to render the message in the active locale. Accepts either the legacy
 * positional form or a structured init object.
 */
export class ValidationError extends Error {
	public field?: string;
	public rule?: string;
	public messageKey?: string;
	public params?: Record<string, unknown>;

	constructor(init: string | ValidationErrorInit, field?: string, rule?: string) {
		const opts: ValidationErrorInit = typeof init === 'string' ? { message: init, field, rule } : init;
		super(opts.message);
		if (opts.cause !== undefined) (this as { cause?: unknown }).cause = opts.cause;
		this.name = 'ValidationError';
		this.field = opts.field;
		this.rule = opts.rule;
		this.messageKey = opts.messageKey;
		this.params = opts.params;
	}
}

export type { SearchMode };

/**
 * Parameters for list/query operations
 */
export interface QueryParams {
	page?: number;
	perPage?: number;
	search?: string;
	/** The fields `search` looks in (default: the resource's searchable columns) */
	searchFields?: string[];
	/**
	 * How `search` matches each field (`TextColumn.searchable({ mode })`): `'contains'` (the
	 * default), `'prefix'` or `'exact'` (the whole search text equals the value)
	 */
	searchModes?: Record<string, SearchMode>;
	sort?: string;
	sortDirection?: 'asc' | 'desc';
	filters?: Record<string, any>;
	queryBuilders?: Record<string, QueryBuilderRule[]>;
	populate?: PopulateOption[];
	/**
	 * The record fields the caller uses (a table's columns and `extraFields`). The adapter
	 * may load only these, the key and the populated relations; an adapter may ignore it.
	 * The MikroORM adapter loads everything when one of them is computed (`persist: false`,
	 * a formula or an embeddable), and never loads a `lazy` property this way.
	 */
	select?: string[];
	/**
	 * Skip the total count (tables with `simplePagination()`, global search): the adapter
	 * reads one row more than the page to set `hasNext`; `pagination.total` is then the
	 * records up to this page and `pagination.counted` is false
	 */
	skipCount?: boolean;
	/** Grouping configuration for aggregated queries */
	grouping?: GroupingConfig;
	/**
	 * A MikroORM filter ANDed into the query (and its count). Server-side only: set by the
	 * resource from a hook's `ctx.scope`; a client's list query never carries it.
	 */
	scope?: Record<string | symbol, any>;
}

/**
 * Parameters for querying related records
 */
export interface RelationQueryParams extends QueryParams {
	/** The ID of the parent record */
	parentId: any;
	/**
	 * What the related records hold in `relation.foreignKey` for this parent, when that is not its
	 * id (the relation's `localKey` is another property). `null`: the parent has no such value, and
	 * so no related records.
	 */
	parentValue?: unknown;
	/** The relation configuration */
	relation: SerializedRelation;
}

export type { QueryBuilderRule };

/**
 * Standard pagination metadata
 */
export interface PaginationMeta {
	/** Current page number (1-indexed) */
	page: number;
	/** Number of items per page */
	limit: number;
	/** Total number of items across all pages */
	total: number;
	/** Total number of pages */
	pages: number;
	/** Whether there's a next page */
	hasNext: boolean;
	/** Whether there's a previous page */
	hasPrev: boolean;
	/**
	 * `false` when the list was not counted (`skipCount`, a table with `simplePagination()`):
	 * `total` is then the records up to this page and `pages` this page (+1 when `hasNext`)
	 */
	counted?: boolean;
}

/**
 * Result structure for list operations
 */
export interface QueryResult {
	data: any[];
	pagination: PaginationMeta;
	/**
	 * Set by the panel's list answers when its `dataFilter` hook removed rows from the page:
	 * `pagination.total` is then the stored count, more than the rows the user may see.
	 */
	totalIsApproximate?: boolean;
	/**
	 * Set by the list answer of a table with `requireSearch()` while no search is given: no
	 * rows were read.
	 */
	needsSearch?: boolean;
}

/**
 * Result for create operation
 */
export interface CreateResult {
	data: any;
	message?: string;
}

/**
 * Result for update operation
 */
export interface UpdateResult {
	data: any;
	message?: string;
}

/**
 * Result for delete operation
 */
export interface DeleteResult {
	deleted: any[];
	message?: string;
}

/**
 * Relation types
 */
export type RelationType = 'hasMany';

/**
 * Configuration for defining a relation
 */
export interface RelationConfig {
	name: string;
	resource: any; // ResourceClass

	// Optional overrides
	label?: string;
	pluralLabel?: string;
	icon?: string;

	// Optional grouping for UI (e.g., group followers/following)
	group?: {
		key: string;
		label: string;
		icon?: string;
	};

	// Relation keys
	localKey: string; // the parent's property the foreign key holds, e.g. '_id' or 'code' on User
	foreignKey: string; // e.g., 'userId' on Post
	relatedKey?: string; // e.g., '_id' on Post (optional, defaults to '_id')

	/**
	 * Only show the related records here: no Add, no edit or delete buttons, no editable cells, and
	 * the server refuses to add one through this relation. What a user may do in the related
	 * resource itself stays as it is.
	 */
	readOnly?: boolean;
	/** `false`: the related table's header actions are not shown here. */
	headerActions?: boolean;
	/** The tab of the related table it opens on, by its key; `null` for "All" (default: the table's own) */
	tab?: string | null;
}

/**
 * Serialized relation for API responses
 */
export interface SerializedRelation {
	name: string;
	type: RelationType;
	resourceSlug: string;
	resourceApiUrl?: string; // Full API URL for the related resource (e.g., 'http://localhost:3001/kratosjs/api/users')
	label: string;
	pluralLabel: string;
	icon?: string;

	// Optional grouping metadata
	groupKey?: string;
	groupLabel?: string;
	groupIcon?: string;

	// Keys for querying
	localKey: string;
	foreignKey: string;
	relatedKey: string;

	readOnly?: boolean;
	headerActions?: boolean;
	tab?: string | null;
}

/**
 * Hook context with structured input/output sections
 */
export interface HookContext {
	/** The resource class being operated on */
	resourceClass: typeof BaseResource;
	/** The data adapter instance */
	adapter: DataAdapter;
	/** The current operation type */
	operation: 'create' | 'update' | 'delete' | 'list' | 'listRelated' | 'findById' | 'action';

	/**
	 * Input section - data coming into the operation
	 * Hooks can modify these values in before* hooks
	 */
	input: {
		/** Payload data for create/update (always array for consistency) */
		data?: any[];
		/** Target record IDs for update/delete/findById (always array) */
		ids?: string[];
		/** Query parameters for list operations */
		params?: QueryParams;
	};

	/**
	 * Output section - results after operation
	 * Populated in after* hooks, can be modified
	 */
	output: {
		/** Resulting records (created, updated, found, or listed) */
		records: any[];
		/** Previous state of records (for update operations): the stored rows, every property */
		previous?: any[];
		/**
		 * For update: the form fields whose value changed, `{ field: { from, to } }`
		 * (set before `afterUpdate`). Fields outside the form are not compared.
		 */
		changes?: Record<string, { from: unknown; to: unknown }>;
		/** Result returned by a custom action handler (for the 'action' operation) */
		action?: any;
	};

	/**
	 * Authenticated user (if available)
	 * Set automatically when operations are called from route handlers
	 */
	user?: any;

	/** The framework-neutral request, when the operation runs inside one (native request at `request.raw`). */
	request?: KratosRequest;

	/** The client address (`req.ip`, honouring `panel.http({ trustProxy })`), when inside a request. */
	ip?: string;

	/** The request's entity manager (a fork per request); use it for extra queries and writes in hooks. */
	em?: EntityManager;

	/**
	 * A filter for this one operation: a MikroORM where object that a `beforeList` or
	 * `beforeFindById` hook sets and the panel ANDs into that operation's read (a list and its
	 * count, or one `findById`). The client cannot address it. To scope a resource's rows
	 * (tenancy, ownership) use the `scope` hook instead: it covers every read and the writes'
	 * record loads at once. An empty object `{}` matches nothing, a value `undefined` inside it
	 * throws; leave `ctx.scope` itself `undefined` for no filter.
	 */
	scope?: Record<string | symbol, any>;

	/**
	 * Custom action metadata (optional, set when running a custom/bulk/header action)
	 * Populated for the 'action' operation so beforeAction/afterAction hooks can
	 * inspect which action ran and its submitted form payload.
	 */
	action?: {
		/** The registered action name being executed */
		name: string;
		/** Form data submitted with the action (if any) */
		formData?: any;
	};

	/**
	 * Error object (optional, set when onError hooks are called)
	 */
	error?: any;

	/**
	 * Request context (if available)
	 * Contains user, query, body, headers, resolveMediaUrl helper, etc.
	 */
	context?: RequestContext;
}

/**
 * Hook handler function type
 * Can modify context.input (before*) or context.output (after*)
 */
export type HookHandler = (ctx: HookContext) => Promise<void> | void;

/** What every resource handler gets besides its operation's data. */
export interface ResourceHandlerContext {
	/**
	 * An entity manager inside `em.transactional()`: the handler's writes (and the locks it
	 * takes) commit together when it returns, and roll back when it throws.
	 */
	em: EntityManager;
	/** The authenticated user, when inside a request */
	user?: any;
	/** The framework-neutral request */
	request?: KratosRequest;
	/** The request context */
	context?: RequestContext;
	/** The resource class */
	resourceClass: typeof BaseResource;
}

/**
 * The app's own writes for a resource (Gamnoid #25): `static handlers = { create, update,
 * delete }` on a resource replaces the adapter's write for that operation. Validation and the
 * hooks still run around the handler; it gets the validated data and an entity manager
 * inside a transaction. After it returns the panel reads the stored row again (by the key the
 * create handler returns, by the id for update) for the hooks and the answer.
 */
export interface ResourceHandlers {
	/** Create a record from validated data; return the created record (an entity or an object with its key). */
	create?: (args: ResourceHandlerContext & { data: Record<string, any> }) => Promise<any> | any;
	/** Update the record `id` with validated data (`previous` is the stored row before it). */
	update?: (
		args: ResourceHandlerContext & { id: string; data: Record<string, any>; previous: any | null },
	) => Promise<unknown> | unknown;
	/** Delete the records `ids` (the ones the user may delete). */
	delete?: (args: ResourceHandlerContext & { ids: string[] }) => Promise<unknown> | unknown;
}

/** The operation a `scope` hook is asked for. */
export type ScopeOperation = 'list' | 'listRelated' | 'findById' | 'update' | 'delete';

/** What a `scope` hook is told. */
export interface ScopeEvent {
	/**
	 * Which read (or write's record load): `'list'` (lists, their count, global search,
	 * export, widgets), `'listRelated'` (this resource as a parent's relation), `'findById'`
	 * (a record view, the records of actions, bulk delete and exports by id, a relation's
	 * parent), `'update'` / `'delete'` (the records a write may touch)
	 */
	operation: ScopeOperation;
	/** The resource class */
	resourceClass: typeof BaseResource;
	/** The authenticated user, when inside a request */
	user?: any;
	/** The framework-neutral request */
	request?: KratosRequest;
	/** The client address */
	ip?: string;
	/** The request's entity manager */
	em?: EntityManager;
	/** The request context */
	context?: RequestContext;
}

/**
 * A `scope` hook: the rows of the resource this user may reach, as a MikroORM where object
 * (`{ tenant: user.tenantId }`), ANDed into every read the panel makes of the resource (and
 * into the record loads of update and delete). Return `undefined` for no restriction. An
 * empty object `{}` matches nothing; a value `undefined` inside the object (a user without
 * `tenantId`) throws instead of widening the read. Several hooks are ANDed.
 */
export type ScopeHandler = (
	event: ScopeEvent,
) => Record<string | symbol, any> | undefined | Promise<Record<string | symbol, any> | undefined>;

/** The read an `onRead` hook is told about. */
export type ReadOperation = 'list' | 'view' | 'search' | 'export' | 'relation';

/**
 * The event of an `onRead` hook: rows of the resource were read for a client and are about
 * to be sent (after the panel's `dataFilter`, before the answer is cut down to the form's
 * fields or the table's columns).
 */
export interface ReadEvent {
	/**
	 * `'list'` (`POST /:resource/list`), `'view'` (`GET /:resource/:id`), `'search'` (global
	 * search), `'export'` (an export), `'relation'` (this resource listed as a relation)
	 */
	operation: ReadOperation;
	/** The rows that are sent (stored rows: every property loaded) */
	records: any[];
	/** The resource class */
	resourceClass: typeof BaseResource;
	/** The authenticated user, when inside a request */
	user?: any;
	/** The framework-neutral request */
	request?: KratosRequest;
	/** The client address */
	ip?: string;
	/** The request's entity manager */
	em?: EntityManager;
	/** The request context */
	context?: RequestContext;
}

/**
 * An `onRead` handler. Throw (for example a `TooManyRequestsError`) to refuse the read: the
 * request then answers with that error and no rows.
 */
export type ReadHookHandler = (event: ReadEvent) => Promise<void> | void;

/** The event of an `onReveal` hook: a user is about to be shown the value behind a mask. */
export interface RevealEvent {
	/** The masked property (`static maskedFields`) */
	field: string;
	/** The record as stored (every property) */
	record: any;
	/** The record's stored key */
	recordId: string;
	/** What the user filled in (`reveal: { form }`), validated: the form's fields only. `{}` without a form. */
	formData: Record<string, any>;
	/** The resource class */
	resourceClass: typeof BaseResource;
	/** The signed-in user who asked */
	user: any;
	/** The framework-neutral request */
	request?: KratosRequest;
	/** The client address */
	ip?: string;
	/** The request's entity manager */
	em?: EntityManager;
	/** The request context */
	context?: RequestContext;
}

/** An `onReveal` handler. The value is sent only after it finished; throw to refuse the reveal. */
export type RevealHookHandler = (event: RevealEvent) => Promise<void> | void;

/**
 * Resource hooks configuration
 */
export interface ResourceHooks {
	beforeCreate?: HookHandler[];
	afterCreate?: HookHandler[];
	beforeUpdate?: HookHandler[];
	afterUpdate?: HookHandler[];
	beforeDelete?: HookHandler[];
	afterDelete?: HookHandler[];
	beforeList?: HookHandler[];
	afterList?: HookHandler[];
	beforeListRelated?: HookHandler[];
	afterListRelated?: HookHandler[];
	beforeFindById?: HookHandler[];
	afterFindById?: HookHandler[];
	/** Run around schema validation in create/update (input.data holds the data to validate) */
	beforeValidate?: HookHandler[];
	afterValidate?: HookHandler[];
	/** Run around custom/bulk/header action execution (context.action describes the action) */
	beforeAction?: HookHandler[];
	afterAction?: HookHandler[];
	onError?: HookHandler[]; // Generic error handler
	/**
	 * Run once per request after rows were read for a client and before they are sent: the
	 * list, the record view, global search, an export and a relation list (never for the
	 * widgets request or the records an action or a bulk delete loads). For metering and
	 * auditing views; throw to refuse the read.
	 */
	onRead?: ReadHookHandler[];
	/**
	 * Run before a masked value is revealed (`static maskedFields` with `reveal`): write your
	 * audit row here. The answer waits for it, and an error means nothing is revealed. A
	 * resource with a revealable field needs at least one handler to start.
	 */
	onReveal?: RevealHookHandler[];
	/**
	 * Row scoping, the one channel for it: each handler returns a where object that is ANDed
	 * into every read of the resource (list and count, findById, findManyById, relation lists,
	 * global search, export, widgets' list query) and into the record loads of update and
	 * delete. See {@link ScopeHandler}.
	 */
	scope?: ScopeHandler[];
}
