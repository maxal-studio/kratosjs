---
title: Creating Resources
---

# Creating Resources

This guide walks through creating a complete resource from entity to admin panel.

## 1. Define the Entity

Create a MikroORM entity with `EntitySchema`:

```typescript
// src/entities/User.ts
import { EntitySchema } from '@mikro-orm/core';

export interface IUser {
	_id: any; // MongoDB ObjectId
	id: string;
	name: string;
	email: string;
	active: boolean;
	createdAt: Date;
}

export const User = new EntitySchema<IUser>({
	name: 'User',
	properties: {
		_id: { type: 'ObjectId', primary: true },
		id: { type: 'string', serializedPrimaryKey: true },
		name: { type: 'string' },
		email: { type: 'string' },
		active: { type: 'boolean', default: true },
		createdAt: { type: 'Date', onCreate: () => new Date() },
	},
});
```

> The primary-key shape above is for MongoDB. For SQL drivers (mysql, postgresql, mariadb, sqlite) use an auto-increment id instead:
>
> ```typescript
> id: { type: 'number', primary: true, autoincrement: true },
> ```

## 2. Create the Resource Class

```typescript
// src/resources/UserResource.ts
import { BaseResource, FormBuilder, TableBuilder, TextInput, TextColumn, ToggleColumn } from '@maxal_studio/kratosjs';
import { User } from '../entities/User';

export class UserResource extends BaseResource {
	static slug = 'users';
	static entity = User;
	static label = 'User';
	static pluralLabel = 'Users';
	static icon = 'Users';
	static navigationGroup = 'User Management';
	static navigationSort = 1;
	static globallySearchableAttributes = ['name', 'email'];

	static form() {
		return FormBuilder.make().schema([
			TextInput.make('name').label('Name').required(),
			TextInput.make('email').label('Email').required(),
		]);
	}

	static table() {
		return TableBuilder.make().columns([
			TextColumn.make('name').label('Name').searchable(),
			TextColumn.make('email').label('Email').searchable(),
			ToggleColumn.make('active').label('Active'),
		]);
	}
}
```

> Use `globallySearchableAttributes` to include fields in the global search. Global search (queries of 2 characters or more) skips resources the user may not view, searches each resource through its own list (your `beforeList`/`afterList` hooks run, so an app's row scoping applies), runs your `dataFilter` hook on the results, and answers only the table's columns (the title and featured image are computed from the full row). Enable per-column search with `.searchable()` on the column. (There is no `searchableColumns` member and no `BooleanColumn` — use `ToggleColumn` or `CheckboxColumn` for booleans.)

## 3. Configure the Panel

```typescript
// src/panel.ts in a CLI-made app (createPanel()), or your server entry
import { Panel } from '@maxal_studio/kratosjs';
import { MongoDriver } from '@mikro-orm/mongodb';
import { UserResource } from './resources/UserResource';

const panel = Panel.make('admin')
	.orm({ driver: MongoDriver, clientUrl: 'mongodb://localhost:27017', dbName: 'kratosjs' }, { updateSchema: true })
	.resources([UserResource]);

await panel.start(3001);
```

## Adding Widgets

Widgets display aggregated data on dashboards:

```typescript
import { StatsWidget } from '@maxal_studio/kratosjs';

static widgets() {
	return [
		StatsWidget.make('totalUsers')
			.label('Total Users')
			.render(async (em, entity) => em.count(entity, {})),
		StatsWidget.make('activeUsers')
			.label('Active Users')
			.render(async (em, entity) => em.count(entity, { active: true })),
	];
}
```

The render function receives `(em, entity)` where `em` is the MikroORM `EntityManager` and `entity` is the resource's entity schema.

## Adding Actions

Custom actions have two halves that link by name: **builders** placed in `table().actions()` / `.bulkActions()` / `.headerActions()`, and **handlers** returned from `static actions(): Record<string, ActionHandler>`.

```typescript
import { TableBuilder, Action, type ActionHandler } from '@maxal_studio/kratosjs';

static table() {
	return TableBuilder.make()
		.columns([...])
		.actions([Action.make('activate').label('Activate').icon('Check')]);
}

static actions(): Record<string, ActionHandler> {
	return {
		activate: async ({ records = [] }) => {
			const em = this.getPanel().getEm().fork();
			await em.nativeUpdate(this.entity, { id: { $in: records.map(r => r.id) } }, { active: true });
			return { success: true, message: `${records.length} user(s) activated` };
		},
	};
}
```

Handlers receive `{ records, formData }` and return `{ success, message?, data?, redirect?, refreshBadges? }`. View / edit / delete are built in — don't add them here. See [Actions](./actions.md) for forms, confirmation dialogs, and bulk/header actions.

## Adding Relations

Show related records on the detail view. Relations are plain `RelationConfig` objects:

```typescript
import { CommentResource } from './CommentResource';
import type { RelationConfig } from '@maxal_studio/kratosjs';

static relations(): RelationConfig[] {
	return [
		{
			name: 'comments',
			resource: CommentResource,
			label: 'Comment',
			pluralLabel: 'Comments',
			icon: 'MessageSquare',
			localKey: 'id',        // field on this resource ('_id' for MongoDB)
			foreignKey: 'postId',  // field on CommentResource referencing this record
		},
	];
}
```

See [Relations](./relations.md) for one-to-many, many-to-many (via a join resource), and self-referencing relations.

## Adding Hooks

See [Hooks](./hooks.md) for lifecycle hooks like `beforeCreate`, `afterUpdate`, etc.

## The Page of a Record

"View" opens a page with the record's values. What it shows depends on the resource:

| The resource has            | Its record page shows                                                          |
| --------------------------- | ------------------------------------------------------------------------------ |
| `static view()`             | those fields                                                                   |
| a `form()` with fields      | the fields of the form                                                         |
| neither (an empty `form()`) | the columns of `table()`, with their formatters, links and masks, in full text |

`view()` returns a form that is only ever shown, never sent, so the page can have more on it than people may edit:

```typescript
export class SignInResource extends BaseResource {
	static slug = 'sign-ins';
	static entity = SignIn;
	static readOnly = true;

	static form() {
		return FormBuilder.make().schema([]);
	}

	static view() {
		return FormBuilder.make().schema([
			TextInput.make('user').label('User'),
			TextInput.make('ip').label('Address'),
			Textarea.make('userAgent').label('Browser'),
		]);
	}
}
```

What a user may not see in the form or the table is not on the page, and not in the answer it comes from: fields and columns
taken away by a `formSchemaFilter`, `tableSchemaFilter` or `dataFilter` hook (the permissions plugin uses these), and the
stored text of [masked fields](./masked-fields.md).

## Read-Only Resources

A resource whose records are written elsewhere (an audit log, an append-only ledger) can be
read-only: list, view, export and actions work, create, edit and delete (bulk delete and
relation creates too) answer 403 `read_only` and the admin hides their buttons, whatever a
permissions plugin grants:

```typescript
export class AuditLogResource extends BaseResource {
	static slug = 'audit-log';
	static entity = AuditLog;
	static readOnly = true;
}
```

The form of a read-only resource is never saved. It may still have one, or a [`view()`](#the-page-of-a-record), to say what
the page of a record shows; without either the page shows the columns of the table.

If the database itself refuses a write (PostgreSQL `42501`, MySQL `1142`, for example a
trigger that guards an append-only table), any resource answers 403 `read_only` instead of
a server error.

## Custom Write Handlers

`static handlers` replaces the panel's own save with your function for `create`, `update`
or `delete`. It runs inside a database transaction (`em.transactional`): everything it
writes commits together when it returns and rolls back when it throws. Validation and the
hooks still run around it, and the panel reads the stored record again afterwards for the
after-hooks and the answer.

```typescript
import { BaseResource, type ResourceHandlers } from '@maxal_studio/kratosjs';

export class SaveResource extends BaseResource {
	static slug = 'saves';
	static entity = Save;

	static handlers: ResourceHandlers = {
		// Return the created record (or an object with its primary key)
		create: async ({ data, em, user }) => {
			const save = em.create(Save, { ...data, ownerId: user.id, revision: 1 });
			em.create(Ledger, { entry: `create ${data.slot}` });
			await em.flush();
			return save;
		},
		update: async ({ id, data, previous, em }) => {
			// PostgreSQL: serialise writers of one save with an advisory lock held until commit
			await em.execute('select pg_advisory_xact_lock(?)', [Number(id)]);
			const save = await em.findOneOrFail(Save, { id: Number(id) });
			em.assign(save, { ...data, revision: save.revision + 1 });
			em.create(Ledger, { entry: `update ${id} from revision ${previous?.revision}` });
		},
		delete: async ({ ids, em }) => {
			await em.nativeDelete(Save, { id: { $in: ids.map(Number) } });
		},
	};
}
```

On MongoDB, transactions need a replica set.

## Next Steps

- [Forms](../forms/overview.md) - All available form field types
- [Tables](../tables/overview.md) - Columns, filters, and sorting
- [Widgets](./widgets.md) - Stats and chart widgets
- [Database & MikroORM](../database/overview.md) - SQL vs MongoDB setup
