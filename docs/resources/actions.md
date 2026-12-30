---
title: Actions
---

# Actions

Actions allow you to perform operations on individual records (row actions) or multiple records (bulk actions) in a table.

## Row Actions

Row actions appear in each table row and operate on a single record.

### Standard Actions (View / Edit / Delete)

View, edit, and delete are **built in** — KratosJs renders them automatically for every
resource, so you don't add them to `.actions()`. They are controlled by static flags on the
resource class, each defaulting to `true`:

```typescript
export class UserResource extends BaseResource {
	static canView = true; // show the view action (default: true)
	static canEdit = true; // show the edit action (default: true)
	static canDelete = true; // show the delete action (default: true)
	static canCreate = true; // show the "create" header action (default: true)
}
```

Set any flag to `false` to hide the corresponding standard action:

```typescript
export class LogResource extends BaseResource {
	static canCreate = false;
	static canEdit = false;
	static canDelete = false;
	// canView left at its default: each record still has its page
}
```

"View" opens [the page of the record](./creating-resources.md#the-page-of-a-record): the fields of the form, or the
columns of the table for a resource without one.

The `.actions()` array is only for your own custom row actions (below).

### Custom Actions

Create custom actions with forms and confirmation:

```typescript
import { Action, FormBuilder, Toggle, TextInput } from '@maxal_studio/kratosjs';

Action.make('verify')
	.label('Verify')
	.icon('BadgeCheck')
	.color('success')
	.form(
		FormBuilder.make().schema([
			Toggle.make('isVerified').label('Is Verified').default(false),
			TextInput.make('verifyReason')
				.label('Verification Reason')
				.required()
				.hidden(context => !context.get('isVerified')),
		]),
	)
	.requiresConfirmation()
	.modalDescription('Are you sure you want to verify this user?');
```

### Action Options

All actions support these methods:

#### Label

```typescript
Action.make('archive').label('Archive');
```

#### Icon

```typescript
Action.make('archive').icon('Archive');
```

#### Color

```typescript
Action.make('archive').color('gray');
```

The colour of the action's text, in menus, on the record's page, above the table and in the bar of a selection: `danger`,
`warning`, `success`, `primary` or `gray`. These are readable in the light and the dark theme. `danger` also makes the
button of its confirmation red.

CSS classes work too. They must exist in the built stylesheet (KratosJs's own or your `panel.css`), and be readable in
both themes: `.color('text-purple-700 dark:text-purple-300')`.

#### Requires Confirmation

```typescript
Action.make('delete').requiresConfirmation();
```

#### Modal Heading

```typescript
Action.make('delete').modalHeading('Confirm Deletion');
```

#### Modal Description

```typescript
Action.make('delete').modalDescription('Are you sure you want to delete this record?');
```

#### Form

Add a form to collect data before executing the action (select options may come from an
`async ({ user, em }) => options` function, resolved per request: see
[Select](../forms/select.md)):

```typescript
Action.make('verify').form(
	FormBuilder.make().schema([
		Toggle.make('isVerified').label('Is Verified'),
		TextInput.make('reason').label('Reason').required(),
	]),
);
```

The button that sends the form has the action's label ("Verify"). `submitLabel()` gives it a text of its own:

```typescript
Action.make('closePayouts').label('Close payouts…').submitLabel('Close now').form(/* … */);
```

#### Per-record visibility: `visible` / `hidden` / `disabled`

Hide or grey out an action per record and per user. The condition gets `{ record, user }`
and may be `async`; it runs **on the server**, never in the browser:

```typescript
Action.make('approve')
	// Not offered to the admin who asked for the hold
	.visible(({ record, user }) => record.requestedBy !== user?.id);

Action.make('reopen')
	// Shown, but greyed out until the hold is closed
	.disabled(({ record }) => record.status !== 'closed');
```

- Row and bulk actions are evaluated for every row of a list answer (rows carry
  `__actions: { approve: { visible, disabled } }`), and for the record in the record view.
  The row menu leaves hidden actions out and shows disabled ones greyed; the bulk bar does
  the same when any selected row hides or disables the action.
- Header actions are evaluated without a record (`record` is undefined) when the table
  schema is served: hidden ones are left out, disabled ones are greyed.
- The same conditions are **enforced when the action runs**: if one target record hides or
  disables the action, the request is refused with 403 `This action is not available for
this record`. Hiding in the UI is not the only check.
- `record` is the stored row: on lists only the table's columns plus `extraFields`. Put the
  fields a condition reads (`requestedBy`, `status`) in a column or in `extraFields`. When
  the action runs, the records are loaded whole.
- A condition that throws counts as hidden.
- Actions that share a name (a row `close` and a bulk `close`) share their conditions: the
  action endpoint only gets the name, so every condition of that name must hold, and the
  list shows the merged state (hidden if one hides, greyed if one disables).
- An export action (`exportsTo('csv')`) runs on the export endpoint; its conditions are
  enforced there too (for each selected record, or without a record for a header action).
- Row and bulk actions need records: a request without `recordIds` (or with an empty list) is
  refused with `400 records_required`, so a row action's conditions can't be skipped by sending
  no record. Only header actions run without records.

#### Actions that change records: `writes()`

By default an action needs only read access (`canView`) to the resource. Declare an action
that changes records with `writes()`: running it then also needs `canEdit` (and the resource
must not be `readOnly`), and it is not offered to users who cannot edit.

```typescript
Action.make('recalculate').writes();
```

## Bulk Actions

Bulk actions operate on multiple selected records:

```typescript
import { BulkAction } from '@maxal_studio/kratosjs';

BulkAction.make('delete')
	.label('Delete Selected')
	.icon('Trash2')
	.color('danger')
	.requiresConfirmation()
	.modalDescription('Are you sure you want to delete the selected records?');
```

### Bulk Action Options

Bulk actions support all the same options as row actions, plus:

#### Deselect Records After Completion

```typescript
BulkAction.make('export').deselectRecordsAfterCompletion(false); // Keep selection after action
```

## Action Handlers

Actions are handled in the resource's `actions()` method (or inline, see below):

```typescript
import type { ActionHandler } from '@maxal_studio/kratosjs';

static actions(): Record<string, ActionHandler> {
	return {
		verify: async ({ records = [], formData = {}, em, user }) => {
			for (const record of records) {
				const entity = await em!.findOneOrFail(User, { id: record.id });
				entity.isVerified = formData.isVerified ?? false;
				entity.verifyReason = formData.verifyReason || null;
				entity.verifiedBy = user?.id;
			}
			await em!.flush();

			return {
				success: true,
				message: `${records.length} user(s) verified successfully`,
			};
		},
		archive: async ({ records = [], em }) => {
			const ids = records.map(record => record.id);
			await em!.nativeUpdate(User, { id: { $in: ids } }, { archived: true, archivedAt: new Date() });

			return {
				success: true,
				message: `${ids.length} user(s) archived successfully`,
			};
		},
	};
}
```

### Inline handlers

A handler can also be given on the action itself with `.action()`. It receives the same
`ActionHandlerData` and answers the same way. The server runs it when `actions()` has no
handler of that name; a handler in `actions()` wins when both exist.

```typescript
Action.make('pin')
	.label('Pin')
	.action(async ({ records = [], em }) => {
		for (const record of records) record.pinned = true;
		await em!.flush();
		return { message: `${records.length} pinned` };
	});
```

Before 5.0 an inline handler never ran (the action answered `404`); `ActionRegistry`, where
they were kept, is deprecated and not read by the server.

### Redirect Actions

```typescript
static actions(): Record<string, ActionHandler> {
	return {
		/**
		 * Redirect to profile page
		 */
		redirectTest: async () => {
			return {
				redirect: `/page/profile`,
				success: true,
			};
		},
	};
}
```

### Action Handler Parameters

The action handler receives an object (`ActionHandlerData`) with:

- **`records`**: the target records, loaded whole: the selected records (bulk actions), one record (row actions), or none (header actions)
- **`formData`**: the action form's values, validated against the action's form
- **`user`**: the signed-in user running the action
- **`request`**: the framework-neutral request (`request.ip`, headers, the native request at `request.raw`)
- **`em`**: the request's entity manager (undefined without an ORM)

### What the server checks before a handler runs

- The action is one the table offers the user: a row, bulk or header action declared
  in `table()`, still present after the panel's `tableSchemaFilter` (the permissions
  plugin's action permissions). A handler in `actions()` that no table action names
  cannot be run; declare it, for example as a header action.
- The user may read the resource (and edit it, for a `writes()` action), and the panel's
  `actionAccessCheck` hook allows the action.
- Each target record is one the user can open (the resource's find hooks) and may run
  the action on (the panel's `dataFilter` hook with `'action'` and `{ action }`). An id the
  user cannot open is skipped; a record the `dataFilter` refuses refuses the action (403).
- The action's `visible` / `disabled` conditions hold for every target record (403
  otherwise; for a header action, evaluated without a record).
- `formData` passes the action form's validation (required fields, rules, types). Only
  the form's own fields reach the handler, and fields hidden for the submitted values
  are left out.

### Action Handler Return Value

Action handlers return (every field is optional; returning nothing is a success):

```typescript
{
	redirect?: string; // Path where to redirect
	success?: boolean; // false answers 400 with `message`
	message?: string;
	data?: any;
	refreshBadges?: boolean | string[]; // refetch the navigation badges: all, or those of these resources and pages
	download?: { filename: string; contentType?: string; body: Buffer | Uint8Array | string };
}
```

### File downloads

Return `download` to hand the user a file (at most 10 MB; it travels inline, base64 in the
JSON answer):

```typescript
static actions(): Record<string, ActionHandler> {
	return {
		exportKeys: async ({ records = [] }) => ({
			message: 'Key record ready',
			download: {
				filename: `keys-${Date.now()}.csv`,
				contentType: 'text/csv',
				body: records.map(r => `${r.id},${r.fingerprint}`).join('\n'),
			},
		}),
	};
}
```

- The file name is sanitized (last path segment, no control characters, quotes or
  reserved characters, no bidirectional-override or zero-width characters, no leading
  dots, at most 200 characters). It travels in the JSON answer, never in a header.
- `contentType` must be one of `text/csv`, `application/json`, `text/plain`,
  `application/pdf`, `application/zip`, `image/png`; anything else is sent as
  `application/octet-stream`.
- The admin client always saves the file through a Blob typed `application/octet-stream`
  and a temporary `<a download>`; it never opens it (an HTML file cannot run in the admin
  origin). The blob URL is revoked 40 seconds later.
- The handler has already run when a bad download (over 10 MB, wrong shape) is refused.
- A body over 10 MB is a server error (500). For larger files, serve them from your own
  route (`panel.route()`) and return a `redirect` to it; signed one-time download URLs are
  planned for 5.1.

## Complete Example

View, edit, and delete are rendered automatically (see the `canView` / `canEdit` /
`canDelete` flags above), so `.actions()` only lists custom row actions:

```typescript
import {
	TableBuilder,
	BulkAction,
	Action,
	FormBuilder,
	Toggle,
	TextInput,
} from '@maxal_studio/kratosjs';

static table() {
	return TableBuilder.make()
		.columns([...])
		.actions([
			Action.make('verify')
				.label('Verify')
				.icon('BadgeCheck')
				.color('success')
				.form(
					FormBuilder.make().schema([
						Toggle.make('isVerified').label('Is Verified').default(false),
						TextInput.make('verifyReason')
							.label('Verification Reason')
							.required()
							.hidden(context => !context.get('isVerified')),
					]),
				)
				.requiresConfirmation()
				.modalDescription('Are you sure you want to verify this user?'),
		])
		.bulkActions([
			BulkAction.make('delete')
				.label('Delete Selected')
				.icon('Trash2')
				.color('danger')
				.requiresConfirmation(),
			BulkAction.make('export')
				.label('Export')
				.icon('Download')
				.color('success'),
			BulkAction.make('verify')
				.label('Verify Selected')
				.icon('BadgeCheck')
				.color('success')
				.form(
					FormBuilder.make().schema([
						Toggle.make('isVerified').label('Is Verified').default(false),
						TextInput.make('verifyReason')
							.label('Verification Reason')
							.required()
							.hidden(context => !context.get('isVerified')),
					]),
				)
				.requiresConfirmation(),
		]);
}
```
