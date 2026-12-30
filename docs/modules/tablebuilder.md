# Module: tablebuilder (`src/tablebuilder/`)

## Purpose

Fluent builders describing a resource's list view: columns, filters, tabs, row/bulk/header actions,
pagination, grouping. `TableBuilder.toJSON()` produces the `SerializedTable` the React admin renders;
the backend re-reads that same JSON to decide what a client may sort/filter/search
(`src/panel/listQuery.ts`), which fields leave the server (`listedFields`, `TableValidator`), and
which actions exist (`CrudController.handleAction`). Action _handlers_ are not part of this module:
they come from the resource's static `actions()` map.

## Files

- `src/tablebuilder/index.ts` — barrel (re-exported from `src/index.ts`).
- `src/tablebuilder/types.ts` — `SerializedColumn/Filter/Action/Table`, `PopulateOption`, `GroupingConfig`, metric types.
- `src/tablebuilder/Column.ts` — base `Column` (name/label/state/hidden/disabled/sortable/toggleable/width/wrap/color/deeplink mixins), `formatStateUsing`, `formatStatesUsing`, `needs`, `gridSpanFull`, `configureUsing`.
- `src/tablebuilder/concerns/*.ts` — column mixins (`CanBeSearchable`, `CanBeSortable`, `CanBeToggled`, `CanFormatDate`, `CanFormatMoney`, `CanFormatList`, `CanDisplayAsBadge`, `CanHaveDeeplink`, `CanUpdateState`, `HasColor`, `HasIcon`, `HasSize`, …).
- `src/tablebuilder/table/TableBuilder.ts` — the table container.
- `src/tablebuilder/table/columns/*.ts` — `TextColumn` (`text`), `BadgeColumn` (TextColumn + `badge(true)`), `IconColumn` (`icon`, icon/iconColor may be callbacks → `iconFn`/`iconColorFn`), `ImageColumn`, `VideoColumn`, `MediaColumn` (`media`, `mediaTypeFn`/`thumbnailFn`), `ColorColumn`, `TagsColumn`, `ViewColumn` (`view`, custom client view), editable `CheckboxColumn`, `ToggleColumn`, `SelectColumn`, `TextInputColumn`; `lucideIcons.ts` icon/color types.
- `src/tablebuilder/table/filters/*.ts` — `Filter`, `SelectFilter`, `TernaryFilter`, `DateFilter`, `CustomFilter`, `QueryBuilderFilter` + `text/number/boolean/select/dateConstraint` helpers.
- `src/tablebuilder/table/tabs/TabDefinition.ts`, `tabRuleHelpers.ts` — quick-filter tabs and rule builders (`equalsRule`, `inRule`, `orRule`, `andRule`, …).
- `src/tablebuilder/table/actions/Action.ts`, `BulkAction.ts`, `ActionRegistry.ts`.
- Consumers outside the folder: `src/Panel.ts:2543-2550` (`resourceTable`), `src/panel/applyGlobalConfiguration.ts:28-44`, `src/panel/listQuery.ts` (`sanitizeListQuery`, `listedFields`), `src/panel/controllers/CrudController.ts` (list/export/actions), `src/panel/controllers/SchemaController.ts:66-110` (table schema route), `src/utils/dataFormatters.ts:12-51` (formatters), `src/adapters/database/MikroOrmAdapter.ts:284-383` (filters + search SQL).

## Public API (from `src/index.ts`)

Classes: `Column, TableBuilder, TextColumn, IconColumn, ImageColumn, VideoColumn, MediaColumn, ColorColumn, TagsColumn, ViewColumn, BadgeColumn, CheckboxColumn, ToggleColumn, SelectColumn, TextInputColumn, Filter, SelectFilter, TernaryFilter, DateFilter, QueryBuilderFilter, CustomFilter, Action, BulkAction, ActionRegistry`; constraint helpers `textConstraint, numberConstraint, booleanConstraint, selectConstraint, dateConstraint`; rule helpers `equalsRule … notInRule, orRule, andRule`; types `SerializedTable, SerializedColumn, SerializedAction, SerializedFilter, MediaType, MediaTypeFn, ThumbnailFn, TabDefinition, PopulateOption, GroupingConfig, MetricDefinition, …Metric, Constraint, Operator, FiltersLayout, IconName, IconColor, FormatterFn, BatchFormatterFn`.

### TableBuilder (`table/TableBuilder.ts`)

`columns([])`, `filters([])`, `tabs([{key,label,icon?,queryBuilder,default?}])`, `queryBuilder(rules)` (always-applied rules, added on the server as `__alwaysApplied` by `withOwnRules`, `listQuery.ts`), `actions([])`, `bulkActions([])`, `headerActions([])`, `defaultSort(col, dir='asc')`, `paginate(true|false|n)`, `simplePagination()` (no count query), `requireSearch()` (no rows read until a search is given; answers `needsSearch: true`, Gamnoid #17), `recordsPerPageSelectOptions([])`, `paginationPageOptions([])`, `extremePaginationLinks(n)`, `striped()`, `searchable()`, `filtersLayout('inline'|'dropdown'|'sidebar')`, `poll('10s')`, `deferLoading()`, `showColumnSettings()`, `contentGrid()`, `gridColumns(n)`, `defaultLayout('table'|'grid')`, `allowLayoutSwitch()`, `extraFields([])`, `populate([{path, fields?, populate?}])`, `grouping({by, metrics})`/`groupBy()`/`metrics()`, `exportable()`.

### Columns (`Column.ts`)

`label(str|fn)`, `hidden(cond)`, `visible(cond)`, `disabled/enabled(cond)`, `sortable(cond)` / `sortUsing(dbColumn)`, `toggleable(cond=true, hiddenByDefault=false)`, `width`, `wrap`, `color(c|fn)` / `colors({value: color})`, `deeplink({resource, id: str|(value,row)=>id | idField: 'game.id' | tab, edit?} | {page})` (exactly one of the three for a resource; validated, throws, `concerns/CanHaveDeeplink.ts`; `serializeDeeplink()` in `TextColumn`/`ImageColumn`; who may follow it and `__links`: `src/panel/cellLinks.ts`, see `controllers.md`), `gridSpanFull()`,
`formatStateUsing((value,row) => any|Promise)` (per row, rows in parallel) / `formatStatesUsing(rows => any[]|Map)` (one call per page; Map keyed by the stored key, else by the `id` earlier columns left, `dataFormatters.ts`) — mutually exclusive, last one wins. `needs('gross','tax')` (5.4) — fields the formatter reads: added to the list's `select` (`listedFields`), never serialized, never sent (unlike `extraFields`).
Searchable columns only: `searchable(cond | { mode: 'contains'|'prefix'|'exact' })` (a non-default mode is serialized as `searchMode`) / `searchUsing(['a','b->c'])` (`concerns/CanBeSearchable.ts`) — on `TextColumn`, `BadgeColumn`, `SelectColumn`, `TagsColumn`, `TextInputColumn`. Other column types have no `searchable` method.
Editable columns: `beforeStateUpdated/afterStateUpdated((newValue, record) => …)` (`concerns/CanUpdateState.ts`) — serialized with `toString()` and run in the browser (`SelectColumn.ts:60-69`, `CheckboxColumn.ts:17-22`).

### Filters

- `Filter.make(name).label(s).default(v)` (`filters/Filter.ts`). The filter **name is the entity field** filtered.
- `SelectFilter.options(Record<string,string> | async ({ user, em }) => Record)` (Gamnoid #43): any function (async, returning a promise, or sync: transpiled async code is not an `AsyncFunction`) is kept (`_optionsFn`), never called at build time, and serialized as `options: {}, asyncOptions: true`; `SchemaController.handleTableSchema` fills it per request (`resolveTableOptions`, `src/panel/perRequestOptions.ts`). `multiple()`, `placeholder()`.
- `TernaryFilter` (`nullable` default `true`, true/false labels), `DateFilter` (sends `{from, to}`), `CustomFilter.component(name).componentProps({})` (client component; structured value allowed if it has no `$` keys, `listQuery.ts:46-62`). `Filter.inUrl(bool)` (5.6): whether the list page's address keeps the value; client default select/ternary/date, `QueryBuilderFilter.constraints([...])`.
- Server semantics (`MikroOrmAdapter.ts:310-352`): `{from,to}` → `$gte from`, `$lte to` with `to` set to 23:59:59.999 **server local time**; array → `$in`; scalar → equality. Values are not checked against `SelectFilter` options.

### Actions (`actions/Action.ts`, `BulkAction.ts`)

`Action.make(name)` (row action) / `BulkAction.make(name)`; `label`, `icon`, `color`, `requiresConfirmation()`, `modalHeading()`/`modalDescription()` (both force confirmation), `form(FormBuilder)` (keeps the builder too: `getFormBuilder()`, for per-request select options), `exportsTo(format)` (client calls `POST /:resource/export` instead), `visible(cond)` / `hidden(cond)` / `disabled(cond)` with `cond = boolean | ({ record, user }) => boolean | Promise<boolean>` (Gamnoid #7; `stateFor(ctx)` evaluates them, a throwing condition = hidden), `writes()` (needs `canEdit`), `BulkAction.deselectRecordsAfterCompletion(bool=true)`. Header actions are plain `Action`s passed to `headerActions()`. Per-user hiding of a whole action is also possible with the `tableSchemaFilter` panel hook.
Serialized: `{type:'action'|'bulk-action', name, label, icon, color, requiresConfirmation, modalHeading, modalDescription, form, export?, writes?, deselectAfterCompletion?}` — conditions are **not** serialized (server-only); `SchemaController` adds `hasHandler`, removes `writes` actions without `canEdit`, and drops/marks (`disabled: true`) header actions by their condition.

**Execution** — `POST ${basePath}/:resource/actions` (`basePath` = `panel.getBasePath()`) (`src/http/pipeline.ts:348`) → `CrudController.handleAction` (`CrudController.ts:650-776`):

1. body `{ action, data: { recordIds: [], formData? } }`; missing `action` or `data` → 400.
2. handler = `registered.actions[action]` from the resource's `static actions(): Record<string, ActionHandler>` (read once at registration, `src/Panel.ts:2487`); none → 404.
3. read access; the action must appear in the (tableSchemaFilter-ed) `actions`/`bulkActions`/`headerActions` → else 403; `actionAccessCheck` hook → 403; `.writes()` → `update` access → else 403.
4. `formData` validated with `SchemaValidator.validateCreate(form, …)` after the form's per-request select options are resolved (required enforced).
5. `recordIds` authorized for **`action`** (`dataFilter('action', { action })`) and loaded whole; empty after auth → 404; the builder's `visible`/`disabled` must hold for every record (header: with no record) → else 403 `core:action.not_available`.
6. `resourceInstance.runAction` runs `beforeAction` → handler → `afterAction` resource hooks (`src/Resource.ts:515-545`).
7. Handler gets `ActionHandlerData = { records, formData, user, request, em }` and returns `ActionResponse = { success?, message?, data?, redirect?, refreshBadges?, download? }` or nothing (`src/panel/types.ts`). Anything but `success:false` → 200 `{ redirect?, message (default t('core:action.completed')), data, download?, refreshBadges? }` (+ `X-KratosJs-Refresh-Badges` header); `success:false` → 400 with `message`. `download: { filename, contentType?, body }` (≤ 10 MB) is answered as `{ filename (sanitized), contentType (allowlist: csv, json, txt, pdf, zip, png; else octet-stream), base64, size }` (Gamnoid #6, `src/panel/actionDownload.ts`).
8. List answers carry per-row `__actions` state for conditional row/bulk actions (see `controllers.md`).

## Extension points & hooks

- `TableBuilder.configureUsing`, `Column.configureUsing`, `Action.configureUsing` — process-global (`src/utils/configurable.ts`), applied in `applyTableConfiguration` (`applyGlobalConfiguration.ts:28-44`): table first (may inject columns/actions), then each column, then every row/bulk/header action. Filters have no `configureUsing`.
- Panel hooks: `tableSchemaFilter(schema, slug, user)` (hide columns/actions per user; hidden columns are also dropped from search, `CrudController.ts:38-54`), `actionAccessCheck(action, slug, user)` (`src/panel/PanelHooks.ts:120-125`).
- Resource hooks: `beforeAction`, `afterAction` (`ctx.output.action` = handler result), plus the generic `onError` pipeline.
- Exporters: `panel.registerExporter(format, exporter)` (`src/Panel.ts:1547`), used by `handleExport` (max 10 000 rows, `CrudController.ts:386`).

## Serialization: static vs per-request

`Resource.table()` is rebuilt once per request (`Panel.resourceTable`, `src/Panel.ts:2543-2550`, cached per request context); labels/options using `t()` localize. Column function values (`label(fn)`, `color(fn)`, `sortable(fn)`) are called with no args at `toJSON()`. Action `visible`/`disabled` conditions and `SelectFilter` async options run on the server per request (never serialized). Row-dependent callbacks are stringified for the browser: `hiddenFn`, `disabledFn`, `iconFn`, `iconColorFn`, `deeplink.idFn`, `mediaTypeFn`, `thumbnailFn`, state-update callbacks. Formatters run on the server.

## Config / defaults (`TableBuilder.ts:17-43`)

`paginate=10`, `recordsPerPageOptions=[10,25,50,100]`, `simplePagination=false`, `searchable=false`, `filtersLayout='dropdown'`, `extremePaginationLinks=1`, `showColumnSettings=true`, `gridColumns=2`, `defaultLayout='table'`, `allowLayoutSwitch=false`, `deferLoading=false`. Max `perPage` = max(100, offered sizes) (`listQuery.ts:4`, `:111-119`); search text capped at 200 chars (`listQuery.ts:7`). Columns: `toggleable=true` (`CanBeToggled.ts:8`), `TextColumn.stripHtml=true`. Panel-wide default search fields: `panel.searchableFields([...])` (`src/Panel.ts:572`), used only when no column is searchable (`src/Panel.ts:1989-1992`).

## Search matching (`MikroOrmAdapter.ts:360-383`, `:284-289`)

Search text is split on whitespace; **every term must match at least one `contains`/`prefix` field** (`$and` of `$or`s); an `exact` field matches the whole search text instead (ORed with the rest). SQL: `LIKE ? ESCAPE '!'` (`ILIKE` on PostgreSQL), case-insensitive, `%`/`_` literal; Mongo: case-insensitive escaped regex (see `data-adapters.md`). Modes reach the adapter as `params.searchModes` (`searchModesOf`, `src/panel/listQuery.ts`). Fields = `searchUsing` columns or the column name, deduped (`BaseResource.getSearchableFields`, `src/BaseResource.ts:342-361`).

## Gotchas

1. **`exportable(false)` is enforced by core and the csv exporter**: `_exportable` is not serialized (`TableBuilder.ts:490-521`). `CrudController.handleExport` refuses a table whose `isExportable()` is false with 403 `export_disabled` before any exporter runs (5.0, wave 6), so every exporter is covered; the csv-export plugin also refuses in its exporter (with core's text `core:export.disabled`, for code that calls `panel.getExporter('csv')` directly) and adds no export buttons to such a table (its `TableBuilder.configureUsing` callback, `kratosjs-plugin-csv-export/src/CsvExportPlugin.ts`, runs after the resource's `table()`, `src/panel/applyGlobalConfiguration.ts:31`). Test: `test/actionVisibility.test.ts` ("export endpoint rules").
2. **`striped` is always `true`**: `striped: this._striped || true` (`TableBuilder.ts:503`).
3. `populate()` appends relation paths to `_extraFields` (`TableBuilder.ts:321-329`); a later `extraFields([...])` replaces the array and drops them (`:303-306`). Call `extraFields` first.
4. **Adapter search fields are fixed at registration**: `createAdapter` calls `ResourceClass.getSearchableFields()` → `this.table()` outside any request (`src/Panel.ts:1989-1993`). A column made searchable conditionally per request is not picked up (only `tableSchemaFilter` hiding narrows it, `CrudController.ts:362`). A `table()` that needs request context will throw here.
5. SQL `$like` is case-sensitive on PostgreSQL; the "case-insensitive" comment at `MikroOrmAdapter.ts:291` only holds for Mongo/SQLite/MySQL default collations.
6. `TableBuilder.searchable()` is a UI flag only; the server searches whenever a `search` string is sent and searchable fields exist (`listQuery.ts:123-125`).
7. **`Action.action(handler)` runs (W7); `ActionRegistry` is deprecated dead code.** `CrudController.handleAction` runs the resource's static `actions()` handler of the name, else `getHandler() ?? getActionCallback()` of the table's first row, bulk or header action of that name (`inlineActionHandler`, `src/panel/actionState.ts`). The inline handler gets `ActionHandlerData` (`ActionHandler`/`BulkActionHandler` in `Action.ts`/`BulkAction.ts` are typed so; before 5.0 they said `(row)`/`(rows)`). `TableBuilder.actions()` still registers handlers into the global `ActionRegistry` by bare name (`TableBuilder.ts:82-123`), which nothing reads (names would collide across resources). Test: `test/actionInlineHandler.test.ts`.
8. Column `visible(fn)`/`enabled(fn)` negate through `negateCondition` (`src/formbuilder/negateCondition.ts`): the stored function's `toString()` is a self-contained `(...args) => !((<source>)(...args))` (fixed in 5.0; it was a closure that never worked).
9. `Column`'s outermost `evaluate` (from `CanBeDisabled`, `Column.ts:211-217`) returns `false` for functions; only mixins that call the function themselves (`HasLabel`, `HasColor`, `CanBeSortable`, `CanBeSearchable`, `CanBeToggled`) support `fn` values. `sortable(fn)` is serialized as `sortable: true` whatever it returns, because `toJSON` tests the raw field (`Column.ts:171`).
10. `Column.make()` does `new Column(name)` (`Column.ts:225-229`), not `new this`: a plugin subclass must override `make`, or it gets a plain `Column`.
11. Row/bulk action records go through `dataFilter('action')` (5.0; it was `'update'`); header actions must still send `data: {}` (missing `data` → 400). The success reply has no `success` field — success is the 200 status.
12. `Action.form(builder)` keeps the builder; `getForm()`/`toJSON()` serialize it (5.6), so `Field.configureUsing` reaches it (`configureFormOnce`, once per builder: it may be a constant of the app). `Action.color()` takes words, mapped by the client (`utils/actionColor.ts`), or classes. `TableBuilder.toJSON()` gives a filter without a label its column's, else its name in words.
13. Filter values are not restricted to a `SelectFilter`'s options, and `DateFilter`'s `to` end-of-day uses server-local `setHours` (`MikroOrmAdapter.ts:333-334`).

## Tests

- `test/globalConfiguration.test.ts` — `configureUsing` order/injection for table/column/action.
- `test/listQuerySecurity.test.ts` — sanitizeListQuery (filters/sort/tabs/perPage).
- `test/writeAuthorization.test.ts`, `test/controllerErrors.test.ts`, `test/findManyIds.test.ts` — action endpoint authorization/records.
- `test/exportVisibleColumns.test.ts` — export + hidden columns; `test/relationSearchAccess.test.ts` — search/relations.
- `test/actionVisibility.test.ts` (visible/disabled per row, record, header; enforcement; `.writes()`), `test/actionDownload.test.ts` (download shape, sanitizing, allowlist, cap; undefined result), `test/asyncSelectOptions.test.ts` (async filter and action-form options), `test/builderConditionFixes.test.ts` (column `visible(fn)`/`enabled(fn)`).
- `test/rowKey.test.ts` (`needs()`, `__key`), `test/perfBatchFormatter.test.ts` (formatStatesUsing), `test/perfListProjection.test.ts` (listedFields/extraFields), `test/perfSimplePagination.test.ts`, `test/perfTableWidgets.test.ts`, `test/moneyColumn.test.ts`, `test/jsonColumns.test.ts`, `test/builderMixinChaining.test.ts`.

Run one: `npx vitest run test/listQuerySecurity.test.ts`.
