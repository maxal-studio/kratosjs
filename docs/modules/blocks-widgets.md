# Module: blocks & widgets (`src/blocks/`, `src/widgets/`)

## Purpose

Blocks are serializable layout units for custom `Page`s (`src/Page.ts`): widget, form,
table and tabs blocks laid out on a 12-column grid. Widgets (stats, chart) are
named, server-computed values a resource declares in `static widgets()`; they render
above the resource table (`POST /:resource/widgets`) or inside a page via `WidgetBlock`.
Both are pure builders: `toJSON()` → JSON consumed by `packages/kratosjs-react`.

## Files

- `src/blocks/Block.ts` → abstract `Block`: `columns(1-12)`, `title()`, `subtitle()`, `getChildBlocks()` (tabs override it), `toJSON()`; `SerializedBlock`.
- `src/blocks/WidgetBlock.ts` → `WidgetBlock.make(widget)`; serializes `{ type: 'widget', widget: widget.toJSON() }`.
- `src/blocks/FormBlock.ts` → `FormBlock.make(formBuilder)` (keeps the builder); `name()`, `onSubmit(handler)` (Gamnoid #5), `submitUrl()/saveUrl()`, `dataUrl()`, `initialData()`.
- `src/blocks/TableBlock.ts` → `TableBlock.make(tableBuilder)`; `dataUrl()`; `TableBlock.forResource(slug)` + `recordIds(ids, key = 'id')`.
- `src/blocks/TabsBlock.ts` → `TabsBlock.make().tab(label, blocks[], icon?)`, `defaultTab(index)`.
- `src/blocks/TextBlock.ts` → `TextBlock.make(text?)` (5.6): `tone()`, `icon()`, `link(label, url)` (a panel path or http(s); anything else throws). Client: `TextBlockRenderer.tsx`, which draws its own title.
- `src/widgets/Widget.ts` → abstract `Widget<TData>`: `label`, `icon`, `color(string | (value, { name, user }) => string)`, `resolveColor(value, ctx)`, `getName`, abstract `execute(em, entity)`, `toJSON`.
- `src/widgets/StatsWidget.ts` → number widget: `format`, `currency`, `precision`, `prefix`, `suffix`, `render(fn)`.
- `src/widgets/ChartWidget.ts` → `{label,value}[]` widget: `type('line'|'bar'|'pie')`, `showLegend()`, `render(fn)`.
- Server consumers: `src/Page.ts` (`Page.toJSON` → `Page.toJSONWithBlocks()`: one `blocks()` call, the JSON plus the block instances), `src/panel/controllers/PageController.ts` (`GET /pages/:page`, registered `src/http/pipeline.ts:282` with `auth: 'required'`), `src/panel/controllers/CrudController.ts:271-330` (`POST /:resource/widgets`, `src/http/pipeline.ts:344`), `src/Panel.ts:2511-2522` (`buildResourceWidgets`).
- Client renderers: `packages/kratosjs-react/src/components/pages/PageRenderer.tsx`, `components/blocks/{BlockRenderer,WidgetBlockRenderer,FormBlockRenderer,TableBlockRenderer,TabsBlockRenderer}.tsx`, `components/widgets/{StatsWidget,ChartWidget,WidgetShell}.tsx`.

## Public API (`src/index.ts:388-408`)

- `Widget`, `StatsWidget`, `ChartWidget`; types `SerializedWidget`, `SerializedStatsWidget`, `SerializedChartWidget`, `ChartDataPoint = { label: string; value: number }`.
- `Page`, `SerializedPage`, `getRequestContext`.
- `Block`, `WidgetBlock`, `FormBlock`, `TableBlock`, `TabsBlock`, `TextBlock`; types `SerializedBlock`, `SerializedWidgetBlock`, `SerializedFormBlock`, `SerializedTableBlock`, `SerializedTabsBlock`, `SerializedTab`.
- Signatures:
    - `Widget.color(color: WidgetColor<TData>): this` — a string, or `(value, { name, user }) => string | undefined` resolved on the server with the data (Gamnoid #10). Types `WidgetColor`, `WidgetColorContext`.
    - `FormBlock.name(name)`, `FormBlock.onSubmit(async ({ data, user, em, request }) => ({ message?, redirect?, blocks? }) | void)`; types `FormBlockSubmitContext`, `FormBlockSubmitResult`, `FormBlockSubmitHandler`. `toJSON()` throws when `onSubmit` is set without a `name`.
    - `StatsWidget.render(fn: (em: EntityManager, entity: EntityName<any>) => Promise<number | null>)` (`StatsWidget.ts:78`).
    - `ChartWidget.render(fn: (em, entity) => Promise<ChartDataPoint[] | null>)` (`ChartWidget.ts:53`).
    - `execute(em, entity)` throws `"<Type> "<name>" must have a render function defined"` when no `render` (`StatsWidget.ts:86-91`, `ChartWidget.ts:61-66`).

## Serialized shapes

- Widget: `{ type, name, label, icon, color }` (`color` only when it is a string); stats adds `format, currency, precision, suffix, prefix` (`StatsWidget.ts:96-106`); chart adds `chartType` (default `'line'`), `showLegend` (default `false`) (`ChartWidget.ts:21-22, 71-78`).
- FormBlock: `{ type: 'form', form, name?, handlesSubmit?, submitUrl, dataUrl, initialData, title?, subtitle?, columns? }`.
- TableBlock: `{ type: 'table', table?, dataUrl, resource?, recordIds?, recordKey?, … }`; TabsBlock: `{ type: 'tabs', tabs: [{label, icon, blocks}], defaultTab }`.

## Request flow

- **Page**: `GET /pages/:page` → `pageAccessCheck(slug, user)` hook (403) → `PageClass.toJSON()` (runs `static blocks()` inside the request context) → `pageBlocksFilter(blocks, slug, user)` hook → for each widget block (recursing into tabs) look the widget up **by name** across all resources' `widgets()` (first resource wins) and `execute(panel.getEm(), resource.entity)` in parallel; a name no resource defines runs the block's own widget (`execute(em, undefined)`, from the block instances via `Page.toJSONWithBlocks()` and `pageOwnWidgets`) → `{ page, widgetData?: { [name]: data } }` (`PageController.ts:19-118`). A throwing widget logs and yields `null` (`:76-81`); a name neither a resource nor a page block defines warns and yields `null`.
- **Resource table widgets**: `POST /:resource/widgets` body `{ names?: string[] }` → `checkOperationAccess(read)` → `tableSchemaFilter` hook may hide widgets → `resourceInstance.prepareList(...)` so widgets can read `getRequestContext().listParams` (filters/search as the list) → `{ widgets: { [name]: data } }` (`CrudController.ts:271-330`).
- `widgets()` is built per request (labels using `t()` localize) and cached once per request (`Panel.ts:2496-2522`). `panel.getEm()` is the global EM, which MikroORM's `RequestContext` (`src/panel/OrmManager.ts:48`) resolves to the request fork.
- **FormBlock `onSubmit` (server)**: the page answer sets `submitUrl = pages/<slug>/blocks/<name>/submit` on form blocks with `handlesSubmit` and no own `submitUrl`; `POST /pages/:page/blocks/:block/submit` → `PageController.handleBlockSubmit` (see `controllers.md`): duplicate names of submit-handling form blocks throw (500, page answer and submit), page access, block present after `pageBlocksFilter`, `SchemaValidator.validateCreate` with the block's form (per-request options resolved), handler, returned blocks serialized + filtered + widget data. Answer `{ message, redirect?, blocks?, widgetData? }`.
- **FormBlock submit (client)** (`FormBlockRenderer.tsx`): if `dataUrl` set, `GET ${apiBaseUrl}/${dataUrl}` and use `response.data ?? response` as the ONLY initial data (`:37-64`, `initialData` used only as error fallback). On submit, `POST ${apiBaseUrl}/${submitUrl}` (default `${apiBaseUrl}/submit`) with JSON body = form values via `authenticatedFetch` (`:96-108`). Non-OK → shows `body.error || body.message` (`:118`). OK → `handleRedirect(body)` (`packages/kratosjs-react/src/utils/redirectHandler.ts:7`: `redirect` starting `/` → router navigate, `http(s)://` → full navigation) else shows `body.message` or `core:form.submitted` for 3 s, and renders `body.blocks` (with `body.widgetData`) under the form through `BlockRenderer`.
- **Resource table block (client)** (`TableBlockRenderer.tsx`): `block.resource` → loads `GET /:resource/schema/table`, renders `TableRenderer` on `${apiBaseUrl}/${resource}` (list, actions, export of the resource) with `fixedFilters = { [recordKey]: recordIds }` merged into every list query (`useTableQuery(schema, fixedFilters)`). An empty `recordIds` renders an empty state and sends no list request: `sanitizeListQuery` drops empty filter lists (Gamnoid #40), so `{ id: [] }` would list every row.

## Extension points & hooks

- Panel hooks: `pageAccessCheck`, `pageBlocksFilter` (pages), `tableSchemaFilter` (resource widgets) — see `src/panel/PanelHooks.ts`.
- Custom block types: subclass `Block` with your own `blockType`; the client `BlockRenderer` only switches on `widget|form|table|tabs` (`BlockRenderer.tsx:19-28`).
- Custom widget types: subclass `Widget` with a new `widgetType`; the client picks the component from the widget registry by `widget.type` (`WidgetBlockRenderer.tsx:10-16`), so register a React component under that type in the plugin/mount manifest.
- `Page.getNavigationBadge()` / `navigationBadgeTtl` (`src/Page.ts:83-89`).

## Config

- `Block.columns(n)` throws unless `1 <= n <= 12` (`Block.ts:23-28`); client default is 12 (`PageRenderer.tsx:97`).
- `StatsWidget.currency(code)` also sets `format = 'currency'` (`StatsWidget.ts:44-48`). Client defaults (`components/widgets/StatsWidget.tsx:20-60`): `precision = 0`, currency fallback `'USD'`, `null` → `—`.

## Gotchas

- **Page-own widgets** (5.1.1, Gamnoid): a widget built only inside `Page.blocks()` (or a form submit's result `blocks`) runs itself: `PageController.withWidgetData` gets a name → `Widget` map of the block instances (`pageOwnWidgets`, tabs included, first of a name wins) and falls back to it when no resource defines the name. It gets no entity (`undefined`), and its own `resolveColor`. It has no owning resource, so no resource read check or `tableSchemaFilter` applies: `pageAccessCheck` and `pageBlocksFilter` are its guards. A name a resource also defines keeps the resource widget (data, colour and access rules). Before 5.1.1 such a widget got `null` and a warning. Test: `test/pageOwnWidgets.test.ts`.
- **Page widgets respect the resource that owns them** (5.0, wave 6): a widget block whose resource the user cannot read (`checkOperationAccess(read)`), or whose widget that resource's table hides from the user (`tableSchemaFilter` over `{ ...tableSchema, widgets }`, as the resource widgets answer does), is left out of the page answer (block and `widgetData`), tabs included (`PageController.widgetsShownTo`). A name no resource defines runs the page's own widget (above). Test: `test/pageWidgetAccess.test.ts`.
- **Known limitation: widget queries are not scoped.** A render function gets the EntityManager and the entity, and runs its own query: the resource's `scope` hooks and `ctx.scope` are not applied to it, on pages or on `POST /:resource/widgets`. On the resource endpoint `prepareList` runs first, so `getRequestContext().listParams` (with its `scope`) is there for a render function that reads it; on pages it is not (several resources' widgets run in one request). A widget that counts per-tenant or per-user rows must filter by the user itself (`getRequestContext().auth`).
- `widgetData` is keyed by widget name: two widget blocks with the same name get the same data; name clashes across resources resolve to the first registered resource (`PageController.ts:60`).
- **A FormBlock without `onSubmit` has no server side**: its default submit URL `POST /submit` has no core route — register your own (`panel.route()`) and validate there, or use `onSubmit`. Likewise `TableBlock`'s default `dataUrl` `${apiBaseUrl}/custom/list` has no core route (use `forResource` for a resource's table).
- URLs are joined as `${apiBaseUrl}/${url}`: a leading `/` yields `//` (`FormBlockRenderer.tsx:37, 96`).
- The submit handler calls `response.json()` before checking `ok` (`FormBlockRenderer.tsx:110`): a non-JSON response surfaces as a parse error. Errors are shown as one banner; field-level `field/messageKey` from a `ValidationError` are not mapped onto fields. 401 text and "Loading form data..." are hard-coded English (`:52, 114, 147`).
- `FormBlock.make(form)` calls `form.toJSON()` immediately (`FormBlock.ts:61-63`): build it inside `Page.blocks()` (per request) for `t()` labels and per-user forms. `TableBlock.make` likewise (`TableBlock.ts:34-36`).
- `Widget.color()` is forwarded as a **CSS class name** on `WidgetShell` (`components/widgets/StatsWidget.tsx:64`, `ChartWidget.tsx:238`), not a colour: hex values do nothing and Tailwind classes only work if they exist in the prebuilt CSS. Chart series colours come from the theme palette, not `color`. A colour function is resolved in `POST /:resource/widgets` (`colors`) and in page answers (onto the block's widget); on pages the **resource widget's** colour function is used (the one computing the data), not the page block instance's.
- Client formatting quirks: `'percentage'` appends `%` to the raw number (0.25 → `0%` with default precision 0); `prefix` is ignored for `currency`; `Intl.NumberFormat(undefined, …)` uses the browser locale, not the panel's active locale (`components/widgets/StatsWidget.tsx:29-56`).
- `ChartWidget.type()` sets `chartType`; the serialized `type` is always `'chart'` (`ChartWidget.ts:71-77`).
- `Page` doc example passes `FormBlock.make(formSchema)` (`src/Page.ts:32`) but `make` takes a `FormBuilder`, not a serialized schema.

## Tests

- `test/perfTableWidgets.test.ts` — `POST /:resource/widgets` (filters, `names`, refusal).
- `test/perfResourceBuilds.test.ts` — `widgets()` built once per request, WidgetBlock on pages.
- `test/i18nBackend.test.ts` — widgets built per request so `t()` labels localize.
- `test/controllerErrors.test.ts` — `/pages/:page` 403/404 answers.
- `test/formBlockSubmit.test.ts` — the submit route (submitUrl, validation, tabs, access, filter, 404s, returned blocks + widget data); `test/widgetColor.test.ts` — colour functions in widget and page answers.
- Client: `components/blocks/FormBlockRenderer.test.tsx` (returned blocks), `components/blocks/TableBlockRenderer.test.tsx` (resource table limited to records), `components/widgets/WidgetRenderer.colors.test.tsx`.
- Run: `npx vitest run test/perfTableWidgets.test.ts`.
