---
title: Hooks
---

# Hooks

Hooks allow you to execute code at specific points in the resource lifecycle. They're useful for data transformation, validation, logging, and side effects.

## Available Hooks

KratosJs provides the following lifecycle hooks:

- **`beforeCreate`**: Executed before creating a new record
- **`afterCreate`**: Executed after creating a new record
- **`beforeUpdate`**: Executed before updating a record
- **`afterUpdate`**: Executed after updating a record
- **`beforeDelete`**: Executed before deleting a record
- **`afterDelete`**: Executed after deleting a record
- **`beforeList`**: Executed before listing records
- **`afterList`**: Executed after listing records
- **`beforeListRelated`**: Executed before listing related records (hasMany relations)
- **`afterListRelated`**: Executed after listing related records
- **`beforeFindById`**: Executed before fetching a single record by ID
- **`afterFindById`**: Executed after fetching a single record by ID

    Bulk delete, bulk/row actions and "export selected" check the selected ids the way
    `findById` loads a record. A resource **without** find hooks loads them all in one query;
    with `beforeFindById`/`afterFindById` each id goes through the hooks (they see one record),
    one query per id. Scope bulk operations in `beforeList`/`dataFilter` rather than find hooks
    when large selections matter.

- **`beforeValidate`**: Executed before schema validation in create/update
- **`afterValidate`**: Executed after schema validation, with the validated data on `input.data`
- **`beforeAction`**: Executed before a custom/bulk/header action handler runs
- **`afterAction`**: Executed after a custom action handler returns
- **`onError`**: Executed once when any operation (including a thrown hook) fails
- **`onRead`**: Executed once per read request (list, view, global search, export, relation list) with the rows about to be sent; throw to refuse
- **`onReveal`**: Executed before the value of a [masked field](./masked-fields.md#reveal) is shown to a user; record it here, throw to refuse

## Lifecycle Order

Create and update validate the submitted data **first**, then run the `before*` hook on
the validated data:

```text
 request body
     │
     ▼
 beforeValidate ──► validate (form rules) ──► afterValidate ──► beforeCreate ──► save ──► afterCreate
                        │                                       beforeUpdate             afterUpdate
                        └─ fails: 400 ValidationError (no before*/save/after* hooks run)

 any thrown error ──► onError (once) ──► error answer
```

| Step                            | Sees                                                     | Use it to                                                       |
| ------------------------------- | -------------------------------------------------------- | --------------------------------------------------------------- |
| `beforeValidate`                | the raw request body                                     | normalise input the rules should check (trim, lowercase)        |
| validation                      | —                                                        | apply the form's rules; fields not in the form are dropped      |
| `afterValidate`                 | the validated data                                       | transform validated values (hash a password, parse JSON)        |
| `beforeCreate` / `beforeUpdate` | the validated data (`ctx.output.previous` on update)     | add server-side fields (`createdBy`), check permissions, reject |
| `afterCreate` / `afterUpdate`   | the stored record (every column) in `ctx.output.records` | side effects (audit, notifications)                             |

Values a `before*` hook adds or changes are saved as they are: they are not validated and
not filtered by the form (only the entity's own properties are written).

::: warning Changed in v5: hooks see the stored row
`afterCreate`, `afterUpdate`, `afterFindById`, `afterList`, `onRead` and the panel's
`dataFilter` get the record as stored, not cut down to the form or the table (the answer
is cut afterwards). The row is serialized like MikroORM's `toObject()`: properties marked
`hidden: true` are never in it and `lazy: true` ones are not loaded. Mark every secret column
(password hashes, API keys, 2FA secrets) `hidden: true`, as the scaffolded `User` does for
`password`: any other column now reaches your hooks, and a logging or audit hook that stores
`ctx.output.records` stores it.
:::

::: tip Changed in v4
Before v4, `beforeCreate`/`beforeUpdate` ran **before** validation: they saw the raw body,
their output was validated, and fields they added that were not in the form were dropped.
A hook that fills a **required** form field must move to `beforeValidate`.
:::

On update, an update from an **editable table column** is validated against that
column's rules instead of the form.

## Hook Context

Each hook receives a `HookContext` object with:

- **`operation`**: The current operation — `'create' | 'update' | 'delete' | 'list' | 'listRelated' | 'findById' | 'action'`
- **`input`**: The input data
    - `data`: Array of records being processed (also the data to validate)
    - `ids`: Target record IDs (update/delete/findById/action)
    - `params`: Query parameters for list operations
- **`output`**: The output data (populated after the operation)
    - `records`: Array of created/updated/deleted/listed records
    - `previous`: Previous state of records (for updates): the stored rows, every property
    - `changes`: For updates, the form fields whose value changed, `{ field: { from, to } }`
      (set before `afterUpdate`; a related record compares by its key). Use it for audit logs.
    - `action`: Result returned by a custom action handler (for the `action` operation)
- **`action`**: For the `action` operation — `{ name, formData }` describing the action being run
- **`adapter`**: The data adapter instance
- **`resourceClass`**: The resource class being operated on
- **`user`**: The authenticated user (if available)
- **`request`**: The framework-neutral request, inside a request (native request at `request.raw`)
- **`ip`**: The client address, inside a request (`req.ip`; honours `panel.http({ trustProxy })`)
- **`em`**: The request's entity manager, for extra queries and writes (the adapter's outside a request)
- **`context`**: The request context (query, body, headers, `resolveMediaUrl`, etc.)
- **`error`**: The thrown error (set only for `onError` hooks)

## Defining Hooks

Hooks are defined in the resource's `hooks()` method:

```typescript
import { BadRequestError, ForbiddenError } from '@maxal_studio/kratosjs';
import type { ResourceHooks, HookContext } from '@maxal_studio/kratosjs';

static hooks(): ResourceHooks {
	return {
		beforeCreate: [
			async (ctx: HookContext) => {
				// Transform data before creation
				if (ctx.input.data?.[0]) {
					const data = ctx.input.data[0];
					data.name = capitalize(data.name);
				}
			},
		],
		afterCreate: [
			async (ctx: HookContext) => {
				// Perform side effects after creation
				const record = ctx.output.records?.[0];
				if (record) {
					console.log('Created record:', record._id);
				}
			},
		],
	};
}
```

## Before Hooks

Before hooks can modify the input data before the operation:

```typescript
beforeCreate: [
	async (ctx: HookContext) => {
		// Normalize data
		if (ctx.input.data?.[0]) {
			const data = ctx.input.data[0];
			data.email = data.email.toLowerCase().trim();
			data.name = capitalize(data.name);
		}
	},
],
beforeUpdate: [
	async (ctx: HookContext) => {
		// Add updated timestamp
		if (ctx.input.data?.[0]) {
			ctx.input.data[0].updatedAt = new Date();
		}
	},
],
beforeDelete: [
	async (ctx: HookContext) => {
		// Delete hooks get the ids only (ctx.input.ids): load the records to check them
		const records = await ctx.adapter.findByIds(ctx.input.ids ?? []);
		if (records.some(record => record.isProtected)) {
			throw new ForbiddenError('Cannot delete protected record'); // → 403
		}
	},
],
```

## List Hooks

List hooks can modify queries and results:

```typescript
beforeList: [
	async (ctx: HookContext) => {
		// Only show active records
		ctx.input.params = {
			...ctx.input.params,
			filters: { ...ctx.input.params?.filters, active: true },
		};
	},
],
afterList: [
	async (ctx: HookContext) => {
		// Transform results after fetching
		if (ctx.output.records) {
			ctx.output.records = ctx.output.records.map(record => ({
				...record,
				fullName: `${record.name} ${record.surname}`,
			}));
		}
	},
],
```

### Scoping rows with the `scope` hook

To limit which rows a user can reach (a tenant, an owner), return a where object from a
`scope` hook. It is the one channel for row scoping: the panel ANDs it into **every** read
of the resource (the list and its count, the record view, the records a bulk action, bulk
delete or "export selected" loads, the export of the list, relation lists, global search,
the relation select's options and the records it shows, the widgets' list query) and into
the record loads of update and delete, so a row outside the scope is "not found" (404)
everywhere. The client cannot address it.

```typescript
import type { ResourceHooks, ScopeEvent } from '@maxal_studio/kratosjs';

static hooks(): ResourceHooks {
	return {
		scope: [({ user }: ScopeEvent) => (user?.isAdmin ? undefined : { tenant: user?.tenantId })],
	};
}
```

- Return `undefined` for no restriction. Several `scope` hooks (a plugin's and the
  resource's) are ANDed. `event.operation` says which read it is for (`'list'`,
  `'listRelated'`, `'findById'`, `'update'`, `'delete'`).
- It fails closed: `{}` matches nothing, and a value `undefined` inside the object (the
  example above for a user without `tenantId`) throws (500, logged) instead of dropping the
  condition and matching every row.
- Your own code that queries the entity manager directly (a widget's `render`, a
  navigation badge, an action handler) is not scoped by it: build the where object with
  `ctx.databaseAdapter.buildFiltersQuery(ctx.listParams)` (it includes the scope) or apply
  it yourself.
- Keep the scoped column out of the form, or set it in `beforeCreate`/`beforeUpdate`: the
  scope guards which rows are read and touched, not the values a write stores.

`ctx.scope` is the per-operation variant: a `beforeList` or `beforeFindById` hook may set it
to a where object that is ANDed into that one operation's read (same rules: `{}` matches
nothing, `undefined` values throw). Set in `beforeList` alone it does not reach the record
view or the records of actions and bulk delete, so use the `scope` hook for access control.

::: warning Changed in v5: filters fail closed
The panel drops a filter the client sent empty (`''`, `null`, `[]`, a range with no ends)
**before** your hooks run, so `ctx.input.params.filters` holds only filters that filter.
A value a hook sets is applied exactly: `[]` matches nothing, `null` is `IS NULL`. A
relation filter (`author->name`) on an unknown relation throws.
:::

When `dataFilter` (a panel hook) removes rows from a page, `pagination.total` still counts
them and the answer has `totalIsApproximate: true`; the `scope` hook gives exact totals.

List rows carry only the table's columns and `extraFields`; add a field an `afterList` or
`onRead` hook needs to `TableBuilder.extraFields([...])`.

## Read Hooks

`onRead` runs once per read request, after the rows are read and after the panel's
`dataFilter`, before they are formatted and sent. `operation` is `'list'`, `'view'`,
`'search'`, `'export'` or `'relation'`. It does not run for widgets or for the records
an action loads. Throw to refuse the request: the answer is that error (an `HttpError` keeps
its status, a 429 stays a 429), in global search too (the whole search answers with it):

```typescript
import { TooManyRequestsError, type ReadEvent } from '@maxal_studio/kratosjs';

onRead: [
	async ({ operation, records, user }: ReadEvent) => {
		if (operation === 'export' && records.length > 1000 && !user?.isAdmin) {
			throw new TooManyRequestsError('Export limited to 1000 rows');
		}
		await auditReads(user, operation, records.map(r => r.id));
	},
],
```

## List Related Hooks

`listRelated` runs when fetching related records (hasMany relations). It runs the list
hooks first (`beforeList`, then `beforeListRelated`; after the read `afterList`, then
`afterListRelated`), so a `beforeList` that scopes a resource also scopes it inside a
parent's relation panel. `ctx.operation` is `'listRelated'`, so a list hook can tell the
two apart. The parent id and relation are re-applied after the hooks:

```typescript
beforeListRelated: [
	async (ctx: HookContext) => {
		// Scope the related query (params hold the relation + filters)
		if (ctx.input.params) {
			ctx.input.params.filters = { ...ctx.input.params.filters, archived: false };
		}
	},
],
afterListRelated: [
	async (ctx: HookContext) => {
		console.log(`Fetched ${ctx.output.records.length} related records`);
	},
],
```

## Validate Hooks

`beforeValidate` / `afterValidate` wrap schema validation in create and update; they run
before `beforeCreate`/`beforeUpdate`. The data being validated is on `ctx.input.data[0]` —
`afterValidate` sees the validated result and can still adjust it before it reaches the
database:

```typescript
beforeValidate: [
	async (ctx: HookContext) => {
		// Strip a transient field that the schema would reject
		if (ctx.input.data?.[0]) delete ctx.input.data[0]._confirmPassword;
	},
],
afterValidate: [
	async (ctx: HookContext) => {
		// Derive a value from validated data
		if (ctx.input.data?.[0]) {
			ctx.input.data[0].slug = slugify(ctx.input.data[0].title);
		}
	},
],
```

## Action Hooks

Custom, bulk, and header actions run through `beforeAction` / `afterAction` with
`operation: 'action'`. The `ctx.action` section identifies the action, `ctx.input.data`
holds the target records, and `ctx.output.action` holds the handler's return value:

```typescript
beforeAction: [
	async (ctx: HookContext) => {
		// Gate or audit a specific action
		if (ctx.action?.name === 'publish') {
			console.log(`Publishing ${ctx.input.data?.length} records`);
		}
	},
],
afterAction: [
	async (ctx: HookContext) => {
		// Inspect the action result
		console.log(`Action ${ctx.action?.name} returned`, ctx.output.action);
	},
],
```

## After Hooks

After hooks can access the created/updated/deleted records:

```typescript
afterCreate: [
	async (ctx: HookContext) => {
		// Send notification
		const record = ctx.output.records?.[0];
		if (record) {
			await sendWelcomeEmail(record.email);
		}
	},
],
afterUpdate: [
	async (ctx: HookContext) => {
		// Log changes
		const record = ctx.output.records?.[0];
		if (record) {
			await logChange(record._id, 'updated');
		}
	},
],
afterDelete: [
	async (ctx: HookContext) => {
		// Cleanup related data
		const record = ctx.output.records?.[0];
		if (record) {
			await cleanupRelatedData(record._id);
		}
	},
],
```

## Multiple Hooks

You can define multiple hooks for the same event:

```typescript
beforeCreate: [
	async (ctx: HookContext) => {
		// First hook: Normalize data
		if (ctx.input.data?.[0]) {
			ctx.input.data[0].email = ctx.input.data[0].email.toLowerCase();
		}
	},
	async (ctx: HookContext) => {
		// Second hook: Validate
		if (ctx.input.data?.[0]) {
			if (!ctx.input.data[0].email.includes('@')) {
				throw new BadRequestError('Invalid email'); // → 400
			}
		}
	},
	async (ctx: HookContext) => {
		// Third hook: Set defaults
		if (ctx.input.data?.[0]) {
			ctx.input.data[0].createdAt = new Date();
		}
	},
],
```

Hooks are executed in order, so each hook can see the modifications made by previous hooks.

### Sharing hooks between resources

`mergeHooks(...sets)` composes hook sets: each event gets every set's handlers, in order. Use it
to add shared behaviour (an audit trail, cache invalidation) to a resource's own hooks:

```typescript
import { mergeHooks, type ResourceHooks } from '@maxal_studio/kratosjs';

// src/hooks/audit.ts
export const auditHooks: ResourceHooks = {
	afterCreate: async ctx => audit.record('create', ctx.user, ctx.output?.records, ctx.ip),
	afterUpdate: async ctx => audit.record('update', ctx.user, ctx.output?.changes, ctx.ip),
};

class OrderResource extends BaseResource {
	static hooks() {
		return mergeHooks(auditHooks, {
			beforeCreate: async ctx => {
				ctx.input.data![0].ownerId = ctx.user?.id;
			},
		});
	}
}
```

Services a hook needs (a mailer, a queue) can live in a module the hook imports, or be passed
to a hook factory (`auditHooks(auditService)`) when you build the panel: hooks are plain
functions, so no registry is needed.

## Error Handling

If a hook throws an error, the operation is aborted. **The error's class decides the HTTP
answer** — throw a typed error to send the user a status and a message:

```typescript
import { ConflictError, ForbiddenError, NotFoundError } from '@maxal_studio/kratosjs';

beforeDelete: [
	async (ctx: HookContext) => {
		const records = await ctx.adapter.findByIds(ctx.input.ids ?? []);
		if (records.some(record => record.isLocked)) {
			throw new ConflictError('Cannot delete locked record', { code: 'record_locked' });
		}
	},
],
```

| Thrown                                       | Answer                                                                     |
| -------------------------------------------- | -------------------------------------------------------------------------- |
| `ValidationError` (from the validator)       | `400 { message, code: 'validation_failed', field, rule }`                  |
| `BadRequestError`                            | `400 { message, code, details? }`                                          |
| `UnauthorizedError`                          | `401`                                                                      |
| `ForbiddenError`                             | `403`                                                                      |
| `NotFoundError`                              | `404`                                                                      |
| `ConflictError`                              | `409`                                                                      |
| `PayloadTooLargeError`                       | `413`                                                                      |
| `TooManyRequestsError` (`{ retryAfter }`)    | `429`, with `Retry-After`                                                  |
| `ServiceUnavailableError` (`{ retryAfter }`) | `503`, with `Retry-After`                                                  |
| `new HttpError(status, message, options)`    | any 4xx/5xx status                                                         |
| anything else (`Error`, a driver error, …)   | `500 { message: 'Internal server error', code: 'internal_error' }`, logged |

See [Errors](/backend/errors) for the codes and `panel.http({ formatError })`. Every `HttpError` takes `headers` in its options (`new HttpError(429, 'Slow down', { headers:
{ 'Retry-After': '30' } })`); they are sent with the answer. The status is **never** guessed from the message: since v4 a plain `Error('… not found')`
is a 500, not a 404. In development (`NODE_ENV=development`) a 500 carries the original
message to help debugging.

When any operation fails — whether the error is thrown by a before/after hook or by the
adapter — your `onError` hooks run **exactly once** with `ctx.error` set, then the error is
rethrown to the caller:

```typescript
onError: [
	async (ctx: HookContext) => {
		console.error(`[${ctx.operation}] failed:`, ctx.error?.message);
	},
],
```

## Complete Example

```typescript
import type { ResourceHooks, HookContext } from '@maxal_studio/kratosjs';

const capitalize = (str: string | undefined): string => {
	if (!str || typeof str !== 'string') return str || '';
	return str.charAt(0).toUpperCase() + str.slice(1).toLowerCase();
};

export const userHooks: ResourceHooks = {
	beforeCreate: [
		async (ctx: HookContext) => {
			// Normalize name and surname
			if (ctx.input.data?.[0]) {
				const data = ctx.input.data[0];
				if (data.name) {
					data.name = capitalize(data.name);
				}
				if (data.surname) {
					data.surname = capitalize(data.surname);
				}
			}
		},
	],
	beforeUpdate: [
		async (ctx: HookContext) => {
			// Normalize name and surname
			if (ctx.input.data?.[0]) {
				const data = ctx.input.data[0];
				if (data.name) {
					data.name = capitalize(data.name);
				}
				if (data.surname) {
					data.surname = capitalize(data.surname);
				}
			}
		},
	],
	afterCreate: [
		async (ctx: HookContext) => {
			// Send welcome email
			const record = ctx.output.records?.[0];
			if (record?.email) {
				await sendWelcomeEmail(record.email);
			}
		},
	],
};

export class UserResource extends BaseResource {
	// ...
	static hooks() {
		return userHooks;
	}
}
```
