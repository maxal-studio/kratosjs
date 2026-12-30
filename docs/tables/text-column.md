---
title: Text Column
---

# Text Column

The text column displays text data in a table.

## Basic Usage

```typescript
import { TextColumn } from '@maxal_studio/kratosjs';

TextColumn.make('name');
```

`true` and `false` are shown as "Yes" and "No" in the user's language, and an empty value as an empty cell. For other words
use `.formatStateUsing(value => (value ? 'Paid' : 'Open'))`; to change the value in the list use a
[toggle](./toggle-column.md).

A dotted name reads a [populated relation](./overview.md#relations): `TextColumn.make('author.name')` with
`.populate([{ path: 'author', select: 'name' }])`.

## Sorting

```typescript
TextColumn.make('name').sortable();
```

## Searching

Enable search for this column:

```typescript
TextColumn.make('name').searchable();
```

Search across multiple columns (e.g., search in both `name` and `surname` fields):

```typescript
TextColumn.make('name').searchable().searchUsing(['name', 'surname']);
```

When using `searchUsing()`:

- The search query is split by spaces into individual terms
- Each term is searched across all specified fields
- For example, searching "John Doe" will find records where:
    - "John" appears in `name` OR `surname` AND
    - "Doe" appears in `name` OR `surname`
- This enables more flexible search across related fields

### Search modes

`searchable({ mode })` sets how the column matches:

```typescript
TextColumn.make('name').searchable(); // 'contains' (default): a substring
TextColumn.make('code').searchable({ mode: 'prefix' }); // the value starts with each term
TextColumn.make('email').searchable({ mode: 'exact' }); // equals the whole search text
```

`contains` and `prefix` are case-insensitive on every database, and `%` or `_` in the
search match only themselves. An `exact` column never matches part of a value, which suits
identifiers (an email, an order number) that must not be listed by a partial search.
Global search uses the same modes. Pair it with
[`requireSearch()`](./overview.md#searching) for a lookup table.

## Formatting

### Badge

Display as a badge:

```typescript
TextColumn.make('status').badge().colors({
	active: 'success',
	inactive: 'danger',
});
```

### Money Format

Format as currency — `money(currency = 'USD', divideBy?, options?)`:

```typescript
TextColumn.make('price').money('USD'); // 1234.56 → $1,234.56

// Stored in minor units: divide first
TextColumn.make('priceCents').money('USD', 100); // 123456 → $1,234.56

// Sub-cent amounts (e.g. AI costs stored in micro-dollars)
TextColumn.make('costMicros').money('USD', 1_000_000, { maximumFractionDigits: 6 }); // 2475 → $0.002475

// Fixed decimals
TextColumn.make('rate').money('EUR', undefined, { decimals: 4 }); // 5 → €5.0000
```

| Option                  | Meaning                                                  |
| ----------------------- | -------------------------------------------------------- |
| `decimals`              | Exact fraction digits (sets minimum and maximum)         |
| `minimumFractionDigits` | At least this many fraction digits (default: currency's) |
| `maximumFractionDigits` | At most this many fraction digits (default: currency's)  |

The value is formatted in the browser with `Intl.NumberFormat` in the active locale, in
table cells and the view modal. Digits must be integers from 0 to 20, and the minimum can't
exceed the maximum: `money()` throws when the column is defined otherwise.

### Date Format

Format as date:

```typescript
TextColumn.make('createdAt').date('YYYY-MM-DD');
```

### Date Time Format

Format as date and time:

```typescript
TextColumn.make('createdAt').dateTime();
```

### Relative Time

Format as relative time (e.g., "2 hours ago"):

```typescript
TextColumn.make('createdAt').since();
```

### Custom Formatting

Use a function to format the value:

```typescript
TextColumn.make('name').formatStateUsing((value, record) => {
	return `${record.firstName} ${record.lastName}`;
});
```

The row holds only the fields the table's columns show. Name any other field the formatter
reads with `needs()`; the list then loads it, and does not send it to the browser:

```typescript
TextColumn.make('total')
	.needs('gross', 'tax')
	.formatStateUsing((_value, row) => `${row.gross} incl. ${row.tax} tax`);
```

(A related record comes with the table's `populate()`. The table's `extraFields()` loads fields
too, and sends them to the browser with every row.)

`formatStateUsing` runs once per row. When a value needs a query (a count of related
records, a lookup in another table), that is one query per row: a page of 25 rows runs 25.
Format the column for the whole page at once with `formatStatesUsing`, which receives every
row and returns one value per row (an array, in row order) or a `Map` keyed by the row's `id`:

```typescript
TextColumn.make('postCount')
	.label('Posts')
	.formatStatesUsing(async rows => {
		const em = getRequestContext()!.em!;
		const counts = await em.getConnection().execute(
			`select author_id as id, count(*) as n from post
			 where author_id in (${rows.map(() => '?').join(',')}) group by author_id`,
			rows.map(row => row.id),
		);
		return new Map(counts.map((c: any) => [c.id, Number(c.n)])); // rows not in the map: empty
	});
```

Columns are formatted in order, each seeing the values the columns before it produced. A column
has one or the other: the later call of `formatStateUsing`/`formatStatesUsing` wins.

You can format the `id` column too: the row's buttons, inline edits and selection keep using the
stored key. In formatters of later columns, `row.id` is then the formatted text and `row._id` the
stored key.

## Styling

### Font Weight

```typescript
TextColumn.make('name').weight('bold');
```

### Font Size

```typescript
TextColumn.make('title').size('lg');
```

### Line Clamp

Limit lines with ellipsis:

```typescript
TextColumn.make('description').lineClamp(3);
```

### HTML Rendering

By default, HTML tags are stripped from text content. To render HTML content:

```typescript
// Render HTML content (e.g., "<strong>Bold</strong>" will display as bold)
TextColumn.make('content').stripHtml(false);
```

To explicitly strip HTML (default behavior):

```typescript
TextColumn.make('content').stripHtml(); // or stripHtml(true)
```

## Deeplinks

Navigate to resources or pages using React Router (avoids full page redirects):

### Navigate to Resource View Modal

```typescript
TextColumn.make('userName')
	.formatStateUsing((value, row) => `${row.user?.name} ${row.user?.surname}`)
	.deeplink({
		resource: 'users',
		id: (value, row) => row.user?._id,
	});
```

### Navigate to Resource Edit Modal

```typescript
TextColumn.make('userName')
	.formatStateUsing((value, row) => row.user?.name)
	.deeplink({
		resource: 'users',
		id: (value, row) => row.user?._id,
		edit: true,
	});
```

### Link by a field of the row

```typescript
TextColumn.make('gameTitle').deeplink({ resource: 'games', idField: 'game.id' });
```

`idField` names the field that holds the record's id: a plain field (`gameId`) or the key of a relation (`game.id`). The server
reads it, so it needs no column and no `extraFields()`, and the browser gets only the id. A row where it is empty shows plain
text. Another field of a relation (`game.studio.id`, `game.code`) needs that relation in the table's
[`populate()`](/tables/overview#relations). A masked, hidden or lazy field stops the start with an error.

### Link to a list

```typescript
TextColumn.make('lateRefunds').deeplink({ resource: 'refunds', tab: 'late' });
```

Opens the resource's list on that [tab](/tables/tabs).

### Navigate to Page

```typescript
TextColumn.make('dashboardLink')
	.formatStateUsing(() => 'Go to Dashboard')
	.deeplink({
		page: 'dashboard',
	});
```

**Notes:**

- Deeplinks use React Router for SPA navigation (no page reload)
- For resources, give one of `id`, `idField` and `tab`. `id` can be:
    - A function with signature `(value, row) => string` where `value` is the column value and `row` is the entire record
    - A static string (rare use case)
- Set `edit: true` to open the edit modal instead of view modal
- A link is shown only to a user who may open its target; others see plain text. With `edit: true`, a user who may not edit gets a link to the record's view
- Links have a real address: they can be opened in a new browser tab or copied
- Deeplink text is styled as a link (blue color, underline on hover, cursor pointer)

## Copyable

Make the text copyable:

```typescript
TextColumn.make('apiKey').copyable().copyMessage('Copied!');
```

## Alignment

```typescript
TextColumn.make('amount').alignment('right');
```

## Width

```typescript
TextColumn.make('name').width(200);
```

## Complete Example

```typescript
TextColumn.make('name').label('Full Name').sortable().searchable().weight('bold').copyable();
```
