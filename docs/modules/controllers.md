# Panel controllers

## Purpose

These are the HTTP handlers behind the panel's JSON API: resource schemas, CRUD, list, export, widgets, actions, relations, global search, pages and media. They also hold the access layer every handler shares: resource capabilities, plugin filter hooks, the record-level `dataFilter`, and checking client list queries against the table. Requests reach them through the composed pipeline in `src/http/pipeline.ts`; adapters and middleware are covered in `http.md`. The resource operations they call are in `resource.md`.

## Files

- `src/http/pipeline.ts`: `buildPanelRouteTable` (`:207-351`) is the route table, and `composePanelHandler` (`:139-172`) builds each route's step chain.
- `src/panel/controllers/CrudController.ts`: create, findById, list, widgets, export, update, bulk delete, actions, and `buildListParams` (`:340`).
- `src/panel/controllers/RelationController.ts`: relation metadata, related list, related create, and the 400 stub for relation updates.
- `src/panel/controllers/SchemaController.ts`: the form and table schema endpoints, with `hasHandler` and the capabilities.
- `src/panel/controllers/SearchController.ts`: global search.
- `src/panel/controllers/PageController.ts`: page JSON plus widget data (and resolved widget colours), and form block submits (`handleBlockSubmit`).
- `src/panel/actionState.ts`: action `visible`/`disabled` conditions per record (`actionStatesFor`, `actionAllowedFor` / `actionsAllowedFor` + `actionsNamed` (every action of a name), header action states, `withoutWritingActions`), `ROW_ACTIONS_KEY = '__actions'`.
- `src/panel/actionDownload.ts`: `ActionResponse.download` checks and encoding (`serializeActionDownload`, `sanitizeDownloadFilename`, the content-type allowlist, 10 MB cap).
- `src/panel/perRequestOptions.ts`: per-request select options of a table (`resolveTableOptions`: select filters and action forms), `actionBuilderFor`, `optionsContextOf(req)`; the form walker is `src/formbuilder/perRequestOptions.ts`.
- `src/panel/controllers/MediaController.ts`: the upload, delete and private-file routes (details in `media.md`).
- `src/panel/controllers/utils.ts`: `getPanelResource(req)` throws if `resolveResource` did not run.
- `src/panel/access.ts`: `getFilteredCapabilities`, `getFilteredCapabilitiesBySlug`, `checkOperationAccess`.
- `src/panel/recordAccess.ts`: `applyUserFormSchema`, `filterRecordFor`, `authorizeRecordIds`.
- `src/panel/listQuery.ts`: `sanitizeListQuery`, `listedFields`, `DEFAULT_MAX_PER_PAGE`.
- `src/panel/export.ts`: the `Exporter`, `ExportContext` and `ExportResult` types.
- `src/panel/request.ts`: deprecated v1 aliases `KratosJsRequest`, `KratosJsResponse` and `KratosJsRequestHandler`.
- `src/panel/enrichFormSchema.ts`: `enrichFormSchemaRelationships` and `buildEntityResourceSlugMap`.
- `src/panel/mediaUpload.ts`: `uploadMedia()`, the single upload code path (`panel.uploadMedia`).
- `src/panel/PanelHooks.ts`: hook types and the `PanelHooks` registry (`:115-126`).

## Public API (from `src/index.ts`)

None of the controllers are exported; they are internal. The exports are:

- `KratosJsRequest`, `KratosJsResponse`, `KratosJsRequestHandler` (deprecated) at `index.ts:12`.
- `UploadMediaOptions`, `UploadMediaResult` at `index.ts:5`.
- `Exporter`, `ExportContext`, `ExportResult` at `index.ts:417`. The signature is `Exporter = (rows, columns, { resourceSlug, resourceLabel? }) => { content, contentType, filename }`, and an exporter is registered with `panel.registerExporter(format, fn)` (`Panel.ts:1547`).
- The hook types at `index.ts:418-432`: `MetadataFilterHook, SchemaFilterHook, PageBlocksFilterHook, PageAccessCheckHook, DataFilterHook, CapabilitiesFilterHook, ActionAccessCheckHook, MediaHookContext, MediaAccessCheckHook, MediaHooks, MediaHookHandler, DataOperation, ResourceCapabilities`.
- `ActionRequest`, `ActionResponse`, `ActionHandler`, `ActionHandlerData` at `index.ts:213-224`.

## Route table

Paths are prefixed with `panel.getBasePath()` (`pipeline.ts:228`). Routes are registered in table order, and that order is the match precedence. Custom `panel.route()`/`registerRoute()` routes are placed **before** this table (`Panel.ts:2897`).

Every route runs the same chain (`pipeline.ts:144-171`): ORM context → locale context → `panel.getMiddleware()` → auth → (resolveResource) → full request context → handler. In the table, "auth req" means `authMiddleware`. **It is only added when an auth manager is configured** (`pipeline.ts:157`). Without auth, every "auth req" route is open.

| Method | Path                                              | Handler                                                       | Auth           | Access checks in the handler                                                                                                                                                                             |
| ------ | ------------------------------------------------- | ------------------------------------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/meta`                                           | inline → `panel.getMetadata` (`pipeline.ts:242`)              | optional       | `metadataFilter` (see `panel.md`)                                                                                                                                                                        |
| GET    | `/meta/badges`                                    | inline → `panel.getBadges` (`:251`), `?resources=a,b&pages=c` | optional       | see `panel.md`                                                                                                                                                                                           |
| \*     | `/auth/*`                                         | `authManager.getRouteDefinitions()` (`:268-279`)              | none           | see `auth.md`                                                                                                                                                                                            |
| GET    | `/pages/:page`                                    | `PageController.handlePageData`                               | req            | `pageAccessCheck`, `pageBlocksFilter`                                                                                                                                                                    |
| POST   | `/pages/:page/blocks/:block/submit`               | `PageController.handleBlockSubmit` (FormBlock `onSubmit`)     | req            | `pageAccessCheck`, the block survives `pageBlocksFilter` (else 404), the block's form validates the body                                                                                                 |
| POST   | `/global-search`                                  | `SearchController.handleGlobalSearch`                         | req            | read (`canView`) for each resource not `globallySearchable = false`, `tableSchemaFilter`, `dataFilter('list')`, `onRead('search')`                                                                       |
| POST   | `/media/upload`                                   | `MediaController.handleUpload` (upload body limit)            | req            | `mediaUploadAccessCheck` (see `media.md`)                                                                                                                                                                |
| POST   | `/media/delete`                                   | `MediaController.handleDelete`                                | req            | `mediaDeleteAccessCheck`, or else a valid receipt                                                                                                                                                        |
| GET    | `/media/file/:bucket/:token`                      | `MediaController.handlePrivateFile`                           | none           | the signed URL (local adapter only)                                                                                                                                                                      |
| GET    | `/:resource/schema/form`                          | `SchemaController.handleFormSchema`                           | req + resource | **none** (capabilities are only reported)                                                                                                                                                                |
| GET    | `/:resource/schema/table`                         | `SchemaController.handleTableSchema`                          | req + resource | **none** (capabilities are only reported)                                                                                                                                                                |
| POST   | `/:resource`                                      | `CrudController.handleCreate`                                 | req + resource | `canCreate`                                                                                                                                                                                              |
| GET    | `/:resource/relations`                            | `RelationController.handleRelations`                          | req + resource | related `canView`, **only if `capabilitiesFilter` is set**                                                                                                                                               |
| POST   | `/:resource/:id/relations/:relationName/list`     | `RelationController.handleRelationData`                       | req + resource | parent `canView`, related `canView`, parent `dataFilter('findById')`                                                                                                                                     |
| POST   | `/:resource/:id/relations/:relationName`          | `RelationController.handleCreateRelation`                     | req + resource | parent `canView`, related `canCreate`, parent `dataFilter('findById')`                                                                                                                                   |
| PATCH  | `/:resource/:id/relations/:relationName/:pivotId` | `RelationController.handleUpdateRelation`                     | req + resource | always 400 `relation.update_unsupported`                                                                                                                                                                 |
| POST   | `/:resource/media/upload`                         | `MediaController.handleUpload`                                | req + resource | `canCreate \|\| canEdit`, plus the upload hook                                                                                                                                                           |
| POST   | `/:resource/media/delete`                         | `MediaController.handleDelete`                                | req + resource | `canCreate \|\| canEdit`, plus the delete hook or receipt                                                                                                                                                |
| GET    | `/:resource/:id`                                  | `CrudController.handleFindById`                               | req + resource | `canView`, find hooks, `dataFilter('findById')`                                                                                                                                                          |
| POST   | `/:resource/list`                                 | `CrudController.handleList`                                   | req + resource | `canView`, `tableSchemaFilter`, `dataFilter('list')`                                                                                                                                                     |
| POST   | `/:resource/widgets`                              | `CrudController.handleWidgets`                                | req + resource | `canView`, `tableSchemaFilter` (widgets), `beforeList`                                                                                                                                                   |
| POST   | `/:resource/export`                               | `CrudController.handleExport`                                 | req + resource | `canView`, `exportable()`, the action must be an `exportsTo(format)` action (required when the table has one), `actionAccessCheck`, its `visible`/`disabled`, `dataFilter('export')`, `onRead('export')` |
| POST   | `/:resource/update/:id`                           | `CrudController.handleUpdate`                                 | req + resource | `canEdit`, find hooks, `dataFilter('update')`                                                                                                                                                            |
| POST   | `/:resource/bulk-delete`                          | `CrudController.handleDelete` (`{ ids }`)                     | req + resource | `canDelete`, find hooks, `dataFilter('delete')`                                                                                                                                                          |
| POST   | `/:resource/actions`                              | `CrudController.handleAction`                                 | req + resource | `canView` (+ `canEdit` for `.writes()`), declared in the filtered table, `actionAccessCheck`, `dataFilter('action', { action })` on targets, `visible`/`disabled` per target                             |

A "resource" route answers 404 `resource_not_found` for an unknown slug (`pipeline.ts:111-127`).

## Access layer

- **Capabilities** (`access.ts:11-30`): the resource's `getCanCreate/Edit/Delete/View()` (each true unless set to `false`), passed through `panel.hooks.capabilitiesFilter(caps, slug, user)` when one is registered. `checkOperationAccess(panel, res, op, user)` (`:55-90`) maps `create→canCreate`, `read→canView`, `update→canEdit` and `delete→canDelete`. A refusal carries the 403 message `core:access.operation_disabled`.
- **`applyUserFormSchema`** (`recordAccess.ts:13-26`): replaces the instance's form with `formSchemaFilter(form, slug, user)`. Writes then validate against that form, and `findById` answers filter through it. Create, findById, update and relation create call it. **List does not**, because it uses the table.
- **`filterRecordFor`** (`recordAccess.ts:32-42`): passes one record through `dataFilter`, and returns `null` when the hook drops it.
- **`authorizeRecordIds`** (`recordAccess.ts:63-92`): de-duplicates and stringifies ids and drops `null`, `undefined` and `''`. It loads them with `resource.findManyById` (see `resource.md`); ids the find hooks hide count as missing. The found records then go through `dataFilter(op)`. **If any record is dropped, the result is `{ ids: [], denied: true }`** and the whole request is refused (`:88-90`). `rows` holds the full rows only on the path without find hooks.
- **Panel filter hooks are single-slot.** Each `register*Hook` assigns a single field (`Panel.ts:2653-2748`), so a second plugin registering `dataFilter`, `capabilitiesFilter` and so on **replaces** the first.

### `dataFilter(records, slug, operation, user, details?)`: the operation names used

`dataFilter` gets **stored rows** (every column on by-id reads; on lists the list projection: columns + `extraFields`). `authorizeRecordIds` passes the full rows. After `dataFilter` the read endpoints call `resource.runOnRead(operation, rows)` (`'view'`, `'list'`, `'relation'`, `'export'`, `'search'`), then formatters/media, then cut the answer with `formFields` / `tableColumns`.

| Where                                              | operation               | when records are dropped                                               |
| -------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------- |
| `GET /:resource/:id` (`CrudController.ts:150-162`) | `findById`              | 403 `record.access_denied_view`                                        |
| create answer (`:94`)                              | `findById`              | the record is **still created**, and the reply is `201 { data: null }` |
| update target (`:529`)                             | `update`                | 403 `record.access_denied_update`                                      |
| update answer (`:555`)                             | `findById`              | `data: null`                                                           |
| bulk delete (`:606-621`)                           | `delete`                | any drop → 403 for all. None found → 404                               |
| actions with `recordIds`                           | `action` (`{ action }`) | any drop → 403 `action.no_permission_bulk`. None found → 404           |
| list                                               | `list`                  | rows removed, `total` kept, `totalIsApproximate: true`                 |
| export, both paths                                 | `export` (`{ format }`) | rows removed silently                                                  |
| relation parent (`RelationController.ts:49-60`)    | `findById`              | 403                                                                    |
| relation list                                      | `list`                  | rows removed, `total` kept, `totalIsApproximate: true`                 |
| relation create answer (`:241-242`)                | `findById`              | the reply is `data: {}`                                                |
| global search (`SearchController.ts:101-103`)      | `list`                  | rows removed                                                           |
| widgets, page widgets                              | —                       | **never called**                                                       |

`DataOperation` also contains `'create'` and `'read'` (`PanelHooks.ts`), but no controller passes either. `'action'` and `'export'` are new in 5.0 (Gamnoid #31, #12).

**`requireSearch()` tables** (Gamnoid #17): list, relation list and export without a `search` (and without a key filter `filters.id`/`_id`, how a relation select loads the records it shows: `searchGiven()` in `listQuery.ts`) answer `needsSearchAnswer(perPage)` (`listQuery.ts`: `{ data: [], pagination: { total: 0, … }, needsSearch: true }`) before any hook or read; export sends an empty file. `buildListParams`, the relation list and global search pass `searchModes` from `searchModesOf(tableSchema)`.

## List query parsing (`listQuery.ts:104-179`)

`sanitizeListQuery(visibleTableSchema, body)` is called with the table **after** `tableSchemaFilter`. Callers are list and widgets (through `buildListParams`), export, and the relation list.

- `page`: `parseInt`, kept only when ≥ 1 (`:109-110`). Otherwise it is absent and the adapter default applies.
- `perPage`: `parseInt`, clamped to `[1, max]`. `max = max(100, ...recordsPerPageOptions, ...paginationPageOptions, recordsPerPage)` (`:111-120`, `DEFAULT_MAX_PER_PAGE = 100` at `:5`). The relation list defaults to `page 1` and `perPage 10` (`RelationController.ts:147-148`).
- `search`: non-blank strings only, cut to 200 chars (`:7`, `:123-125`). Global search trims and cuts to 200, and stops below 2 chars (`SearchController.ts:9`, `:34-37`).
- `sort`: accepted when the value is the name or the `sortColumn` of a `sortable` column, or `defaultSort.column`. Anything else is **ignored silently** and the table default applies (`:128-138`). `sortDirection` is `'desc'`, or else `'asc'`.
- `filters`: must be a plain object. Each non-empty key must be a declared non-queryBuilder filter or `id`/`_id` (`KEY_FILTERS`, `:9`), or the request gets **400 `ValidationError` rule `list_query`** (`:25-33`). A value must be a scalar, an array of scalars, or `{from,to}` of scalars. A custom filter (`type === 'custom'` or one with a `component`) may also send an object, as long as no key starts with `$` (checked to depth 5, `:36-62`).
- `queryBuilders`: a client `__alwaysApplied` is ignored. `__activeTab` must equal one of `table.tabs[].queryBuilder` by `JSON.stringify` (else 400), and the **server's copy** is used (`:162-168`). Any other key must be a declared `queryBuilder` filter, and every rule (`or` groups included, depth 5) must target one of its `constraints` with scalar or array-of-scalar values (`:65-84`).
- `buildListParams` (`CrudController.ts:340-374`) then adds `__alwaysApplied = tableSchema.queryBuilder` and `populate`. It sets `select = listedFields(table)` (columns plus `extraFields`), adds `skipCount` when the table uses `simplePagination` and passes `grouping`. It also removes the search fields of columns hidden from the user (`hiddenColumnSearchFields`, `:38-54`).
- Export: `MAX_EXPORT_ROWS = 10000` (`:386`). It forces `page 1, perPage 10000` after sanitising, and `recordIds` is cut to 10000 (`:451`).

## Per-controller notes

- **Create and update** (`CrudController.ts:66-121`, `:502-578`): media fields are transformed for storage before the save. On update, replaced or removed files are deleted only **after** a successful update (`:549`). The reply is `{ data, message, metadata: { recordTitle?, refreshBadges: true } }` with the header `X-KratosJs-Refresh-Badges: true`, and navigation badges for the slug are invalidated.
- **Actions** (`handleAction`): the body is `{ action, data: { recordIds, formData } }`. `data` is required even for header actions (400). An action that has a handler but is not in the table's `actions`, `bulkActions` or `headerActions` after `tableSchemaFilter` gets 403. Then, in order: `actionAccessCheck`; an action declaring `.writes()` needs `checkOperationAccess('update')` (403, `read_only` included); `formData` is validated with `SchemaValidator.validateCreate` against the action's form **with its per-request select options resolved** (`resolveFormOptions`); target records are authorized (`dataFilter('action', { action })`); a row or bulk action with no target records (no `recordIds`) is refused with 400 `records_required` unless a header action of that name exists (its conditions were evaluated without a record before 5.0, wave 6); the `visible`/`disabled` conditions of **every** row, bulk and header action of that name (`actionsNamed`; the body names no kind) must hold for every target record (no target: once without a record), else 403 `core:action.not_available`; a `.writes()` on any of them needs `canEdit`. List answers merge same-name states the same way (`actionStatesFor`: visible if all are, disabled if one is). The handler is the resource's static `actions()[name]`, else the inline `Action.action()` handler of the first action of that name that has one (`inlineActionHandler`, `src/panel/actionState.ts`; W7: before, an inline handler answered 404 `handler_not_found`); none → 404. The handler gets `{ records, formData, user, request, em }`. A handler returning `undefined` is `{ success: true }`; `success: false` is 400; a `download` is checked and encoded by `serializeActionDownload` (500 when over 10 MB or malformed) and answered as `download: { filename, contentType, base64, size }`.
- **Action state in answers**: list and relation list rows get `__actions: { [name]: { visible, disabled } }` for the offered row/bulk actions that have conditions (from the rows after `dataFilter`/`onRead`, before formatters). `GET /:resource/:id?actions=1` adds `metadata.actions` for the record (only when asked: it builds the table). The table schema drops header actions hidden for the user (`record` undefined) and marks disabled ones `disabled: true`.
- **Export** (`:384-497`): a table with `exportable(false)` gets 403 `export_disabled` first, for every exporter. The default format is `csv`. A missing exporter gives 400. The client's `action` must be a header or bulk action with `export === format`, or the request gets 403. Without an `action` it runs as `'export'` for `actionAccessCheck`, but only when the table has no export action for that format: otherwise 400 `export_action_required` (a plain export would skip those actions' conditions and `requireFreshAuth()`; the admin client always names the action). A named export action's `visible`/`disabled` conditions must hold (`actionsAllowedFor`: each selected row, or once without a record), else 403 `core:action.not_available`. Only the visible columns are sent (`:483`).
- **Widgets** (`handleWidgets`): `body.names` narrows the set. Only the widgets left in the `tableSchemaFilter` output run. `prepareList` runs `beforeList` so that widgets can read `getRequestContext().listParams`. A widget that throws answers `null`. `colors: { [name]: class }` carries each widget's colour for its data (`Widget.resolveColor`, Gamnoid #10).
- **Schema** (`SchemaController.ts`): both endpoints add `hasHandler` to the actions, drop `.writes()` actions when the user lacks `canEdit`, and resolve per-request select options (select filters, action forms, the form's own selects).
- **Pages** (`handleBlockSubmit`): rebuilds `Page.blocks()`, finds the `FormBlock` by name (tabs included, `Block.getChildBlocks()`), checks the serialized blocks after `pageBlocksFilter` still hold it, validates with the block's form (per-request options resolved), runs `onSubmit({ data, user, em, request })`, serializes returned `blocks` through `pageBlocksFilter` and computes their widget data. Answer `{ message, redirect?, blocks?, widgetData? }`. The page answer sets `submitUrl = pages/<slug>/blocks/<name>/submit` on form blocks with `onSubmit` and no own `submitUrl`, and resolves widget colour functions onto widget blocks. The form endpoint copies the table's row `actions` onto the form schema, runs `tableSchemaFilter` and then `formSchemaFilter`, and `enrichFormSchemaRelationships` fills a missing `relationship.resource` slug on `select` fields from MikroORM metadata (`enrichFormSchema.ts:30-78`). If there is no ORM or no metadata, the schema is returned unchanged. The reply is `{ resource, schema, canCreate, canEdit, canDelete, canView }`.
- **Relations** (`RelationController.ts`): `resourceApiUrl` is built from `req.protocol://req.host + basePath` (`:92`). On relation create, the foreign key is set server-side with `create(..., { assign: { [foreignKey]: parentRecord[localKey || 'id'] ?? id } })` (`:235-238`).
- **Search** (`SearchController.ts`): it looks at resources with `globallySearchableAttributes`, 4 at a time (`:11`), 5 results each (`:13`). Only attributes that are visible table columns are searched (`:88-91`). It searches through `resource.list()`, so `beforeList`/`afterList` run. Titles and featured images come from a second `findByIds` that loads the full rows. A resource whose search throws is logged and left out, unless it is a refusal (see Gotchas).
- **Pages** (`PageController.ts`): it builds a widget-name index across every resource's `widgets()` once per request, where the first resource wins (`:52-65`). It recurses into `tabs` blocks. A widget that is not found or that fails gives `null`.

## Gotchas

- **List rows carry only columns plus `extraFields`.** `dataFilter`, `afterList` and `onRead` on a list see only those fields; an ownership check on `ownerId` needs it in `extraFields`. By-id reads carry every column.
- **After `dataFilter` removes rows `total` is an upper bound** (`totalIsApproximate: true`). Scope with the `scope` hook for exact counts.
- **Global search titles** (`SearchController.searchResource`): the record title (`recordTitleAttribute`, a field name or a function) and the featured image are computed from the full row **without the columns the user's table hides** (`tableSchemaFilter`): a title attribute naming a hidden column gives no title (the id is shown), a title function gets the row without it (wave 6). Test: `exportVisibleColumns.test.ts`.
- **Refusals keep their status.** An `onRead` refusal answers the request with its error, global search included (`SearchController` rethrows it, and a list hook's `HttpError` other than 403/404; a 403/404 or a non-HTTP error only leaves that resource out). "Export selected" answers 403 when `dataFilter('export')` removes a selected row (the export of the list just leaves rows out, like the list). Selected ids that are not found (or out of scope) are left out, as for actions.
- **Widgets ignore `dataFilter`.** Widget aggregates include rows that `dataFilter` would hide (`CrudController.ts:309-327`, `PageController.ts:72-75`).
- A handler result with `success: false` gives 400 with its message; returning nothing is a success (5.0; it was a 500).
- **Actions need only `canView` unless they declare `.writes()`.** A resource with `canEdit = false` (or `readOnly`) can still run actions that do not declare `.writes()`. Per-record checks: `dataFilter('action')` and the action's `visible`/`disabled` conditions.
- **Action conditions see list rows on lists** (columns + `extraFields`), whole rows on execution: a condition reading a field outside the list projection is evaluated with `undefined` in the list answer.
- **`readOnly` resources keep their write routes**; they answer 403 `read_only` (from `getFilteredCapabilities` and `Resource.assertWritable`). Any write's database permission error (pg `42501`, mysql `1142`) is 403 `read_only` too.
- **`GET /:resource/relations` does not check `canView`** without a `capabilitiesFilter` (`RelationController.ts:74`). It still lists relations to resources with `canView = false`. The schema endpoints never refuse.
- **Auth is not enforced without an auth manager.** Without `panel.auth(...)`, routes marked `auth: 'required'` get no auth step (`pipeline.ts:157`).
- `excluded` resources still get every API route (`resolveResourceStep` only looks the slug up, `pipeline.ts:114`).
- In `handleAction`, when `refreshBadges` is set the badges are invalidated twice: all of them (`undefined`), then the slug again (`CrudController.ts:760-762`). This is harmless but redundant.

## Tests

Run one file with `npx vitest run test/<name>.test.ts`.

- `listQuerySecurity.test.ts`: filters, operators, tabs, sort, the `perPage` cap, the global search hooks.
- `relationSearchAccess.test.ts`: relation and search access, `capabilitiesFilter`, the export action check.
- `writeAuthorization.test.ts`: update, delete and action scoping with `dataFilter`, `formSchemaFilter`, the relation foreign key.
- 5.0 theme C: `actionVisibility` (#7, `.writes()`), `actionDownload` (#6, undefined result), `widgetColor` (#10), `asyncSelectOptions` (#43), `formBlockSubmit` (#5).
- 5.0: `dataOperations`, `onReadHook`, `scopeChannel`, `scopeHook` (every read path + update/delete under the `scope` hook), `hooksSeeStoredRows` (incl. hidden/lazy secrets never reach hooks), `listTotalApproximate`, `readOnlyResource`, `searchModes`.
- `exportVisibleColumns.test.ts`, `perfBatchRecords.test.ts`, `findManyIds.test.ts`, `perfTableWidgets.test.ts`, `perfSimplePagination.test.ts`, `perfRelationFilters.test.ts`, `perfListProjection.test.ts`, `perfResourceBuilds.test.ts`.
- `formSchemaRelationships.test.ts` (enrich), `controllerErrors.test.ts`, `panelHttp.test.ts` (the route pipeline, custom-route precedence), `mediaController.test.ts`, `panelUploadMedia.test.ts` (media, see `media.md`).
