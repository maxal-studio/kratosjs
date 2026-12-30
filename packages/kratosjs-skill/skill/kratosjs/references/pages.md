# Pages

Pages are custom screens (dashboards, reports) built from **blocks**. A page extends `Page` with static config and an async `blocks()` method. Register it on the panel with `.pages([DashboardPage])`.

```ts
// src/pages/DashboardPage.ts
import { Page, WidgetBlock, type Widget } from '@maxal_studio/kratosjs';
import { ProductResource } from '../resources/ProductResource';
import { OrderResource } from '../resources/OrderResource';

export class DashboardPage extends Page {
	static slug = 'dashboard';
	static label = 'Dashboard';
	static icon = 'LayoutDashboard';
	static navigationSort = -100; // negative sorts it to the top of the sidebar

	static async blocks() {
		// Reuse the widgets declared on resources, resolved by name.
		const all: Widget[] = [...ProductResource.widgets(), ...OrderResource.widgets()];
		const w = (name: string) => all.find(x => x.getName() === name)!;

		return [
			WidgetBlock.make(w('shop.revenue')).columns(3),
			WidgetBlock.make(w('shop.totalProducts')).columns(3),
			WidgetBlock.make(w('shop.lowStock')).columns(3),
			WidgetBlock.make(w('shop.ordersByStatus')).columns(6).title('Orders by status'),
		];
	}
}
```

## Page config

`static slug` (required, URL segment), `static label`, `static icon` (Lucide), `static navigationSort`, `static navigationGroup`, `static navigationKeywords` (5.6+: more words the top search finds the page by). `static async blocks()` returns the block list.

## Blocks

Import from `@maxal_studio/kratosjs`:

| Block                          | Purpose                                                                                                                                                                                                                                                                       |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WidgetBlock.make(widget)`     | Render a stats/chart widget (data from the resource widget of that name, left out when the user can't read the resource or the widget is hidden; a name no resource defines runs the page's own widget with no entity, guarded by page access only; the query is not scoped). |
| `TableBlock.make(...)`         | Embed a table.                                                                                                                                                                                                                                                                |
| `TableBlock.forResource(slug)` | A resource's own table (its schema, rows and row actions); `.recordIds([...])` limits it.                                                                                                                                                                                     |
| `FormBlock.make(...)`          | Embed a form.                                                                                                                                                                                                                                                                 |
| `TabsBlock.make(...)`          | Group blocks into tabs.                                                                                                                                                                                                                                                       |
| `TextBlock.make(text)`         | 5.6+: plain text with `.title()`, `.tone('neutral'\|'info'\|'success'\|'warning'\|'danger')`, `.icon()`, `.link(label, '/path' or https URL)`. For notes and things to do, instead of a number widget.                                                                        |

Block layout methods: `.columns(n)` (12-column grid width), `.title(text)`, `.subtitle(text)`.

## Form blocks with a server-side submit

`FormBlock.make(form).name('lookup').onSubmit(async ({ data, user, em, request }) => ({ message?, redirect?, blocks? }))`: the panel serves `POST <api>/pages/:page/blocks/lookup/submit` (auth, the page's `pageAccessCheck`, the block must survive `pageBlocksFilter`), validates `data` with the block's form (only its fields arrive; 400 on errors), and the client renders the returned `blocks` under the form (widget blocks get their data). Return `TableBlock.forResource('accounts').recordIds([id])` for a result with working row actions. `name` is required with `onSubmit`. No need for a custom route.

## Reusing resource widgets

The dashboard pattern above resolves widgets from `ResourceX.widgets()` by `getName()`. Define the aggregation once on the resource; the page just lays it out. This keeps dashboard numbers consistent with the resource's own widgets.

## Custom page routes

For pages that need bespoke server logic, register a route on the panel with the admin middleware: `panel.route('get', '/my-endpoint', adminRoute(panel), handler)` — `adminRoute(panel)` prefixes the base path and requires a signed-in user (it fails closed: `401` without `panel.auth()`; `{ auth: 'optional' }` lets anonymous requests through), so the admin client can fetch it (same-origin, `credentials: 'include'`). This is how, e.g., a footer countdown polls a `/reseed-info` endpoint. (`panel.registerRoute(...)` is the deprecated alias for this exact call.)
