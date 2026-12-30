# Table filters

Filters go on the table via `.filters([...])`. Import from `@maxal_studio/kratosjs`.

```ts
import { TableBuilder, SelectFilter, TernaryFilter, DateFilter } from '@maxal_studio/kratosjs';

static table() {
	return TableBuilder.make()
		.columns([...])
		.filters([
			SelectFilter.make('status').options({ pending: 'Pending', paid: 'Paid', shipped: 'Shipped' }),
			TernaryFilter.make('active').label('Active'),
			DateFilter.make('createdAt').label('Created'),
		])
		.filtersLayout('popover'); // optional layout control
}
```

## Filter types

| Class                | Use                                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `SelectFilter`       | Dropdown of `.options({ value: label })`; filters where the column equals the chosen value. Supports `.multiple()`. |
| `TernaryFilter`      | Three-state (all / true / false) for booleans.                                                                      |
| `DateFilter`         | Date or date-range filtering on a date column.                                                                      |
| `QueryBuilderFilter` | Advanced multi-condition builder (AND/OR groups) over allowed fields.                                               |
| `CustomFilter`       | Fully custom filter backed by your own React component + server predicate.                                          |

`QueryBuilderFilter` and `CustomFilter` have matching client components (`QueryBuilderFilterComponent`, `CustomFilterComponent`) exported from `@maxal_studio/kratosjs-react` when you need to customize rendering.

`SelectFilter.options(async ({ user, em }) => ({ value: label }))` computes the options on the server per request (in the table schema endpoint), e.g. "my open lookups". Any function (async or not) is called per request, never at build time. Values are not checked against the options: scope what the user may list with the resource's `scope` hook.

## Notes

- Filters are declarative and serialize to the client; the server applies them to the MikroORM query.
- Combine with `.searchable()` (free-text search across searchable columns) and column `.sortable()` for a full list experience.
- For grouped metrics above the table, use `.metrics([...])` and `.groupBy(field)` / `.grouping(...)` on the `TableBuilder`.
- A column that the permissions plugin or a `tableSchemaFilter` hook hides from a user takes its filter, its query-builder constraints and its place as the default sort with it (5.6+; the server still sorts by the default). Tabs are not touched: give a tab whose rule tells a hidden value only to users who may know it.
- Relation fields use `->` (`textConstraint('author->name', 'Author')`, a filter named `author->name`); the table must declare them. On SQL the condition is joined into the list query (no extra query); on MongoDB the related ids are looked up first. Two filters on one relation both apply.

## Filters in the address (5.6+)

A resource's list page keeps tab, filters, sort and page in its address (`/orders?tab=late&filter.status=open&sort=-createdAt&page=2`), so reload, Back and shared links show the same rows. Build such links in emails or widgets with these names (`tab=` is "All", `filter.x=` clears a default, `filter.created.from=2026-01-01`). Never in it: the search text, query-builder rules, custom filters. `.inUrl(false)` keeps a select, ternary or date filter out (personal data: addresses end up in history and logs); `.inUrl()` opts a `CustomFilter` in when its value is a text, a list of texts or `{ from, to }`.

Without `.label()` a filter is called like the column of the same name, else by its name in words (5.6+; before, by its raw name: "All state").
