# Hooks

Lifecycle hooks let you run code around resource operations. A resource exposes them via `static hooks(): ResourceHooks`. Keep the hook object in `src/hooks/`.

```ts
// src/hooks/orderHooks.ts
import type { ResourceHooks, HookContext } from '@maxal_studio/kratosjs';

export const orderHooks: ResourceHooks = {
	beforeCreate: [
		async (ctx: HookContext) => {
			const data = ctx.input.data?.[0];
			if (data && !data.orderNumber) {
				data.orderNumber = `ORD-${Date.now()}`;
			}
		},
	],
};
```

```ts
// in the resource
static hooks(): ResourceHooks { return orderHooks; }
```

## Available hooks

Each is an **array of handlers** `(ctx: HookContext) => void | Promise<void>`:

`beforeCreate` / `afterCreate`, `beforeUpdate` / `afterUpdate`, `beforeDelete` / `afterDelete`, `beforeList` / `afterList`, `beforeListRelated` / `afterListRelated`, `beforeFindById` / `afterFindById`, `beforeValidate` / `afterValidate`, `beforeAction` / `afterAction`, `onError`, and (v5) `onRead`, `scope` and `onReveal` (v5.4, before a masked field is shown: `references/resources.md`).

- **Scope rows with the `scope` hook** (v5, the one channel for tenancy/ownership): `scope: [({ user }) => (user?.isAdmin ? undefined : { tenant: user?.tenantId })]` returns a where object ANDed into **every** read of the resource (list + count, view, action / bulk-delete / export-selected loads, export, relation lists and their parent, global search, relation select options, widgets' `listParams`) and into the record loads of update and delete (out of scope → 404). `undefined` = no restriction; `{}` matches nothing; an `undefined` value inside (`tenant: undefined`) throws instead of matching everything. The client cannot set it. App code querying `em` itself (widget `render`, badges, action handlers) must apply it: `buildFiltersQuery(ctx.listParams)` includes it.
- `ctx.scope` (v5) is the per-operation variant: set in `beforeList`/`beforeFindById` it scopes only that read (a `beforeList` scope does not reach the view or action loads), so do not use it for access control.
- **Filters fail closed** (v5): the client's empty filter values are dropped before hooks; a value a hook sets is applied exactly (`[]` = nothing, `null` = IS NULL); an unknown `a->b` relation filter throws.
- **Hooks see stored rows** (v5): `afterCreate`/`afterUpdate`/`afterFindById`/`afterList` and `dataFilter` get every column (lists: columns + `extraFields`) except `hidden: true` properties (never serialized) and `lazy: true` ones (not loaded): mark password hashes, API keys and 2FA secrets `hidden: true`. `resource.create()/findById()/list()` return stored rows; cut with `resource.formFields(row)` / `resource.tableColumns(rows)` before sending them yourself.
- **Relation lists run `beforeList`/`afterList`** too (then `beforeListRelated`/`afterListRelated`).
- **`onRead({ operation, records, user })`** runs once per read request (`'list'|'view'|'search'|'export'|'relation'`) before the rows are sent; throw to refuse. Not for widgets or action loads.

Find hooks have a cost on bulk operations: bulk delete, actions and "export selected" load the selected ids in **one query** when the resource has no `beforeFindById`/`afterFindById`, but one `findById` (with the hooks) **per id** when it has them.

## `HookContext`

```ts
{
	resourceClass,           // the resource being operated on
	adapter,                 // DataAdapter; adapter.getPrimaryKeyName() → 'id' | '_id' | the entity's key
	operation,               // 'create' | 'update' | 'delete' | 'list' | 'listRelated' | 'findById' | 'action'
	scope?,                  // v5: set in beforeList/beforeFindById, ANDed into that read only (use the scope hook for access control)
	input: {
		data?: any[],          // create/update payload (ALWAYS an array)
		ids?: string[],        // update/delete/findById target ids (ALWAYS an array)
		params?: QueryParams,  // list query params
	},
	output: {
		records: any[],        // results (after* hooks); for delete this holds ids only
		previous?: any[],      // prior state (updates): the stored rows, every property
		changes?: Record<string, { from, to }>, // updates: form fields whose value changed
		action?: any,          // result returned by a custom action handler
	},
	user?,                    // authenticated user, when available
	request?,                 // KratosRequest, inside a request
	ip?,                      // client address (honours trustProxy), inside a request
	em?,                      // the request's EntityManager (use it for extra queries/writes)
	error?,                   // onError only: what was thrown
}
```

There is no `ctx.http` (v3, never set): use `ctx.request`, `ctx.ip`, `ctx.em`.

## Create / update order (v4)

`beforeValidate` → validate (form rules; unknown fields dropped; 400 on failure) → `afterValidate` → `beforeCreate`/`beforeUpdate` → save → `afterCreate`/`afterUpdate`. `onError` runs once on any failure, with the same context (`ctx.em`, `ctx.user`, your `(ctx as any).__x` stashes) plus `ctx.error`; an error thrown inside `onError` is logged, not re-thrown.

- `beforeCreate`/`beforeUpdate` see **validated** data; fields they add (`createdBy`, `orderNumber`) are saved even if not in the form, and are not re-validated.
- A hook that fills a **required** form field must be `beforeValidate` (validation runs before `beforeCreate`).
- Transform validated values (hash a password, parse JSON) in `afterValidate` or `before*` — the rules checked the raw input.
- Throw typed errors (`ForbiddenError`, `ConflictError`, …) to reject with a status; see gotchas.

- **`before*`** hooks mutate `ctx.input` (e.g. set defaults, normalize data).
- **`after*`** hooks read/modify `ctx.output.records`.
- **Get an EM inside a hook**: `ctx.em` (the request's fork).

## Delete recompute pattern

On delete, `ctx.output.records` contains only ids — the deleted rows are gone. To act on data derived from them (e.g. recompute a parent's total), capture what you need in `beforeDelete` and consume it in `afterDelete`:

```ts
export const orderItemHooks: ResourceHooks = {
	beforeDelete: [
		async ctx => {
			const em = ctx.em!;
			const items = await em.find(OrderItem, { id: { $in: ctx.input.ids ?? [] } }, { populate: ['order'] });
			// why: the hook context has no typed slot for app data; `__` keeps the key clear of KratosJs's
			(ctx as any).__orderIds = [...new Set(items.map(i => i.order?.id).filter(Boolean))];
		},
	],
	afterDelete: [
		async ctx => {
			const em = ctx.em!;
			// why: read back what beforeDelete stashed on the same context
			for (const orderId of (ctx as any).__orderIds ?? []) {
				await recomputeOrderTotal(em, orderId);
			}
		},
	],
	afterCreate: [
		/* recompute on write */
	],
	afterUpdate: [
		/* recompute on write */
	],
};
```

Stash intermediate data on the shared `ctx` object (`(ctx as any).__foo`) to pass it between the before/after phases of the same operation.

Compose shared hook sets with `mergeHooks(auditHooks, ownHooks, …)` (exported from core): every event keeps each set's handlers, in order. Pass services to hooks through a factory (`auditHooks(service)`) or an imported module — don't hang them on static fields of the resource.
