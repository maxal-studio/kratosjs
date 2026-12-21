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

`slug` and `entity` are required: `_registerResource` throws without them (`Panel.ts:2466-2475`). The optional statics are `label`, `pluralLabel`, `icon`, `navigationGroup`, `navigationSort`, `recordTitleAttribute` (a string or `(record) => string`, HTML allowed), `globallySearchableAttributes`, `recordFeaturedImageAttribute`, `hidden` (removes it from the nav only), `excluded` (no React route; its API routes are still registered), `canCreate/canEdit/canDelete/canView`, `getNavigationBadge?()` and `navigationBadgeTtl`.

Overridable methods and their defaults:

| method        | default                           | line   |
| ------------- | --------------------------------- | ------ |
| `form()`      | `FormBuilder.make().schema([])`   | `:154` |
| `table()`     | `TableBuilder.make().columns([])` | `:162` |
| `actions()`   | `{}` (name → `ActionHandler`)     | `:172` |
| `relations()` | `[]` (`RelationConfig[]`)         | `:182` |
| `widgets()`   | `[]`                              | `:192` |
| `hooks()`     | `{}` (`ResourceHooks`)            | `:202` |

Helpers: `getPanel()`/`setPanel()` (`:209-219`), `getContext()` (AsyncLocalStorage, `:229`), `getLabel()`/`getPluralLabel()` (`:250-264`), `getCan*()` (`:308-334`), `getSearchableFields()` (`:342`), `hasForm()`/`hasTable()`/`hasActions()`/`hasRelations()`, `getRelations()` (`:390`), `computeRecordTitle(record)` (`:429`), `getGloballySearchableAttributes()` (`:454`), `getRecordFeaturedImage(record)` (`:463`).

### Page (`Page.ts`)

The statics are `slug`, `label`, `icon`, `navigationGroup`, `navigationSort`, `hidden`, `excluded`, `getNavigationBadge?()` and `navigationBadgeTtl`. `static async blocks(): Promise<Block[]>` returns `[]` by default (`:104`). `static async toJSON()` (`:111`) returns `{ slug, label, icon, navigationGroup, navigationSort, blocks }`, without `hidden`/`excluded`. Registering a duplicate page slug throws (`Panel.ts:2457`). Serving and widget execution: see `controllers.md` (PageController) and `blocks.md`.

## Lifecycle and hooks

Hook names (`resource/types.ts:301-321`) are all arrays of `(ctx: HookContext) => void | Promise<void>`. They run sequentially in order (`Resource.ts:107-114`) and an error propagates.

| operation (`ctx.operation`) | order                                                                                                                                                                                                                                                         | file:line             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| `create`                    | `beforeValidate` → `SchemaValidator.validateCreate` → merge `options.assign` → `afterValidate` → `beforeCreate` → `adapter.create` → `filterFields(form)` → `afterCreate`                                                                                     | `Resource.ts:194-228` |
| `update`                    | `adapter.findById` (sets `output.previous`) → `beforeValidate` → `validateUpdate(form, data, previous)` (or the TableValidator branch, see Gotchas) → `afterValidate` → `beforeUpdate` → `adapter.update` → `filterFields` → `output.changes` → `afterUpdate` | `:239-289`            |
| `findById`                  | `beforeFindById` (may rewrite `input.ids[0]`) → `adapter.findById` → `null` if missing → `filterFields(form)` → `afterFindById`                                                                                                                               | `:296-324`            |
| `list`                      | `beforeList` (may replace `input.params`) → `adapter.list` → set `requestContext.databaseAdapter/listParams` → `TableValidator.filterColumns` → `afterList`                                                                                                   | `:385-419`            |
| `list` (via `prepareList`)  | only `beforeList`, then sets `listParams` and returns the params. Used by `POST /:resource/widgets`                                                                                                                                                           | `:428-441`            |
| `listRelated`               | `beforeListRelated` → `adapter.listRelated` → set `listParams` → `filterColumns` → `afterListRelated`                                                                                                                                                         | `:449-478`            |
| `delete`                    | `beforeDelete` (ids only) → `adapter.delete` → `output.records = result.deleted` → `afterDelete`                                                                                                                                                              | `:485-504`            |
| `action`                    | `beforeAction` → `handler(handlerData)` → `output.action = result` → `afterAction`                                                                                                                                                                            | `:515-545`            |

`onError`: `runOperation` (`:123-133`) wraps each operation. If anything throws (a hook, the adapter, validation or an action handler), `onError` runs exactly once with a copy of the context plus `ctx.error`, and then the error is rethrown. An error thrown inside an `onError` handler is logged and swallowed (`:169-181`).

### HookContext (`resource/types.ts:214-290`, built at `Resource.ts:138-163`)

- `resourceClass`, `adapter`, `operation` (`'create'|'update'|'delete'|'list'|'listRelated'|'findById'|'action'`).
- `input`: `{ data?: any[]; ids?: string[]; params?: QueryParams }`. These are always arrays: create and update use `data: [payload]`, and ids are stringified.
- `output`: `{ records: any[]; previous?: any[]; changes?: Record<field,{from,to}>; action?: any }`.
- `user`, `context` (the `RequestContext`), `request` (`KratosRequest`) and `ip` all come from the AsyncLocalStorage request context, so they are undefined outside a request.
- `em`: a **non-enumerable getter** that returns the request's forked EM, or else `adapter.getEm?.()` (`:157-161`).
- `action?: { name, formData }`, only for `operation === 'action'`.
- `error`, only in `onError`.

### Hook sources and merging

- Static `hooks()` are merged with plugin hooks from `panel.registerResourceHooks(ResourceClass, hooks)` once, at registration (`Panel.ts:2490-2492`). The static hooks run first.
- `registerResourceHooks` can be called before or after registration (`Panel.ts:2577-2590`).

### Actions

`ActionHandler = (data: ActionHandlerData) => Promise<ActionResponse>` (`src/panel/types.ts:31`; exported with `ActionHandlerData`, `ActionResponse`, `ActionRequest`, `RegisteredResource` at `index.ts:213-224`). `ActionHandlerData` is `{ records?, formData?, user?, request?, em? }` and `ActionResponse` is `{ success, message?, data?, redirect?, refreshBadges? }` (`types.ts:12-45`). The handler map comes from `ResourceClass.actions()` and is **captured once at registration** (`Panel.ts:2487`). Row, bulk and header actions all go through `Resource.runAction`. For which records are loaded and which access checks apply, see `controllers.md`.

## findById / findManyById

- `findById` returns **only the form's fields plus `id`/`_id`** (`SchemaValidator.filterFields`, `Resource.ts:314-316`; `SchemaValidator.ts:128`). Any stored property not in the form is absent, including a primary key named something other than `id`/`_id`, and including any field a plugin's `formSchemaFilter` removed (the controllers call `applyUserFormSchema` first).
- `findManyById(ids)` (`:342-377`):
    - Without find hooks (`hasFindHooks()` is false, `:330`), it does one `adapter.findByIds(ids)` query. It keys rows by `String(row[pk] ?? row.id ?? row._id)` and returns `records` (form-filtered) plus `fullRecords` (whole rows), so callers skip a second load.
    - With `beforeFindById`/`afterFindById` hooks, it calls `findById` for each id, in chunks of `FIND_CONCURRENCY = 20` (`:24`). It keys results by the **requested** id string, and `fullRecords` is undefined.
    - **The try/catch at `:365-369` swallows every error from `findById`.** That covers a `ForbiddenError` thrown by a `beforeFindById` scope hook, a `ValidationError`, a malformed-id cast error from the adapter and a DB outage: each such id simply counts as "missing". `onError` hooks still fire for each one, because `findById` runs inside `runOperation`.

## Config / defaults

- `canCreate/canEdit/canDelete/canView`: each is true unless explicitly `false` (`BaseResource.ts:308-334`). A panel `capabilitiesFilter` hook may override all four per user (`src/panel/access.ts:17-27`).
- Labels: `getLabel()` returns `label`, or else the slug capitalised **with its last character cut off** (`:253`). `getPluralLabel()` returns `pluralLabel`, or `label + 's'`, or the capitalised slug (`:259-264`).
- `getRelations()`: `type` is always `'hasMany'`. Label, plural label and icon default to the related resource's. `relatedKey` defaults to `'_id'` (`:402`).
- `getSearchableFields()`: columns with `searchable: true`, using `searchColumns` when it is set, de-duplicated (`:342-361`).
- `QueryParams` (`types.ts:63-89`): `page, perPage, search, searchFields, sort, sortDirection, filters, queryBuilders, populate, select, skipCount, grouping`. The client-side limits are applied in `listQuery.ts` (see `controllers.md`).

## Gotchas

- **Plugin hooks get duplicated by `registerResourceHooks` after registration** (`Panel.ts:2586`): it sets `registered.hooks = mergeHooks(registered.hooks, merged)`, where `merged` already holds every hook set previously registered for the class. A second call after registration therefore re-adds the first set, so those handlers run twice.
- **A duplicate resource slug silently replaces the earlier one** (`Panel.ts:2498`, `_resources.set` with no check). Pages throw instead (`:2457`).
- `actions()` and `hooks()` are read **once at registration, outside any request** (`Panel.ts:2487-2492`). They cannot branch on `getContext()`. By contrast, `form()`, `table()` and `widgets()` are built per request (`Panel.ts:2512-2550`).
- **The `TableValidator` branch of `update` is dead for panel-created instances.** `update` uses `if (this.formSchema)` (`Resource.ts:252`), but `FormBuilder.toJSON()` always returns an object (`src/formbuilder/form/FormBuilder.ts:55-59`). So every update, including an inline editable-column toggle, validates against the **form**, and a field that is not in the form is dropped silently (`SchemaValidator.ts:74`). The same applies to `create` (`:199`).
- `Resource.update()` loads `previous` through `adapter.findById` directly (`:244`). That **bypasses** `beforeFindById` scoping, and the update does not stop when the record is missing. The HTTP controller checks scope beforehand. Code that calls `resource.update()` directly does not get that check.
- `findById` returns `null` **without** running `afterFindById` when the adapter finds nothing (`:308-310`). A hook that sets `ctx.input.ids = ['']` falls back to the original id (`:304`, `||`).
- `findManyById` keys differ between the two paths. Without hooks the key is `String(row[pk])` (`:351`); with hooks it is the requested id. A requested id whose string form differs from the stored key (for example `'007'` against `7`) is dropped silently on the no-hook path when callers do `records.has(id)`.
- `list` and `listRelated` skip `filterColumns` when the page is empty (`:406`, `:466`). Hooks can change rows but **not `pagination`**: the adapter's pagination is returned as is (`:414-417`).
- **`beforeList` hooks do NOT run for relation tables**, which run `beforeListRelated` instead (`:453`). An app that scopes tenants in `beforeList` must also scope in `beforeListRelated`.
- `delete` hooks only see `input.ids`. Rows are not loaded beforehand, and `output.records` is whatever `adapter.delete` returns (`:496`).
- `ctx.em` is non-enumerable: `{ ...ctx }` loses it. `runOperation` copies descriptors for that reason (`:128`).
- `computeRecordTitle` with a string attribute returns `record[attr] || undefined` (`BaseResource.ts:436`), so a title value of `0` or `''` becomes `undefined`.
- `hasForm()`, `hasTable()`, `getSearchableFields()` and `hasActions()` rebuild `form()`, `table()` or `actions()` on every call. They bypass the per-request build cache (`BaseResource.ts:342-384`).

## Tests

Run one file with `npx vitest run test/<name>.test.ts`.

- `resourceHooks.test.ts`: hook order, `onError` fires once, the EM in `onError`, actions, `listRelated` using its own hooks, validation before `before*`.
- `writeAuthorization.test.ts`: locked or hidden fields, `formSchemaFilter`, `output.changes`, find-hook and `dataFilter` scoping of update, delete and actions, the relation foreign key `assign`.
- `perfBatchRecords.test.ts`, `findManyIds.test.ts`: the `findManyById` single query compared with the per-id find-hook path, and malformed ids.
- `mergeHooks.test.ts`, `i18nBackend.test.ts` (labels and widgets per request), `perfResourceBuilds.test.ts` (form and table built once per request, pages), `perfNavigationBadges.test.ts`, `controllerErrors.test.ts`.
