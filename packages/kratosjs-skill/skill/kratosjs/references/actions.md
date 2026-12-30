# Custom actions

Actions have two halves that link by **name**:

1. **UI builders** — `Action.make(name)` / `BulkAction.make(name)` — placed in `table().actions()` / `.bulkActions()` / `.headerActions()`.
2. **Handlers** — a `Record<string, ActionHandler>` returned from the resource's `static actions()`, keyed by the same name.

Keep both in `src/actions/` and import them into the resource.

A handler can also sit on the builder: `Action.make('pin').action(async ({ records, formData, user }) => ({ message: 'Pinned' }))` (5.0). Core runs it when `static actions()` has no handler of that name (a static one wins); it gets the same data and answers the same way. Before 5.0 such inline handlers never ran (they went to an `ActionRegistry` core never read; `ActionRegistry` is deprecated). Prefer `static actions()` for handlers shared by several actions or tested on their own.

```ts
// src/actions/productActions.ts
import { Action, BulkAction, FormBuilder, TextInput, type ActionHandler } from '@maxal_studio/kratosjs';

interface ActionResource {
	entity: any;
}

export function productRowActions(): Action[] {
	return [
		// Row action WITH a form (collects input before running)
		Action.make('restock')
			.label('Restock')
			.icon('PackagePlus')
			.form(
				FormBuilder.make().schema([
					TextInput.make('amount').label('Units to add').type('number').required().minValue(1).default(10),
				]),
			),
		// Row action WITH a confirmation dialog (no form)
		Action.make('duplicate')
			.label('Duplicate')
			.icon('Copy')
			.requiresConfirmation()
			.modalHeading('Duplicate product')
			.modalDescription('Create a 0-stock copy of this product?'),
	];
}

export function productBulkActions(): BulkAction[] {
	return [
		BulkAction.make('bulkDiscount')
			.label('Apply discount')
			.icon('Percent')
			.form(
				FormBuilder.make().schema([
					TextInput.make('percent').label('Discount %').type('number').required().minValue(1).maxValue(90),
				]),
			),
		BulkAction.make('bulkOutOfStock').label('Mark out of stock').icon('Ban').color('danger').requiresConfirmation(),
	];
}

export function productHeaderActions(): Action[] {
	// Header action: operates on the whole table, no selection
	return [
		Action.make('restockLowStock')
			.label('Restock low stock')
			.icon('TrendingUp')
			.form(
				FormBuilder.make().schema([
					TextInput.make('threshold').label('At or below').type('number').required().default(10),
					TextInput.make('amount').label('Add units').type('number').required().default(25),
				]),
			),
	];
}

export function productActionHandlers(resource: ActionResource): Record<string, ActionHandler> {
	return {
		restock: async ({ records = [], formData = {}, em }) => {
			const id = records[0]?.id;
			const current = await em!.findOne(resource.entity, { id });
			const next = (current?.quantity ?? 0) + Number(formData.amount ?? 0);
			await em!.nativeUpdate(resource.entity, { id }, { quantity: next });
			return { success: true, message: `Restocked to ${next}.`, refreshBadges: true };
		},
		duplicate: async ({ records = [], em }) => {
			const src = await em!.findOne(resource.entity, { id: records[0]?.id });
			const copy = em!.create(resource.entity, {
				...src,
				id: undefined,
				name: `${src.name} (copy)`,
				quantity: 0,
			});
			em!.persist(copy);
			await em!.flush();
			return { success: true, message: 'Duplicated.', refreshBadges: true };
		},
		bulkDiscount: async ({ records = [], formData = {}, em }) => {
			const ids = records.map(r => r.id);
			const pct = Number(formData.percent ?? 0);
			const rows = await em!.find(resource.entity, { id: { $in: ids } });
			for (const r of rows) r.price = Math.round(r.price * (1 - pct / 100) * 100) / 100;
			await em!.flush();
			return { success: true, message: `${rows.length} discounted ${pct}%.` };
		},
		bulkOutOfStock: async ({ records = [], em }) => {
			await em!.nativeUpdate(resource.entity, { id: { $in: records.map(r => r.id) } }, { quantity: 0 });
			return { success: true, message: `${records.length} marked out of stock.`, refreshBadges: true };
		},
		restockLowStock: async ({ formData = {}, em }) => {
			const affected = await em!.nativeUpdate(
				resource.entity,
				{ quantity: { $lte: Number(formData.threshold) } },
				{ quantity: Number(formData.amount) },
			);
			return { success: true, message: `Restocked ${affected} products.`, refreshBadges: true };
		},
	};
}
```

`.color(...)` (5.6+) takes `'danger' | 'warning' | 'success' | 'primary' | 'gray'`, readable in both themes, or CSS classes with a dark half (`'text-purple-700 dark:text-purple-300'`). Before 5.6 only classes work: a word leaves the text black on the dark theme. The button of an action's form has the action's label; `.submitLabel('Close now')` (5.6+) changes it.

Wire into the resource:

```ts
static table() {
	return TableBuilder.make()
		.columns([...])
		.actions(productRowActions())
		.bulkActions(productBulkActions())
		.headerActions(productHeaderActions());
}
static actions(): Record<string, ActionHandler> { return productActionHandlers(this); }
```

`this` satisfies the structural `ActionResource` (`{ entity }`). Handlers get `{ records, formData, user, request, em }`: `em` is the request's EntityManager.

## Builder methods

`.label(text)`, `.icon(lucideName)`, `.color(color)`, `.form(FormBuilder)`, `.requiresConfirmation()`, `.modalHeading(text)`, `.modalDescription(text)`, `.visible(cond)` / `.hidden(cond)` / `.disabled(cond)`, `.writes()`. `BulkAction` adds `.deselectRecordsAfterCompletion(bool)`.

- **Per-record visibility** → `.visible(({ record, user }) => boolean)` / `.disabled(...)` (may be async). Runs on the **server** for every list row (rows carry `__actions`), for the record view, and again when the action runs: a target record that hides or disables it → 403. Header actions are evaluated with no `record`. On lists `record` has only the table's columns + `extraFields`, so put the fields the condition reads there. Actions sharing a name (row + bulk `close`) share their conditions (all must hold). An `exportsTo()` action's conditions are enforced on the export endpoint (a table with one must name it: `400 export_action_required`). Row/bulk actions without `recordIds` → `400 records_required`; only header actions run without records. Use this instead of refusing in the handler when the UI should not offer the action.
- **Writing action** → `.writes()`: running it needs `canEdit` as well as `canView` (the default), and it is not offered to users who cannot edit (or on `readOnly` resources).

- **Form action** → the client shows the form, then calls the handler with `formData`.
- **Confirmation action** → `.requiresConfirmation()` + optional `.modalHeading()/.modalDescription()`; no form.
- **Header action** → placed in `.headerActions()`; runs against the whole table, so its handler ignores `records`.

## Handler contract

Signature: `async ({ records, formData }) => result`.

- `records` — the selected row(s) (single-element array for a row action).
- `formData` — values from the action's form, if any.
- Return `{ success?, message?, data?, redirect?, refreshBadges?, download? }` (returning nothing is a success; `success: false` answers 400 with `message`). Set `refreshBadges: true` when the mutation changes navigation badge counts (e.g. stock/status), or name them (5.6+): `refreshBadges: ['refunds', 'inbox']` (resource and page slugs), and `redirect: '/path'` to navigate after the action.
- **File download** → `download: { filename, contentType?, body: Buffer | Uint8Array | string }`, at most 10 MB (inline base64). The name is sanitized; `contentType` must be one of csv, json, txt, pdf, zip, png (`text/csv`, `application/json`, …) or it is sent as `application/octet-stream`; the admin client always saves it as a download (never opens it).
- Action form selects may use `.options(async ({ user, em }) => ({ value: label }))`: resolved per request, and `formData` must be one of that request's options.

Use the `em` argument and `nativeUpdate` / `find` / `create` + `flush`. The server already validated `formData` against the action's form (required, rules, types; only the form's fields arrive), loaded `records` through the find hooks and `dataFilter('action', { action })`, checked `visible`/`disabled` for every record, and refused actions the table does not declare for this user — still return `{ success: false, message }` for business-rule failures.
