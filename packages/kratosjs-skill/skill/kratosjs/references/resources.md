# Resources

A resource extends `BaseResource` with static config members and static builder methods. It ties an entity to its admin UI.

```ts
// src/resources/ProductResource.ts
import {
	BaseResource,
	FormBuilder,
	TableBuilder,
	TextInput,
	TextColumn,
	type ActionHandler,
} from '@maxal_studio/kratosjs';
import { Product } from '../entities/Product';

export class ProductResource extends BaseResource {
	static slug = 'products'; // URL segment + API path (required, unique)
	static entity = Product; // the EntitySchema (required)
	static label = 'Product';
	static pluralLabel = 'Products';
	static icon = 'Package'; // Lucide icon name
	static navigationGroup = 'Shop'; // sidebar group heading
	static navigationSort = 1; // order within the group
	static recordTitleAttribute = 'name'; // shown in "Editing {title}" — string OR (record) => string
	static recordFeaturedImageAttribute = 'image'; // media field used as the record thumbnail
	static globallySearchableAttributes = ['name', 'sku', 'slug']; // fields the global search hits

	static form() {
		return FormBuilder.make().schema([TextInput.make('name').required().min(2).max(120)]);
	}

	static table() {
		return TableBuilder.make().columns([TextColumn.make('name').searchable().sortable()]);
	}

	// Optional:
	// static relations(): RelationConfig[] { ... }              // → references/relations.md
	// static widgets(): Widget[] { ... }                        // → references/widgets.md
	// static hooks(): ResourceHooks { return productHooks; }    // → references/hooks.md
	// static actions(): Record<string, ActionHandler> { ... }   // → references/actions.md
}
```

Register it on the panel: `.resources([ProductResource])`.

## Static config members

| Member                                            | Type                           | Purpose                                                                                                                            |
| ------------------------------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `slug`                                            | `string`                       | **Required.** Unique URL/API segment.                                                                                              |
| `entity`                                          | `EntitySchema`                 | **Required.** The MikroORM entity.                                                                                                 |
| `label` / `pluralLabel`                           | `string`                       | Display names.                                                                                                                     |
| `icon`                                            | `string`                       | Lucide icon name (e.g. `'Package'`, `'Users'`).                                                                                    |
| `navigationGroup`                                 | `string`                       | Sidebar group heading.                                                                                                             |
| `navigationSort`                                  | `number`                       | Order within the group.                                                                                                            |
| `navigationKeywords`                              | `string[]`                     | 5.6+. More words the top search finds the sidebar entry by.                                                                        |
| `recordTitleAttribute`                            | `string \| (record) => string` | Title in edit/view modals. Rendered as text (v4: HTML shows as tags).                                                              |
| `recordFeaturedImageAttribute`                    | `string`                       | Media field used as the record thumbnail.                                                                                          |
| `globallySearchableAttributes`                    | `string[]`                     | Fields included in global search.                                                                                                  |
| `hidden`                                          | `boolean`                      | Hide from the sidebar (still routable — used for join/child resources).                                                            |
| `excluded`                                        | `boolean`                      | Exclude the resource entirely.                                                                                                     |
| `canCreate` / `canEdit` / `canDelete` / `canView` | `boolean`                      | Toggle the built-in standard actions (all default `true`).                                                                         |
| `readOnly`                                        | `boolean`                      | v5: list/view/export/actions only; writes answer 403 `read_only`, whatever plugins grant.                                          |
| `handlers`                                        | `ResourceHandlers`             | v5: `{ create?, update?, delete? }` replace the save, inside `em.transactional`; hooks still run. `create` must return the record. |
| `globallySearchable`                              | `boolean`                      | v5: `false` keeps the resource out of global search.                                                                               |
| `navigationBadgeTtl`                              | `number` (seconds)             | Cache `getNavigationBadge()` per user+locale; a write to the resource drops it.                                                    |
| `maskedFields`                                    | `MaskedFields`                 | v5.4: `{ email: mask.email() }`: the panel sends `j••••••@example.com` instead of the value; see "Masked fields" below.            |

After writes outside the panel (jobs, your own routes) drop cached badges with `panel.invalidateNavigationBadges(slug?)` (no slug = all). Pages take `navigationBadgeTtl` too. Since 5.6 the admin asks for badges again when its window comes to the front, and with `panel.navigation({ badgesEvery: 300 })` every 300 s while visible (30 at least; it does not keep an idle session alive); a badge that throws is logged and left out.

> **Note:** the current search config member is `globallySearchableAttributes`, not `searchableColumns`. Per-column search is enabled with `.searchable()` on a `TextColumn` (see `references/tables.md`). Global search, relation panels and exports apply the same access as the resource routes (capabilities + `dataFilter`); global search returns only table columns, and `POST /:slug/export` runs as one of the table's `exportsTo(format)` actions.

## Masked fields (v5.4)

```ts
import { mask } from '@maxal_studio/kratosjs';

static maskedFields = {
	email: mask.email({ reveal: { ttl: '60s' } }), // j••••••@example.com + an eye button
	iban: mask.last(4), // ••••••1234
	taxId: mask.all(), // also mask.using(value => `${value.slice(0, 2)}••••`)
};
static hooks() {
	return { onReveal: [async ({ user, field, recordId, em }) => { /* write the audit row, never the value */ }] };
}
```

- A mask belongs to the **entity**: every resource on it shows the mask, and related records in other resources' rows too. A resource opts out for its own rows with `{ email: false }`.
- Formatters, titles, exports and global search get the mask; hooks, actions, widgets, routes and jobs read real values: `mask.apply(CustomerResource, records)` masks copies before you send them.
- `reveal: true | { ttl, freshAuth, limit, form }` needs an `onReveal` hook (or `'reveal'` in the logging plugin's `operations`), otherwise the panel refuses to start. The access name is `reveal:<field>` (`registerActionAccessCheckHook`, permissions plugin).
- Ask for a reason first (v5.5): `reveal: { form: () => FormBuilder.make().schema([TextInput.make('reason').required().regex(/\S/)]) }`. The eye button opens the form, the server validates it, `onReveal` gets `formData` (throw a `ValidationError` with a `field` to refuse an answer). No file or rich text field.
- **Do not** make a masked column `sortable()`, `searchable()`, a filter, `defaultSort` or part of `groupBy`: the start fails and says so. A search by the whole value: `mask.email({ search: 'exact' })` + `.searchable()`.
- Only plain values (text, number, date); no primary key, relation, JSON or list. In the edit form the field is sent only after "Change"; never write code that sends a mask back.

## Static builder methods

| Method        | Returns                         | Reference                 |
| ------------- | ------------------------------- | ------------------------- |
| `form()`      | `FormBuilder`                   | `references/forms.md`     |
| `view()`      | `FormBuilder` (5.6+, optional)  | the record page, below    |
| `table()`     | `TableBuilder`                  | `references/tables.md`    |
| `relations()` | `RelationConfig[]`              | `references/relations.md` |
| `widgets()`   | `Widget[]`                      | `references/widgets.md`   |
| `hooks()`     | `ResourceHooks`                 | `references/hooks.md`     |
| `actions()`   | `Record<string, ActionHandler>` | `references/actions.md`   |

## Standard (built-in) actions

View, edit, delete, and the create header button are rendered automatically for every resource — do **not** add them to `table().actions()`. Control them with the `canView` / `canEdit` / `canDelete` / `canCreate` static flags (default `true`):

```ts
export class LogResource extends BaseResource {
	static canCreate = false;
	static canEdit = false;
	static canDelete = false; // "View" stays: see the record page below
}
```

`table().actions([...])` / `.bulkActions([...])` / `.headerActions([...])` are only for your **custom** actions.

## The record page ("View")

It shows the fields of `static view()` (5.6+: a `FormBuilder` that is only shown, never sent), else the fields of `form()`, else (5.6+: a resource whose form is empty) the columns of `table()` with their formatters, links and masks. A `readOnly` resource needs no form for it. What a filter hook or a permission takes away in the form or table is not in the answer either. Before 5.6 a resource without a form shows "No fields to display" there: give it a `form()`.

## Accessing the panel / EM inside a resource

Static methods can reach the panel with `this.getPanel()`, and an EntityManager with `this.getPanel().getEm().fork()`. This is how table cells resolve media (`this.getPanel().resolveMediaUrl(...)`) and how action handlers query the database.
