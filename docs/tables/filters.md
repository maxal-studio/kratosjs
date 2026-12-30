---
title: Filters
---

# Filters

Filters allow users to filter table data. KratosJs provides three types of filters: SelectFilter, TernaryFilter, and QueryBuilderFilter.

## SelectFilter

SelectFilter provides a dropdown to filter by specific values.

### Basic Usage

```typescript
import { SelectFilter } from '@maxal_studio/kratosjs';

SelectFilter.make('role').label('Role').options({
	admin: 'Admin',
	user: 'User',
	guest: 'Guest',
});
```

### Options

Set the available filter options:

```typescript
SelectFilter.make('role').options({
	admin: 'Administrator',
	user: 'User',
	guest: 'Guest',
});
```

Options can also come from an `async` function, resolved on the server per request when
the table schema is served (the signed-in user and the request's entity manager):

```typescript
SelectFilter.make('lookupId')
	.label('My open lookups')
	.options(async ({ user, em }) => {
		const lookups = await em!.find(Lookup, { owner: user?.id, closed: false });
		return Object.fromEntries(lookups.map(l => [String(l.id), l.title]));
	});
```

Any function is called per request (an `async` one, one returning a promise, or one
returning the options), never when the table is built. The filter's values are not checked against its options on
the server (any value of the filtered field may be sent); scope what a user may list with
the resource's `scope` hook. The admin client caches table schemas per session.

### Placeholder

Set placeholder text:

```typescript
SelectFilter.make('role')
	.options({...})
	.placeholder('All roles');
```

### Multiple Selection

Allow multiple selections:

```typescript
SelectFilter.make('tags')
	.options({
		frontend: 'Frontend',
		backend: 'Backend',
		design: 'Design',
	})
	.multiple();
```

### Label

```typescript
SelectFilter.make('role').label('Role');
```

Without `label()` a filter is called like the column of the same name, else by its name in words (`reviewState`: "Review state").

## TernaryFilter

TernaryFilter provides three states: true, false, and all (null).

### Basic Usage

```typescript
import { TernaryFilter } from '@maxal_studio/kratosjs';

TernaryFilter.make('active')
	.label('Active Status')
	.placeholder('All')
	.trueLabel('Active only')
	.falseLabel('Inactive only');
```

### Placeholder

Set placeholder text for the "all" state:

```typescript
TernaryFilter.make('active').placeholder('All users');
```

### True Label

Set label for true state:

```typescript
TernaryFilter.make('active').trueLabel('Active only');
```

### False Label

Set label for false state:

```typescript
TernaryFilter.make('active').falseLabel('Inactive only');
```

### Nullable

Control if the "all" option is available:

```typescript
TernaryFilter.make('active').nullable(false); // Remove "all" option
```

### Label

```typescript
TernaryFilter.make('active').label('Active Status');
```

## QueryBuilderFilter

QueryBuilderFilter provides advanced filtering with complex conditions.

### Basic Usage

```typescript
import { QueryBuilderFilter, textConstraint, numberConstraint, selectConstraint } from '@maxal_studio/kratosjs';

QueryBuilderFilter.make('advanced')
	.label('Advanced Filters')
	.constraints([
		textConstraint('name', 'Name'),
		textConstraint('email', 'Email'),
		numberConstraint('coins', 'Coins'),
		selectConstraint('role', 'Role', {
			admin: 'Admin',
			user: 'User',
		}),
	]);
```

### Constraint Helpers

KratosJs provides helper functions to create common constraints:

#### textConstraint

```typescript
textConstraint('name', 'Name');
```

Operators: `equals`, `notEquals`, `contains`, `startsWith`, `endsWith`, `isNull`, `isNotNull`

#### numberConstraint

```typescript
numberConstraint('coins', 'Coins');
```

Operators: `equals`, `notEquals`, `greaterThan`, `greaterThanOrEqual`, `lessThan`, `lessThanOrEqual`, `between`, `notBetween`, `isNull`, `isNotNull`

#### selectConstraint

```typescript
selectConstraint('role', 'Role', {
	admin: 'Admin',
	user: 'User',
});
```

Operators: `equals`, `notEquals`, `in`, `notIn`

#### booleanConstraint

```typescript
booleanConstraint('active', 'Is Active');
```

Operators: `equals`, `notEquals`

#### dateConstraint

```typescript
dateConstraint('createdAt', 'Created At');
```

Operators: `equals`, `notEquals`, `before`, `after`, `between`, `isNull`, `isNotNull`

### Custom Constraints

Create custom constraints:

```typescript
QueryBuilderFilter.make('advanced').constraints([
	{
		name: 'customField',
		label: 'Custom Field',
		dataType: 'text',
		operators: [
			{ name: 'equals', label: 'Equals' },
			{ name: 'contains', label: 'Contains' },
		],
	},
]);
```

### Constraint Picker Columns

Set the number of columns for the constraint picker:

```typescript
QueryBuilderFilter.make('advanced').constraintPickerColumns(2);
```

### Constraint Picker Width

Set the width of the constraint picker:

```typescript
QueryBuilderFilter.make('advanced').constraintPickerWidth('300px');
```

### Searching Related Fields

You can filter on populated relation fields using the `->` separator in query builder constraints. This allows you to search across related data efficiently.

#### Requirements

1. **Define the relation in populate**: The relation must be defined in `.populate()` with the correct `path`
2. **Use `->` separator**: Use `->` instead of `.` to denote relation paths (e.g., `userId->name`, not `userId.name`)
3. **Register the entity**: The related entity must be registered with MikroORM via a resource or plugin

#### Example: Filtering on Related Fields

```typescript
import { TableBuilder, QueryBuilderFilter, textConstraint } from '@maxal_studio/kratosjs';

TableBuilder.make()
	.populate([{ path: 'userId', select: 'name surname' }])
	.columns([...])
	.filters([
		QueryBuilderFilter.make('advancedSearch')
			.label('Advanced Search')
			.constraints([
				textConstraint('title', 'Title'),
				textConstraint('description', 'Description'),
				textConstraint('userId->name', 'User Name'),
				textConstraint('userId->surname', 'User Surname'),
			]),
	]);
```

#### How It Works

When you use a constraint with the `->` separator (e.g., `userId->name`):

1. **Backend Processing**: The adapter detects the `->` separator in the field name
2. **SQL databases**: the condition becomes a condition on the relation
   (`{ userId: { name: { $like: '%John%' } } }`), which MikroORM joins into the list query
   itself; a one-to-many or many-to-many relation is paged through a subquery and counted
   once per record. No extra query, however many related records match.
3. **MongoDB** (no joins): the related collection is queried first for the matching ids, and
   the filter becomes an `$in` on the relation.
4. **Result**: Only records matching the related field criteria are returned

#### Example Query Flow

```typescript
// User filters: userId->name contains "John"
// SQL:     select … from post left join user on … where user.name like '%John%'  (one query)
// MongoDB: 1. users { name: /John/i } → [id1, id2]   2. posts { userId: { $in: [id1, id2] } }
// Result: Only posts by users named "John"
```

Two filters on the same relation (`userId->name` and `userId->surname`) both apply.

#### Important Notes

- **Always use `->` separator**: Never use `.` for relation fields as it conflicts with MongoDB's native dot notation for embedded JSON values
- **Model is required**: The relation must have the `model` parameter in `.populate()` for the filtering to work
- **Works with all constraint types**: You can use `textConstraint`, `numberConstraint`, `selectConstraint`, etc. with related fields
- **Null checks on SQL**: `isNull` on a relation field (`userId->name` is empty) also matches
  records without a related record (the join is a left join)

## Using Filters in Tables

Add filters to a table:

```typescript
import {
	TableBuilder,
	SelectFilter,
	TernaryFilter,
	QueryBuilderFilter,
	textConstraint,
	numberConstraint,
	selectConstraint,
} from '@maxal_studio/kratosjs';

TableBuilder.make()
	.columns([...])
	.filters([
		SelectFilter.make('role')
			.label('Role')
			.options({
				admin: 'Admin',
				user: 'User',
			})
			.placeholder('All roles'),
		TernaryFilter.make('active')
			.label('Active Status')
			.placeholder('All')
			.trueLabel('Active only')
			.falseLabel('Inactive only'),
		QueryBuilderFilter.make('advanced')
			.label('Advanced Filters')
			.constraints([
				textConstraint('name', 'Name'),
				textConstraint('email', 'Email'),
				numberConstraint('coins', 'Coins'),
				selectConstraint('role', 'Role', {
					admin: 'Admin',
					user: 'User',
				}),
			]),
	]);
```

## Filter Layout

Set the filter layout:

```typescript
TableBuilder.make()
	.filtersLayout('dropdown') // or 'inline', 'sidebar'
	.filters([...]);
```

## Complete Example

```typescript
import {
	TableBuilder,
	SelectFilter,
	TernaryFilter,
	QueryBuilderFilter,
	textConstraint,
	numberConstraint,
	selectConstraint,
} from '@maxal_studio/kratosjs';

TableBuilder.make()
	.populate([{ path: 'userId', select: 'name surname' }])
	.columns([...])
	.filters([
		SelectFilter.make('role')
			.label('Role')
			.options({
				admin: 'Admin',
				user: 'User',
				guest: 'Guest',
			})
			.placeholder('All roles')
			.multiple(),
		TernaryFilter.make('active')
			.label('Active Status')
			.placeholder('All')
			.trueLabel('Active only')
			.falseLabel('Inactive only'),
		QueryBuilderFilter.make('advanced')
			.label('Advanced Filters')
			.constraints([
				textConstraint('name', 'Name'),
				textConstraint('email', 'Email'),
				numberConstraint('coins', 'Coins'),
				selectConstraint('role', 'Role', {
					admin: 'Admin',
					user: 'User',
				}),
				// Filter on related user fields
				textConstraint('userId->name', 'User Name'),
				textConstraint('userId->surname', 'User Surname'),
			]),
	]);
```

## Filters in the address

A resource's list page keeps its state in the address: `/admin/orders?tab=late&filter.status=open&sort=-createdAt&page=2`.
A reload, the Back button and a link you send show the same rows. The address says only what differs from how the table starts.

| In the address                           | Meaning                                                |
| ---------------------------------------- | ------------------------------------------------------ |
| `tab=late`, `tab=`                       | The open [tab](./tabs.md); empty for "All"             |
| `filter.status=open`, `filter.status=`   | A filter's value; empty for a default that was cleared |
| `filter.created.from=2026-01-01`, `.to=` | The ends of a date filter                              |
| `sort=createdAt`, `sort=-createdAt`      | The sorted column; `-` for descending                  |
| `page=2`, `perPage=50`                   | The page, and the page size when it was changed        |

An address ends up in the browser's history, in links and in server logs. So the search text, custom filters and the rules of
a query builder are never in it, and while one of these is active the page number is not either. Select, ternary and date
filters are. Turn it off for one that is personal, and on for a custom filter with a plain value:

```typescript
SelectFilter.make('patient')
	.options(async () => patients())
	.inUrl(false);
CustomFilter.make('region').component('RegionFilter').inUrl();
```

A custom filter's value must be a text, a list of texts, or `{ from, to }`; a number comes back as text.

Tables on pages, in relations and in dialogs leave the address alone.

## What a client may send

The list routes (a resource's list, export and related lists) accept only what the
table offers the user, after the panel's `tableSchemaFilter`:

- **Filters**: the table's declared filters by name (and the primary key, `id`, to load
  records by id), with plain values: a string, number or boolean, a list of them, or a
  `{ from, to }` range. A value with query operators (`{ $like: ... }`), an undeclared
  column or a `relation->field` path the table does not declare answers `400`. A
  `CustomFilter` may send a structured value for your hooks, still without operators.
- **Query builders**: each rule must use one of its `QueryBuilderFilter`'s constraints
  (and nested groups too).
- **Tab**: the key of one of the table's [tabs](./tabs.md) (`tab`). The rules themselves, as pages before 5.6 send them, are
  accepted only when they are one of the table's own tabs; the table's copy is used.
- **Sort**: a `sortable()` column (or the default sort); any other sort is ignored, and the default one applies.
- **Paging**: `page` from 1; `perPage` from 1 up to 100, or up to the largest page size
  the table offers (`recordsPerPageOptions`).
- **Search**: up to 200 characters.

A column that the hook takes away from a user is gone from all of this: its filter, a constraint on it, a filter on the field it sorts by or
on the same field of a relation, and its place as the default sort. The list still opens in the order of `defaultSort()`, which the server
applies, but the user can't choose it or turn it round. The field counts by each of its names (`payCode`, `pay_code`) and by every path to it, so a
`CustomFilter` on a relation can't reach it either; for such a user its value may hold only fields that the relation has. A shown column doesn't
search in a hidden one (`searchUsing`) and can't be sorted by its field (`sortUsing`). A filter on a field that never was a column stays, unless a
`formSchemaFilter` hook takes the field out of the form or the record's page.
The same goes for what the rows carry: with `salary` hidden, a loaded `manager` has no `salary`, unless a column `manager.salary` is shown.
Tabs stay too: their rules are yours. A tab "Salary over 5000" tells which records those are, so give it only to users who may know.

Your own code (hooks, `adapter.list()`) is not limited: a `beforeList` hook may add any
filter to `ctx.input.params`.
