# Widgets

Widgets show aggregated data. A resource declares them via `static widgets(): Widget[]`. Each widget has a **globally unique name** and a `.render(async (em, entity) => ...)` that queries the database.

```ts
import { StatsWidget, ChartWidget, type Widget } from '@maxal_studio/kratosjs';

static widgets(): Widget[] {
	return [
		StatsWidget.make('shop.totalProducts')
			.label('Total products')
			.icon('Package')
			.render(async (em, entity) => em.count(entity, {})),

		StatsWidget.make('shop.lowStock')
			.label('Low stock')
			.icon('TriangleAlert')
			.suffix('items')
			.render(async (em, entity) => em.count(entity, { quantity: { $lte: 10 } })),

		StatsWidget.make('shop.revenue')
			.label('Revenue')
			.currency('USD')
			.precision(2)
			.render(async em => {
				const orders = await em.find(Order, {});
				return orders.reduce((sum, o) => sum + o.total, 0);
			}),

		ChartWidget.make('shop.ordersByStatus')
			.label('Orders by status')
			.type('pie')
			.showLegend()
			.render(async em => {
				const orders = await em.find(Order, {});
				const counts: Record<string, number> = {};
				for (const o of orders) counts[o.status] = (counts[o.status] ?? 0) + 1;
				return Object.entries(counts).map(([label, value]) => ({ label, value }));
			}),
	];
}
```

## StatsWidget

`StatsWidget.make(name)` → `.label(text)`, `.icon(lucideName)`, `.color(color)`, `.prefix(text)`, `.suffix(text)`, `.currency(code)`, `.precision(n)`, `.format('number' | 'currency' | 'percentage')`, `.render(async (em, entity) => number)`. The render returns a scalar.

`.color(value)` is a CSS class name (e.g. `text-red-600`, it must exist in the admin CSS), or a function of the data computed on the server: `.color((value, { name, user }) => (value > 0 ? 'text-red-600' : 'text-green-600'))`. The widgets answer carries it in `colors: { [name]: class }`; page answers set it on the widget block.

## ChartWidget

`ChartWidget.make(name)` → `.label(text)`, `.icon(lucideName)`, `.color(color)`, `.type('pie' | 'bar' | 'line')`, `.showLegend()`, `.render(async (em, entity) => ChartDataPoint[])`. The render returns `{ label: string; value: number }[]`.

`render` receives `(em, entity)` — the MikroORM `EntityManager` and the resource's entity schema. Query other entities directly (`em.find(Order, ...)`).

## Table widgets and list filters

A resource's widgets show above its table and load with their own request, `POST /:slug/widgets` (same body as `/:slug/list`, plus optional `names: [...]` to compute only some; answers `{ widgets: { [name]: data }, colors? }`), not with the rows: paging and sorting don't recompute them, filter/search/tab changes and saves do. To follow the table's filters, read `getRequestContext()` in `render`: `ctx.databaseAdapter.buildFiltersQuery(ctx.listParams)` gives the list's `where` (after `beforeList` hooks). The list answer has no `widgets` key any more.

## Where widgets appear

Widgets defined on a resource are reused on **pages** (dashboards) by name — the page resolves each `Widget` from the resource's `widgets()` by its `getName()`, so a page and a resource never drift. See `references/pages.md`.

## Custom widgets

For a bespoke visualization, create a custom widget class on the backend (extending the widget base, returning serialized data) and a matching React component registered on the client, then reference it by name. This mirrors the custom-block / custom-field registration flow in `references/plugins.md`.
