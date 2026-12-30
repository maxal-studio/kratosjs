---
title: Blocks
---

# Blocks

Blocks are reusable components that can be used to build pages. KratosJs provides several block types:

## WidgetBlock

Display widgets (stats, charts), from a resource or defined on the page itself:

```typescript
import { WidgetBlock } from '@maxal_studio/kratosjs';

// Defined only on the page: it gets no entity, so name the entity in the query
const widget = StatsWidget.make('totalUsers')
	.label('Total Users')
	.render(async em => em.count(User, {}));

WidgetBlock.make(widget).columns(3).title('User Statistics');
```

When a resource's `widgets()` defines a widget with the same name, the data comes from that
resource widget, as does the entity it gets. A user who can't read that resource, or whose
permissions hide that widget, doesn't get the block at all. The first resource with the name
wins, also over the page's own widget of that name.

A widget no resource defines runs itself (since 5.1.1), with no entity. It belongs to no resource,
so no resource access check applies: who may open the page (`pageAccessCheck`) and
`pageBlocksFilter` decide who sees it.

Either way the render function runs its own query, without the resource's `scope` hooks: filter
by the signed-in user yourself (`getRequestContext().auth`) when the numbers must differ per user
or tenant.

## TableBlock

Display tables with data from custom endpoints:

```typescript
import { TableBlock, TableBuilder, TextColumn } from '@maxal_studio/kratosjs';

const table = TableBuilder.make().columns([
	TextColumn.make('name').label('Name'),
	TextColumn.make('email').label('Email'),
]);

TableBlock.make(table)
	.title('Recent Users')
	.subtitle('Last 10 registered users')
	.dataUrl('dashboard/recent-users')
	.columns(6);
```

### TableBlock Properties

- **`dataUrl`**: API endpoint to fetch table data (relative to `apiBaseUrl`)
- **`title`**: Block title
- **`subtitle`**: Block subtitle
- **`columns`**: Number of columns to span (1-12)

### A resource's own table

`TableBlock.forResource(slug)` shows a resource's table as on its own page: the schema,
rows and row actions come from the resource's endpoints, with all of its access checks.
`recordIds(ids)` limits it to some records (the key filter `id`, or `_id` with
`recordIds(ids, '_id')`):

```typescript
TableBlock.forResource('accounts').recordIds([account.id]).title('Account');
```

`recordIds([])` shows an empty table. The list is the resource's own, so the user sees
only rows the resource lets them list (its `scope` hook, `dataFilter`); `recordIds` narrows
what is shown, it grants nothing.

## FormBlock

Display forms that submit to custom endpoints:

```typescript
import { FormBlock, FormBuilder, TextInput } from '@maxal_studio/kratosjs';

const form = FormBuilder.make().schema([
	TextInput.make('name').label('Name').required(),
	TextInput.make('email').label('Email').email().required(),
]);

FormBlock.make(form)
	.title('Edit Profile')
	.subtitle('Update your profile information')
	.submitUrl('profile/update')
	.columns(6);
```

### FormBlock Properties

- **`submitUrl`**: API endpoint to submit form data (relative to `apiBaseUrl`), for your own route
- **`name`**: the block's name on its page (required with `onSubmit`)
- **`onSubmit`**: a server-side submit handler (below)
- **`title`**: Block title
- **`subtitle`**: Block subtitle
- **`columns`**: Number of columns to span (1-12)

### Handling the submit on the server: `onSubmit`

Give the block a `name` and an `onSubmit` handler; the panel serves
`POST <api>/pages/:page/blocks/:name/submit` for it and points the form there:

```typescript
FormBlock.make(
	FormBuilder.make().schema([TextInput.make('email').email().required(), TextInput.make('ticket').required()]),
)
	.name('lookup')
	.title('Find an account')
	.onSubmit(async ({ data, user, em, request }) => {
		const account = await em!.findOne(Account, { email: data.email });
		if (!account) return { message: 'No account with that address' };
		return {
			message: 'Found',
			// Rendered under the form; the row actions run on the accounts resource
			blocks: [TableBlock.forResource('accounts').recordIds([account.id])],
		};
	});
```

What the route does, in order:

1. Auth like every panel API route (a cookie-authenticated write passes the Origin check and
   carries the session's CSRF token, which the admin client sends).
2. The page's `pageAccessCheck` hook (403), and the block must still be on the page after
   the `pageBlocksFilter` hook (404 otherwise, as for an unknown block or one without
   `onSubmit`).
3. The data is validated with the block's form (required fields, rules, select options
   resolved per request); only the form's fields reach the handler. A validation error
   answers 400 with the field.
4. The handler returns `{ message?, redirect?, blocks? }` (or nothing). `blocks` are
   serialized, passed through `pageBlocksFilter`, and widget blocks among them get their
   data; the client renders them under the form. A `redirect` navigates.

Build the block inside the page's `blocks()` (it runs per request), so its form can depend
on the user. The `name` of a block with `onSubmit` must be unique on its page (tabs
included): two such blocks of one name make the page and the submit answer 500.

## TabsBlock

Display content in tabs:

```typescript
import { TabsBlock, FormBlock, FormBuilder, TextInput } from '@maxal_studio/kratosjs';

const profileForm = FormBuilder.make().schema([TextInput.make('name').label('Name')]);

const passwordForm = FormBuilder.make().schema([TextInput.make('password').label('Password').type('password')]);

TabsBlock.make()
	.tab(
		'Profile',
		[FormBlock.make(profileForm).submitUrl('profile/update')],
		'User', // Icon
	)
	.tab(
		'Password',
		[FormBlock.make(passwordForm).submitUrl('profile/change-password')],
		'Lock', // Icon
	)
	.defaultTab(0);
```

### TabsBlock Methods

- **`tab(label, blocks, icon?)`**: Add a tab with label, array of blocks, and optional icon
- **`defaultTab(index)`**: Set the default active tab (0-based index)

## TextBlock

Text on a page: a note, a warning, a thing to do, with a link to where it is done.

```typescript
import { TextBlock } from '@maxal_studio/kratosjs';

TextBlock.make('Three reviews wait for an answer.')
	.title('Reviews')
	.tone('warning')
	.link('Open the reviews', '/reviews');
```

- **`TextBlock.make(text?)`**: plain text. Line breaks are kept; HTML is shown as it is written
- **`tone(tone)`**: `'neutral'` (default), `'info'`, `'success'`, `'warning'` or `'danger'`: its colour and icon
- **`icon(name)`**: another Lucide icon
- **`link(label, url)`**: a path of the panel (`/reviews`, `/page/reports`) or an `http(s)://` address, which opens in a new tab

`blocks()` runs for each request, so a list of things to do is made from what is there now:

```typescript
static async blocks() {
	const waiting = await this.getPanel().getEm().count(Review, { state: 'open' });
	return waiting ? [TextBlock.make(`${waiting} reviews wait.`).tone('warning').link('Open', '/reviews')] : [];
}
```

## Custom Blocks

Beyond the built-in block types you can render your own page block — **no plugin required**. You define a backend `Block` class and register a React component on `mountAdminPanel({ blocks: { ... } })`.

See **[Custom Blocks](/pages/custom-blocks)** for the full guide and a runnable example.

## Block Layout

Blocks use a 12-column grid system. You can specify how many columns a block should span:

```typescript
// Full width
WidgetBlock.make(widget).columns(12);

// Half width
TableBlock.make(table).columns(6);

// Third width
FormBlock.make(form).columns(4);

// Quarter width
WidgetBlock.make(widget).columns(3);
```

Blocks will automatically wrap to the next row when they exceed 12 columns.

## Block Titles and Subtitles

All blocks support optional titles and subtitles:

```typescript
TableBlock.make(table).title('Recent Users').subtitle('Last 10 registered users').columns(6);
```

Titles and subtitles are displayed at the top of the block.

## Combining Blocks

You can combine different block types in a single page:

```typescript
static async blocks() {
  return [
    // Row 1: 3 widgets, each taking 4 columns
    WidgetBlock.make(widget1).columns(4),
    WidgetBlock.make(widget2).columns(4),
    WidgetBlock.make(widget3).columns(4),

    // Row 2: Table taking full width
    TableBlock.make(table).columns(12),

    // Row 3: Form and table side by side
    FormBlock.make(form).columns(6),
    TableBlock.make(table2).columns(6),
  ];
}
```
