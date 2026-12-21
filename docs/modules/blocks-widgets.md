# Module: blocks & widgets (`src/blocks/`, `src/widgets/`)

## Purpose

Blocks are serializable layout units for custom `Page`s (`src/Page.ts`): widget, form,
table and tabs blocks laid out on a 12-column grid. Widgets (stats, chart) are
named, server-computed values a resource declares in `static widgets()`; they render
above the resource table (`POST /:resource/widgets`) or inside a page via `WidgetBlock`.
Both are pure builders: `toJSON()` → JSON consumed by `packages/kratosjs-react`.

## Files

- `src/blocks/Block.ts` → abstract `Block`: `columns(1-12)`, `title()`, `subtitle()`, `toJSON()`; `SerializedBlock`.
- `src/blocks/WidgetBlock.ts` → `WidgetBlock.make(widget)`; serializes `{ type: 'widget', widget: widget.toJSON() }`.
- `src/blocks/FormBlock.ts` → `FormBlock.make(formBuilder)`; `submitUrl()/saveUrl()`, `dataUrl()`, `initialData()`.
- `src/blocks/TableBlock.ts` → `TableBlock.make(tableBuilder)`; `dataUrl()`.
- `src/blocks/TabsBlock.ts` → `TabsBlock.make().tab(label, blocks[], icon?)`, `defaultTab(index)`.
- `src/widgets/Widget.ts` → abstract `Widget<TData>`: `label`, `icon`, `color`, `getName`, abstract `execute(em, entity)`, `toJSON`.
- `src/widgets/StatsWidget.ts` → number widget: `format`, `currency`, `precision`, `prefix`, `suffix`, `render(fn)`.
- `src/widgets/ChartWidget.ts` → `{label,value}[]` widget: `type('line'|'bar'|'pie')`, `showLegend()`, `render(fn)`.
- Server consumers: `src/Page.ts:111-121` (`Page.toJSON` → `blocks.map(b => b.toJSON())`), `src/panel/controllers/PageController.ts` (`GET /pages/:page`, registered `src/http/pipeline.ts:282` with `auth: 'required'`), `src/panel/controllers/CrudController.ts:271-330` (`POST /:resource/widgets`, `src/http/pipeline.ts:344`), `src/Panel.ts:2511-2522` (`buildResourceWidgets`).
- Client renderers: `packages/kratosjs-react/src/components/pages/PageRenderer.tsx`, `components/blocks/{BlockRenderer,WidgetBlockRenderer,FormBlockRenderer,TableBlockRenderer,TabsBlockRenderer}.tsx`, `components/widgets/{StatsWidget,ChartWidget,WidgetShell}.tsx`.

## Public API (`src/index.ts:388-408`)

- `Widget`, `StatsWidget`, `ChartWidget`; types `SerializedWidget`, `SerializedStatsWidget`, `SerializedChartWidget`, `ChartDataPoint = { label: string; value: number }`.
- `Page`, `SerializedPage`, `getRequestContext`.
- `Block`, `WidgetBlock`, `FormBlock`, `TableBlock`, `TabsBlock`; types `SerializedBlock`, `SerializedWidgetBlock`, `SerializedFormBlock`, `SerializedTableBlock`, `SerializedTabsBlock`, `SerializedTab`.
- Signatures:
    - `Widget.color(color: string): this` (`Widget.ts:46`) — a plain string, no callback/value-based form.
    - `StatsWidget.render(fn: (em: EntityManager, entity: EntityName<any>) => Promise<number | null>)` (`StatsWidget.ts:78`).
    - `ChartWidget.render(fn: (em, entity) => Promise<ChartDataPoint[] | null>)` (`ChartWidget.ts:53`).
    - `execute(em, entity)` throws `"<Type> "<name>" must have a render function defined"` when no `render` (`StatsWidget.ts:86-91`, `ChartWidget.ts:61-66`).

## Serialized shapes

- Widget: `{ type, name, label, icon, color }` (`Widget.ts:70-78`); stats adds `format, currency, precision, suffix, prefix` (`StatsWidget.ts:96-106`); chart adds `chartType` (default `'line'`), `showLegend` (default `false`) (`ChartWidget.ts:21-22, 71-78`).
- FormBlock: `{ type: 'form', form, submitUrl, dataUrl, initialData, title?, subtitle?, columns? }` (`FormBlock.ts:68-79`).
- TableBlock: `{ type: 'table', table, dataUrl, … }`; TabsBlock: `{ type: 'tabs', tabs: [{label, icon, blocks}], defaultTab }`.

## Request flow

- **Page**: `GET /pages/:page` → `pageAccessCheck(slug, user)` hook (403) → `PageClass.toJSON()` (runs `static blocks()` inside the request context) → `pageBlocksFilter(blocks, slug, user)` hook → for each widget block (recursing into tabs) look the widget up **by name** across all resources' `widgets()` (first resource wins) and `execute(panel.getEm(), resource.entity)` in parallel → `{ page, widgetData?: { [name]: data } }` (`PageController.ts:19-118`). A throwing widget logs and yields `null` (`:76-81`); an unknown name warns and yields `null` (`:83-86`).
- **Resource table widgets**: `POST /:resource/widgets` body `{ names?: string[] }` → `checkOperationAccess(read)` → `tableSchemaFilter` hook may hide widgets → `resourceInstance.prepareList(...)` so widgets can read `getRequestContext().listParams` (filters/search as the list) → `{ widgets: { [name]: data } }` (`CrudController.ts:271-330`).
- `widgets()` is built per request (labels using `t()` localize) and cached once per request (`Panel.ts:2496-2522`). `panel.getEm()` is the global EM, which MikroORM's `RequestContext` (`src/panel/OrmManager.ts:48`) resolves to the request fork.
- **FormBlock submit (client)** (`FormBlockRenderer.tsx`): if `dataUrl` set, `GET ${apiBaseUrl}/${dataUrl}` and use `response.data ?? response` as the ONLY initial data (`:37-64`, `initialData` used only as error fallback). On submit, `POST ${apiBaseUrl}/${submitUrl}` (default `${apiBaseUrl}/submit`) with JSON body = form values via `authenticatedFetch` (`:96-108`). Non-OK → shows `body.error || body.message` (`:118`). OK → `handleRedirect(body)` (`packages/kratosjs-react/src/utils/redirectHandler.ts:7`: `redirect` starting `/` → router navigate, `http(s)://` → full navigation) else shows `body.message` or `core:form.submitted` for 3 s.

## Extension points & hooks

- Panel hooks: `pageAccessCheck`, `pageBlocksFilter` (pages), `tableSchemaFilter` (resource widgets) — see `src/panel/PanelHooks.ts`.
- Custom block types: subclass `Block` with your own `blockType`; the client `BlockRenderer` only switches on `widget|form|table|tabs` (`BlockRenderer.tsx:19-28`).
- Custom widget types: subclass `Widget` with a new `widgetType`; the client picks the component from the widget registry by `widget.type` (`WidgetBlockRenderer.tsx:10-16`), so register a React component under that type in the plugin/mount manifest.
- `Page.getNavigationBadge()` / `navigationBadgeTtl` (`src/Page.ts:83-89`).

## Config

- `Block.columns(n)` throws unless `1 <= n <= 12` (`Block.ts:23-28`); client default is 12 (`PageRenderer.tsx:97`).
- `StatsWidget.currency(code)` also sets `format = 'currency'` (`StatsWidget.ts:44-48`). Client defaults (`components/widgets/StatsWidget.tsx:20-60`): `precision = 0`, currency fallback `'USD'`, `null` → `—`.

## Gotchas

- **Page widget data ignores the WidgetBlock's own widget instance**: `PageController` serializes the block's widget for label/icon/color, but the data comes from the resource widget with the same **name** (`PageController.ts:55-75`). A widget built only inside `Page.blocks()` (not in any resource's `widgets()`) always gets `null` and a warning.
- **Page widgets skip resource access checks**: only `pageAccessCheck` is consulted; there is no `checkOperationAccess(read)` nor `tableSchemaFilter` for the resource that owns the widget (`PageController.ts:29-36, 55-81`, compare `CrudController.ts:275-299`). Also no `prepareList`, so `getRequestContext().listParams` is undefined in page widgets.
- `widgetData` is keyed by widget name: two widget blocks with the same name get the same data; name clashes across resources resolve to the first registered resource (`PageController.ts:60`).
- **FormBlock has no server side**: no core route handles `POST /submit` (default submit URL, `FormBlockRenderer.tsx:96`) — you must register the route yourself (e.g. `panel.route()`), and the framework does NOT run `SchemaValidator` on it; validate in your handler. Likewise `TableBlock`'s default `dataUrl` `${apiBaseUrl}/custom/list` (`TableBlockRenderer.tsx:11-17`) has no core route.
- URLs are joined as `${apiBaseUrl}/${url}`: a leading `/` yields `//` (`FormBlockRenderer.tsx:37, 96`).
- The submit handler calls `response.json()` before checking `ok` (`FormBlockRenderer.tsx:110`): a non-JSON response surfaces as a parse error. Errors are shown as one banner; field-level `field/messageKey` from a `ValidationError` are not mapped onto fields. 401 text and "Loading form data..." are hard-coded English (`:52, 114, 147`).
- `FormBlock.make(form)` calls `form.toJSON()` immediately (`FormBlock.ts:61-63`): build it inside `Page.blocks()` (per request) for `t()` labels and per-user forms. `TableBlock.make` likewise (`TableBlock.ts:34-36`).
- `Widget.color()` is forwarded as a **CSS class name** on `WidgetShell` (`components/widgets/StatsWidget.tsx:64`, `ChartWidget.tsx:238`), not a colour: hex values do nothing and Tailwind classes only work if they exist in the prebuilt CSS. Chart series colours come from the theme palette, not `color`.
- Client formatting quirks: `'percentage'` appends `%` to the raw number (0.25 → `0%` with default precision 0); `prefix` is ignored for `currency`; `Intl.NumberFormat(undefined, …)` uses the browser locale, not the panel's active locale (`components/widgets/StatsWidget.tsx:29-56`).
- `ChartWidget.type()` sets `chartType`; the serialized `type` is always `'chart'` (`ChartWidget.ts:71-77`).
- `Page` doc example passes `FormBlock.make(formSchema)` (`src/Page.ts:32`) but `make` takes a `FormBuilder`, not a serialized schema.

## Tests

- `test/perfTableWidgets.test.ts` — `POST /:resource/widgets` (filters, `names`, refusal).
- `test/perfResourceBuilds.test.ts` — `widgets()` built once per request, WidgetBlock on pages.
- `test/i18nBackend.test.ts` — widgets built per request so `t()` labels localize.
- `test/controllerErrors.test.ts` — `/pages/:page` 403/404 answers.
- No direct tests for FormBlock/TableBlock/TabsBlock serialization or the client FormBlockRenderer.
- Run: `npx vitest run test/perfTableWidgets.test.ts`.
