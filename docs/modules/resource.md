# Resource

## Purpose

`BaseResource` is the static class an app subclasses to declare a resource (slug, entity, `form()`, `table()`, `actions()`, `relations()`, `widgets()`, `hooks()`, capability flags). `Resource` is the per-request runtime object that runs every data operation (create / update / findById / list / listRelated / delete / action) through the hook pipeline, validation and field filtering on top of a `DataAdapter`. `Page` is the static class for custom block pages. The HTTP side (routes, access checks, `dataFilter`) is in `controllers.md`.

## Files

- `src/BaseResource.ts`: abstract static resource definition, default capability flags, labels, relations serialisation, record title. Also has the `ResourceClass` type (`:475`).
- `src/Resource.ts`: runtime operations and the hook pipeline (`executeHooks`, `runOperation`, `buildContext`).
- `src/resource/types.ts`: `ResourceConfig`, `QueryParams`, `RelationQueryParams`, `PaginationMeta`, result types, `RelationConfig`/`SerializedRelation`, `HookContext`, `HookHandler`, `ResourceHooks`, `ValidationError`.
- `src/Page.ts`: abstract `Page` and `SerializedPage`.
- Related, documented elsewhere: `src/Panel.ts` registration and instance creation (`panel.md`), `src/validators/SchemaValidator.ts` (`validation.md`), adapters (`data-adapters.md`), blocks (`blocks.md`), widgets (`widgets.md`).

## Public API (from `src/index.ts`)

- `Resource` (`index.ts:2`), with:
    - `new Resource({ adapter, formSchema, tableSchema, hooks?, resourceClass })`: a schema may be a value or a thunk, built lazily once (`Resource.ts:63-89`).
    - `create(data, { assign? })`, `update(id, data)`, `findById(id)`, `findManyById(ids)`, `hasFindHooks()`, `list(params)`, `prepareList(params)`, `listRelated(params)`, `delete(ids)`, `runAction(name, handler, handlerData)`.
    - `getContext()`, `setFormSchema()`, `setTableSchema()`, `getAdapter()`, `getFormSchema()`, `getTableSchema()`.
- `BaseResource`, `type ResourceClass` (`index.ts:10-11`).
- `Page`, `type SerializedPage` (`index.ts:395-396`).
- Types (`index.ts:228-242`): `ResourceConfig, QueryParams, QueryResult, QueryBuilderRule, CreateResult, UpdateResult, DeleteResult, RelationConfig, SerializedRelation, RelationType, HookContext, HookHandler, ResourceHooks`, plus the class `ValidationError` (the HTTP layer maps it to 400).
- `mergeHooks(...configs)` (`index.ts:413`, `src/utils/panelHelpers.ts:16`): concatenates handler arrays per event and also accepts a single function.

### BaseResource statics (`BaseResource.ts:50-148`)

`slug` and `entity` are required: `_registerResource` throws without them (`Panel.ts:2466-2475`). The optional statics are `label`, `pluralLabel`, `icon`, `navigationGroup`, `navigationSort`, `recordTitleAttribute` (a string or `(record) => string`, HTML allowed), `globallySearchableAttributes`, `recordFeaturedImageAttribute`, `hidden` (removes it from the nav only), `excluded` (no React route; its API routes are still registered), `canCreate/canEdit/canDelete/canView`, `getNavigationBadge?()` and `navigationBadgeTtl`, plus (5.0):

- `readOnly` (Gamnoid #24): `getCanCreate/Edit/Delete()` answer false, `getFilteredCapabilities` (`src/panel/access.ts`) forces them off after any `capabilitiesFilter`, and `Resource.create/update/delete` throw `ForbiddenError` code `read_only` (`assertWritable`). Routes stay registered and answer 403. Actions still run.
- `handlers` (Gamnoid #25): `{ create?, update?, delete? }` (`ResourceHandlers`, `resource/types.ts`). `Resource.create/update/delete` call it through `runHandler` inside `em.transactional()` (the request EM, else `adapter.getEm()`) instead of the adapter write, with `{ data }` / `{ id, data, previous }` / `{ ids }` plus `{ em, user, request, context, resourceClass }`. After create/update the stored row is read again with `adapter.findById(key, { refresh: true })` (create: the key of what the handler returned; it must return the record). Delete answers `{ deleted: ids }` unless the handler returns `{ deleted }`. On MongoDB transactions need a replica set.
- `globallySearchable = false` (Gamnoid #17): `getGloballySearchableAttributes()` answers `[]` and `SearchController` skips the resource.

- `maskedFields` (5.4): `Record<property, FieldMask | false>` (`src/resource/mask.ts`: `mask.email/last/all/using/apply`). `src/panel/masking.ts` (`panel.masking`, class `PanelMasking`) is the only place that applies them; see `controllers.md` → "Masked fields".

Write errors from the adapter or a handler pass through `writeError`: a database permission error (PostgreSQL `42501`, MySQL `1142` / `ER_TABLEACCESS_DENIED_ERROR`, also in `cause`/`previous`) becomes `ForbiddenError` code `read_only`.

Overridable methods and their defaults:

| method        | default                                                           | line              |
| ------------- | ----------------------------------------------------------------- | ----------------- |
| `form()`      | `FormBuilder.make().schema([])`                                   | `:154`            |
| `view()`      | not defined (5.6: the record page's fields; `Panel.resourceView`) | `BaseResource.ts` |
| `table()`     | `TableBuilder.make().columns([])`                                 | `:162`            |
| `actions()`   | `{}` (name → `ActionHandler`)                                     | `:172`            |
| `relations()` | `[]` (`RelationConfig[]`)                                         | `:182`            |
| `widgets()`   | `[]`                                                              | `:192`            |
| `hooks()`     | `{}` (`ResourceHooks`)                                            | `:202`            |

Helpers: `getPanel()`/`setPanel()` (`:209-219`), `getContext()` (AsyncLocalStorage, `:229`), `getLabel()`/`getPluralLabel()` (`:250-264`), `getCan*()` (`:308-334`), `getSearchableFields()` (`:342`), `hasForm()`/`hasTable()`/`hasActions()`/`hasRelations()`, `getRelations()` (`:390`), `computeRecordTitle(record)` (`:429`), `getGloballySearchableAttributes()` (`:454`), `getRecordFeaturedImage(record)` (`:463`).

### Page (`Page.ts`)

The statics are `slug`, `label`, `icon`, `navigationGroup`, `navigationSort`, `hidden`, `excluded`, `getNavigationBadge?()` and `navigationBadgeTtl`. `static async blocks(): Promise<Block[]>` returns `[]` by default (`:104`). `static async toJSON()` (`:111`) returns `{ slug, label, icon, navigationGroup, navigationSort, blocks }`, without `hidden`/`excluded`. Registering a duplicate page slug throws (`Panel.ts:2457`). Serving and widget execution: see `controllers.md` (PageController) and `blocks.md`.

## Lifecycle and hooks

Hook names (`resource/types.ts:301-321`) are all arrays of `(ctx: HookContext) => void | Promise<void>`. They run sequentially in order (`Resource.ts:107-114`) and an error propagates.

| operation (`ctx.operation`) | order                                                                                                                                                                                                                                                                                                                                                                      | file:line              |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `create`                    | `assertWritable` → `beforeValidate` → `SchemaValidator.validateCreate` → merge `options.assign` → `afterValidate` → `beforeCreate` → `handlers.create` (in a transaction, then re-read) or `adapter.create` → `afterCreate` with the **stored** row                                                                                                                        | `Resource.ts` `create` |
| `update`                    | `assertWritable` → `resolveScope('update')` → `adapter.findById(id, { scope })` (sets `output.previous`; with a scope, out of it → 404) → `beforeValidate` → `validateUpdate(form, data, previous)` → `afterValidate` → `beforeUpdate` → `handlers.update` (then re-read) or `adapter.update` → `output.changes` (diff of form fields) → `afterUpdate` with the stored row | `update`               |
| `findById`                  | `resolveScope('findById')` → `beforeFindById` (may rewrite `input.ids[0]`, may set `ctx.scope`) → `adapter.findById(id, { scope: hookScope AND ctx.scope })` → `null` if missing → `afterFindById` with the stored row                                                                                                                                                     | `findById`             |
| `list`                      | `beforeList` (may replace `input.params`, may set `ctx.scope`) → `adapter.list(withScope(params, resolveScope('list') AND ctx.scope))` → set `requestContext.databaseAdapter/listParams` → `afterList` with stored rows (list projection: columns + `extraFields`)                                                                                                         | `list`                 |
| `list` (via `prepareList`)  | only `beforeList`, then sets `listParams` (scoped) and returns the params. Used by `POST /:resource/widgets`, global search and export                                                                                                                                                                                                                                     | `prepareList`          |
| `listRelated`               | `beforeList` → `beforeListRelated` → parent id/relation re-applied → `adapter.listRelated` (scoped) → `afterList` → `afterListRelated` (Gamnoid #45)                                                                                                                                                                                                                       | `listRelated`          |
| `delete`                    | `assertWritable` → with a `scope` hook: `adapter.findByIds(ids, { scope })`, any id out of it → 404 → `beforeDelete` (ids only) → `handlers.delete` (in a transaction) or `adapter.delete` → `output.records = result.deleted` → `afterDelete`                                                                                                                             | `delete`               |

The resource methods return **stored rows** (Gamnoid #32). The controllers cut answers with `resource.formFields(record)` (form fields + `id`/`_id`) and `resource.tableColumns(rows, visible?)` (`TableValidator.filterColumns`; `visible`: the schema after `tableSchemaFilter`, whose removed columns are cut from the row, `extraFields` and the loaded relations); code calling the methods directly must do the same before sending.

`scope` (`ScopeHandler[]`, Gamnoid #40) is the one row-scoping channel and is not part of `runOperation` either: `resource.resolveScope(operation)` runs every handler with `{ operation: 'list'|'listRelated'|'findById'|'update'|'delete', resourceClass, user, request, ip, context, em }` and ANDs the where objects they return (`undefined` = none; a non-object or an `undefined` value inside throws: `assertScope`; `{}` makes the whole scope `{}` = nothing, never `$and: [{}]`, which MikroORM reads as everything). It is applied in `findById`/`findManyById` (once per call, also on the one-query path through `adapter.findByIds(ids, { scope })`), `list`, `prepareList`, `listRelated`, and the record loads of `update`/`delete`. Every panel read goes through these, so it reaches list + count, view, action/bulk-delete/export-selected loads, export of the list, relation lists and their parent, global search, relation select options and load-by-ids (`/list` with `filters.id`), and the widgets' `listParams`. It does not reach app code that queries `em` itself.

`onRead` (`ReadHookHandler[]`, Gamnoid #42) is not part of `runOperation`: the controllers call `resource.runOnRead(operation, records)` once per read request (`'list' | 'view' | 'search' | 'export' | 'relation'`) after `dataFilter` and before formatting. The event is `{ operation, records, resourceClass, user, request, context, em }` (`em` non-enumerable). Throwing refuses the request with that error, in global search too (`SearchController` rethrows an `onRead` error and a list hook's `HttpError` other than 403/404; other errors still only leave the resource out).
| `action` | `beforeAction` → `handler(handlerData)` → `output.action = result` → `afterAction` | `:515-545` |

`onError`: `runOperation` (`:123-133`) wraps each operation. If anything throws (a hook, the adapter, validation or an action handler), `onError` runs exactly once with a copy of the context plus `ctx.error`, and then the error is rethrown. An error thrown inside an `onError` handler is logged and swallowed (`:169-181`).

### HookContext (`resource/types.ts:214-290`, built at `Resource.ts:138-163`)

- `resourceClass`, `adapter`, `operation` (`'create'|'update'|'delete'|'list'|'listRelated'|'findById'|'action'`).
- `scope` (Gamnoid #40): the per-operation filter. A `beforeList` / `beforeFindById` hook sets it to a where object ANDed into that one read (`andScopes` with the resource's `scope` hooks and an existing `params.scope`). `{}` matches nothing; an `undefined` value inside throws (`assertScope`). For access control use the `scope` hook (below), which covers every read.
- `input`: `{ data?: any[]; ids?: string[]; params?: QueryParams }`. These are always arrays: create and update use `data: [payload]`, and ids are stringified.
- `output`: `{ records: any[]; previous?: any[]; changes?: Record<field,{from,to}>; action?: any }`.
- `user`, `context` (the `RequestContext`), `request` (`KratosRequest`) and `ip` all come from the AsyncLocalStorage request context, so they are undefined outside a request.
- `em`: a **non-enumerable getter** that returns the request's forked EM, or else `adapter.getEm?.()` (`:157-161`).
- `action?: { name, formData }`, only for `operation === 'action'`.
- `error`, only in `onError`.

### Hook sources and merging

- Static `hooks()` are merged with plugin hooks from `panel.registerResourceHooks(ResourceClass, hooks)` once, at registration. The static hooks run first.
- `registerResourceHooks` can be called before or after registration; a call after registration merges only that call's hooks into the registered resource (each set once; fixed in 5.0, `test/hookMergeOnce.test.ts`).

### Actions

`ActionHandler = (data: ActionHandlerData) => Promise<ActionResponse | void>` (`src/panel/types.ts:31`; exported with `ActionHandlerData`, `ActionResponse`, `ActionRequest`, `RegisteredResource` at `index.ts:213-224`). `ActionHandlerData` is `{ records?, formData?, user?, request?, em? }` and `ActionResponse` is `{ success?, message?, data?, redirect?, refreshBadges?, download? }` (nothing returned = success) (`types.ts:12-45`). The handler map comes from `ResourceClass.actions()` and is **captured once at registration** (`Panel.ts:2487`). Row, bulk and header actions all go through `Resource.runAction`. For which records are loaded and which access checks apply, see `controllers.md`.

## findById / findManyById

- `findById` returns the **stored row**; the controller cuts the answer with `formFields` after `dataFilter`, `onRead`, formatters and the record title.
- `findManyById(ids)` (`:342-377`):
    - Without find hooks (`hasFindHooks()` is false), it does one `adapter.findByIds(ids)` query. It keys rows by `String(row[pk] ?? row.id ?? row._id)` and returns `records` plus `fullRecords` (both whole rows), so callers skip a second load.
    - With `beforeFindById`/`afterFindById` hooks, it calls `findById` for each id, in chunks of `FIND_CONCURRENCY = 20` (`:24`). It keys results by the **requested** id string, and `fullRecords` is undefined.
    - Only a 404 (`HttpError` status 404) counts as "missing"; any other error (a hook's 403/429, a DB outage) is rethrown (Gamnoid #44). `onError` hooks fire for each failing id, because `findById` runs inside `runOperation`.

## Config / defaults

- `canCreate/canEdit/canDelete/canView`: each is true unless explicitly `false` (or `readOnly` for the first three). A panel `capabilitiesFilter` hook may override all four per user (`src/panel/access.ts`), except that `readOnly` keeps create/edit/delete off.
- Labels: `getLabel()` returns `label`, or else the slug capitalised and made singular by its English ending (`ies`→`y`, `sses/xes/zes/ches/shes`→drop `es`, a final `s` not after `s`→dropped; `staff` stays; fixed in 5.0: it cut the last character whatever it was). `getPluralLabel()` returns `pluralLabel`, or `label + 's'`, or the capitalised slug (`:259-264`).
- `getRelations()`: `type` is always `'hasMany'`. Label, plural label and icon default to the related resource's. `relatedKey` defaults to `'_id'` (`:402`).
- `getSearchableFields()`: columns with `searchable: true`, using `searchColumns` when it is set, de-duplicated (`:342-361`).
- `RelationConfig` (5.6): `readOnly` (UI without Add/edit/delete, `ReadOnlyCell`s; `handleCreateRelation` answers 403 `relation_read_only`; the related resource's own rights are unchanged), `headerActions: false`, `tab` (key or `null`). `localKey`: `relationKeyValue()` in `src/panel/relationKey.ts` (undefined = the parent's primary key, filter by id as before; `null` = no key: empty list, create 400 `relation_no_key`; else the parent's value). `Resource.listRelated` pins `parentValue` again after the hooks.
- `QueryParams` (`types.ts`): `page, perPage, search, searchFields, searchModes, sort, sortDirection, filters, queryBuilders, populate, select, skipCount, grouping, scope`. The client-side limits are applied in `listQuery.ts` (see `controllers.md`).

## Gotchas

- **A duplicate resource slug silently replaces the earlier one** (`Panel.ts:2498`, `_resources.set` with no check). Pages throw instead (`:2457`).
- `actions()` and `hooks()` are read **once at registration, outside any request** (`Panel.ts:2487-2492`). They cannot branch on `getContext()`. By contrast, `form()`, `table()` and `widgets()` are built per request (`Panel.ts:2512-2550`).
- **The `TableValidator` branch of `update` is dead for panel-created instances.** `update` uses `if (this.formSchema)` (`Resource.ts:252`), but `FormBuilder.toJSON()` always returns an object (`src/formbuilder/form/FormBuilder.ts:55-59`). So every update, including an inline editable-column toggle, validates against the **form**, and a field that is not in the form is dropped silently (`SchemaValidator.ts:74`). The same applies to `create` (`:199`).
- `Resource.update()` loads `previous` through `adapter.findById` directly. That **bypasses** `beforeFindById`/`ctx.scope` (the `scope` hook does apply: out of it → 404), and without a scope hook the update does not stop when the record is missing. The HTTP controller runs `findById` beforehand.
- `findById` returns `null` **without** running `afterFindById` when the adapter finds nothing (`:308-310`). A hook that sets `ctx.input.ids = ['']` falls back to the original id (`:304`, `||`).
- `findManyById` keys differ between the two paths. Without hooks the key is `String(row[pk])` (`:351`); with hooks it is the requested id. A requested id whose string form differs from the stored key (for example `'007'` against `7`) is dropped silently on the no-hook path when callers do `records.has(id)`.
- Hooks can change rows but **not `pagination`**: the adapter's pagination is returned as is. When `dataFilter` removes rows the controller keeps `total` and adds `totalIsApproximate: true`.
- Relation tables run `beforeList` too (then `beforeListRelated`); a `beforeList` that replaces `input.params` cannot detach the list from its parent (parent id and relation are re-applied).
- List rows carry only the table's columns plus `extraFields` (the list projection), so `afterList`, `dataFilter` and `onRead` see only those fields on a list; add a field a hook needs to `extraFields`.
- `delete` hooks only see `input.ids`. Rows are not loaded beforehand, and `output.records` is whatever `adapter.delete` returns (`:496`).
- `ctx.em` is non-enumerable: `{ ...ctx }` loses it. `runOperation` copies descriptors for that reason (`:128`).
- `computeRecordTitle` with a string attribute returns `record[attr] || undefined` (`BaseResource.ts:436`), so a title value of `0` or `''` becomes `undefined`.
- `hasForm()`, `hasTable()`, `getSearchableFields()` and `hasActions()` rebuild `form()`, `table()` or `actions()` on every call. They bypass the per-request build cache (`BaseResource.ts:342-384`).

## Tests

Run one file with `npx vitest run test/<name>.test.ts`.

- `resourceHooks.test.ts`: hook order, `onError` fires once, the EM in `onError`, actions, `listRelated` hook order, validation before `before*`.
- 5.0: `scopeChannel`, `scopeHook`, `resourceHandlers.mongo` (handlers on a replica set; standalone fails loudly), `failClosedFilters`, `findManyErrors`, `relationListHooks`, `hooksSeeStoredRows`, `dataOperations`, `onReadHook`, `readOnlyResource`, `resourceHandlers`, `hookMergeOnce`, `listTotalApproximate`, `requiredOnUpdate`.
- `writeAuthorization.test.ts`: locked or hidden fields, `formSchemaFilter`, `output.changes`, find-hook and `dataFilter` scoping of update, delete and actions, the relation foreign key `assign`.
- `perfBatchRecords.test.ts`, `findManyIds.test.ts`: the `findManyById` single query compared with the per-id find-hook path, and malformed ids.
- `mergeHooks.test.ts`, `i18nBackend.test.ts` (labels and widgets per request), `perfResourceBuilds.test.ts` (form and table built once per request, pages), `perfNavigationBadges.test.ts`, `controllerErrors.test.ts`.
