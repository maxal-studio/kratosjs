# Tables

`table()` returns `TableBuilder.make().columns([ ...columns ])` plus optional actions, filters, and query settings.

```ts
import { TableBuilder, TextColumn, ImageColumn, ToggleColumn } from '@maxal_studio/kratosjs';

static table() {
	return TableBuilder.make()
		.columns([
			TextColumn.make('name').searchable().sortable(),
			TextColumn.make('price').money('USD').sortable(),
			TextColumn.make('status').badge(),
			ToggleColumn.make('active').sortable(),
			TextColumn.make('createdAt').dateTime(),
		])
		.searchable()
		.paginate(10)
		.defaultSort('createdAt', 'desc');
}
```

## Column types

`TextColumn`, `IconColumn`, `ImageColumn`, `VideoColumn`, `MediaColumn`, `ColorColumn`, `TagsColumn`, `BadgeColumn`, `ViewColumn`, `ToggleColumn`, `CheckboxColumn`, `SelectColumn`, `TextInputColumn`.

> There is **no** `BooleanColumn` — use `ToggleColumn` or `CheckboxColumn`. `ImageColumn` supports `.circular()`.

## Formatting methods (shared)

- `.formatStateUsing((value, row) => ...)` — transform the cell. **May be async.** Return a string/number, or HTML (with `.stripHtml(false)`). Runs **once per row** — a query in it is N queries per page.
- `.formatStatesUsing(async rows => ...)` — format the column for the whole page in one call (one grouped query for counts/lookups); return an array in row order or a `Map` keyed by row `id`. Replaces `formatStateUsing` on that column.
- `.needs('gross', 'tax')` (5.4+) — the other fields this column's formatter reads. The row holds only what columns show; `needs` loads more **without sending it to the browser** (unlike `extraFields`). Not for relations: use `populate`.
- Formatting the `id` column is safe since 5.4 (row buttons keep the stored key). Later formatters see the formatted `row.id`; `row._id` is the stored key. Before 5.4 it broke the row's buttons.
- `.stripHtml(false)` — render the returned string as HTML (default strips tags). Required for `references/cells.md` identity cells.
- `.money(currency = 'USD', divideBy?, { decimals?, minimumFractionDigits?, maximumFractionDigits? })` — `1234.56` → `$1,234.56`; `.money('USD', 100)` for cents; `.money('USD', 1_000_000, { maximumFractionDigits: 6 })` shows micros as `$0.002475`. (Before v4 `divideBy` was ignored.)
- `.date(format?)` / `.dateTime(format?)` — format dates.
- `.badge(condition?)` — render the value in a colored badge.
- `.color(color)` — colored swatch/value.
- `.sortable(cond?)` / `.searchable(cond?)` — enable sorting / per-column search.
- `.deeplink({ resource, id | idField | tab, edit? })` or `.deeplink({ page })` — make the cell link to a record, list or page (see below).
- `TextColumn` shows booleans as Yes/No (5.6+; before, `false` was an empty cell). A dotted name reads a populated relation (5.6+): `TextColumn.make('author.name')` with `.populate([{ path: 'author', select: 'name' }])`.
- `TextColumn` extras: `.limit(n)`, `.limitedListExpandable()`, `.weight(...)`, `.lineClamp(n)`, `.rowIndex()`.

## Deeplinks

```ts
TextColumn.make('brandCard')
	.formatStateUsing(async (_, row) => brandCell(this.getPanel(), row.brand))
	.stripHtml(false)
	.deeplink({ resource: 'brands', idField: 'brand.id' }); // 5.6+; before: id: (_, row) => String(row.brand?.id ?? '')
```

`DeeplinkConfig`: `{ resource?: slug, page?: slug, id?: string | (value, row) => string, idField?: string, tab?: string, edit?: boolean }`. `resource` and `page` are mutually exclusive; a resource takes exactly one of:

- `idField` (5.6+, prefer it): the row field with the id (`'brandId'`, or a relation's key `'brand.id'`). Read on the server: no column or `extraFields` needed; a relation's other fields (`'brand.owner.id'`) need that relation in `populate()`. An empty one shows plain text. Refused at start when a list can't load it (hidden, lazy, masked, not populated).
- `tab` (5.6+): opens the resource's list on that tab.
- `id`: a string, or a function that runs **in the browser** on the row as sent.

Since 5.6 a user who may not open the target sees plain text (the resource's read access, `pageAccessCheck`), and `edit: true` falls back to the view. If `id` resolves to a falsy value, the link falls back to the resource **list** — a common source of the "goes to the list, not the record" bug (see `references/gotchas.md`).

## Projecting extra fields — `extraFields` + `populate`

By default only fields with a column are loaded onto each row. For a plain field that only a formatter reads, use the column's `.needs('field')` (5.4+). To use raw fields in the browser (a deeplink's `id` function, a custom column), a media `image` for a cell, or relation objects, project them:

```ts
.extraFields(['image'])            // MUST come first — extraFields REPLACES the projection list
.populate([{ path: 'brand' }, { path: 'category' }])  // populate APPENDS relation paths
```

The list **query** selects only these too (columns, `extraFields`, `needs`, key, populated relations — a relation's key and `select` fields when it has `select`), so a big text column the table doesn't show is never read. A computed column (`persist: false`, formula, embeddable) makes it load the whole row; `lazy` properties are never loaded by a list.

**Order matters:** call `.extraFields()` before `.populate()`. `extraFields()` replaces the internal projection list; `populate()` appends to it. Reversed, `extraFields` wipes the populated relations. (Gotcha #1.)

## Actions on a table

```ts
.actions(productRowActions())         // per-row custom actions
.bulkActions(productBulkActions())    // operate on selected rows
.headerActions(productHeaderActions())// whole-table actions (no selection)
```

See `references/actions.md`. Do not add view/edit/delete here — they're built in.

## Query & layout methods

`.searchable()`, `.paginate(n)`, `.simplePagination()` (no count query; previous/next only — for large tables), `.requireSearch()` (v5: no rows until a search, or a key filter `filters.id`, is given; answers `needsSearch: true`; relation selects of the resource use the same list), `.paginationPageOptions([...])`, `.defaultSort(field, 'asc'|'desc')`, `.filters([...])` (→ `references/filters.md`), `.groupBy(field)` / `.grouping(...)`, `.metrics([...])`, `.tabs([...])` (5.6+: the page sends the tab's key, the server applies the rules of now, so `new Date()` in a rule stays right), `.poll(ms)`, `.striped()`, `.exportable()`, `.queryBuilder(...)`, `.defaultLayout(...)`, `.gridColumns(...)`, `.showColumnSettings()`.

Column search modes (v5): `TextColumn.make('email').searchable({ mode: 'exact' })` (whole search text), `'prefix'`, or `'contains'` (default). `contains`/`prefix` are case-insensitive everywhere and treat `%`/`_` literally.
