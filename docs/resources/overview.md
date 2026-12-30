---
title: Overview
---

# Resources Overview

Resources are the core building blocks of KratosJs. They define how your MikroORM entities are exposed in the admin panel, including forms, tables, actions, and permissions.

## What is a Resource?

A resource represents a single entity type in your admin panel. Each resource:

- Maps to a MikroORM entity (via `EntitySchema`)
- Defines form fields for create/edit operations
- Defines table columns for list views
- Handles permissions and access control
- Supports custom actions, widgets, and hooks

## Basic Resource Structure

```typescript
import { BaseResource, FormBuilder, TableBuilder, TextInput, TextColumn } from '@maxal_studio/kratosjs';
import { User } from '../entities/User';

export class UserResource extends BaseResource {
	static slug = 'users';
	static entity = User;
	static label = 'User';
	static pluralLabel = 'Users';
	static icon = 'Users';
	static navigationGroup = 'User Management';
	static navigationSort = 1;

	static form() {
		return FormBuilder.make().schema([
			TextInput.make('name').label('Name').required(),
			TextInput.make('email').label('Email').required(),
		]);
	}

	static table() {
		return TableBuilder.make().columns([
			TextColumn.make('name').label('Name'),
			TextColumn.make('email').label('Email'),
		]);
	}
}
```

## Resource Properties

| Property                       | Type           | Description                                                                    |
| ------------------------------ | -------------- | ------------------------------------------------------------------------------ |
| `slug`                         | `string`       | URL-friendly identifier (e.g., `'users'`)                                      |
| `entity`                       | `EntitySchema` | MikroORM entity schema for this resource                                       |
| `label`                        | `string`       | Singular label (e.g., `'User'`)                                                |
| `pluralLabel`                  | `string`       | Plural label (e.g., `'Users'`)                                                 |
| `icon`                         | `string`       | Lucide icon name (e.g., `'Users'`)                                             |
| `navigationGroup`              | `string`       | Sidebar group name                                                             |
| `navigationSort`               | `number`       | Sort order within the group                                                    |
| `navigationKeywords`           | `string[]`     | More words the search finds the entry by; see [Navigation](./navigation.md)    |
| `globallySearchableAttributes` | `string[]`     | Fields included in global search                                               |
| `recordTitleAttribute`         | `string \| fn` | How a record's title is displayed in edit/view                                 |
| `maskedFields`                 | `object`       | Fields shown as `j••••••@example.com`; see [Masked Fields](./masked-fields.md) |

## Resource Methods

| Method                 | Returns                         | Description                                                                               |
| ---------------------- | ------------------------------- | ----------------------------------------------------------------------------------------- |
| `form()`               | `FormBuilder`                   | Form schema for create/edit                                                               |
| `view()`               | `FormBuilder`                   | Optional: what the [page of a record](./creating-resources.md#the-page-of-a-record) shows |
| `table()`              | `TableBuilder`                  | Table schema for list view                                                                |
| `actions()`            | `Record<string, ActionHandler>` | Handlers for custom row/bulk/header actions                                               |
| `widgets()`            | `Widget[]`                      | Dashboard widgets                                                                         |
| `relations()`          | `RelationConfig[]`              | Related resources shown on detail                                                         |
| `getNavigationBadge()` | `NavigationBadge \| null`       | Optional sidebar badge count                                                              |

## Registering Resources

Register resources with the panel:

```typescript
import { Panel } from '@maxal_studio/kratosjs';
import { MongoDriver } from '@mikro-orm/mongodb';
import { UserResource } from './resources/UserResource';

const panel = Panel.make('admin')
	.orm({ driver: MongoDriver, clientUrl: 'mongodb://localhost:27017', dbName: 'kratosjs' }, { updateSchema: true })
	.resources([UserResource]);

await panel.start(3001);
```

## The Resource API

Each resource gets JSON endpoints under the panel base path (default `/kratosjs/api`). The
admin client uses them, and so can your own clients and tests (all need a signed-in user):

| Endpoint                          | Answer                                                                           |
| --------------------------------- | -------------------------------------------------------------------------------- |
| `POST /:slug/list`                | `{ data: [records], pagination }`                                                |
| `GET /:slug/:id`                  | `{ data: record, metadata }`                                                     |
| `POST /:slug`                     | `201 { data: record, message, metadata }`                                        |
| `POST /:slug/update/:id`          | `{ data: record, message, metadata }`                                            |
| `POST /:slug/bulk-delete`         | `{ deleted, metadata }`                                                          |
| `POST /:slug/:id/relations/:name` | `201 { data: record, message, metadata }`                                        |
| `POST /:slug/reveal`              | `{ value, expiresIn }` for `{ id, field }`: a [masked field](./masked-fields.md) |

`data` is always the record itself (field formatters applied, media resolved to URLs);
`metadata.recordTitle` is the record's title. Errors answer `{ message, ... }` with the
status of the error (`400` validation, `403`, `404`, `409`, … see
[Error Handling](./hooks.md#error-handling)).

### The key of a record

`:id` and the ids you send are the record's stored key. In a list take it from `row.__key ?? row.id`: a row has `__key`
when its `id` is not the key, that is with a formatter on the `id` column, a primary key of another name, or a primary key of several
properties. The key of the last is one text (`red~ann`); send it back as you got it, encoded with `encodeURIComponent()` in an
address.

### The order of a list's answer

Each row goes through these steps, so a formatter never changes which actions a row offers, and a hook always
reads stored values:

1. the resource's `scope` hooks, the table's rules, filters and search choose the rows
2. the resource's `afterList` hooks, the panel's `dataFilter` hook, then the resource's `onRead` hooks
3. `visible` and `disabled` of the actions
4. masks
5. `formatStateUsing` and the other formatters
6. only the columns the user may see, and `extraFields`, are sent (a column taken away by a `tableSchemaFilter` hook is never sent, not even as an extra field)

::: tip Changed in v4
Create and update used to nest the record as `data.data` (`{ data: { data: record, message } }`).
Read `body.data` now.
:::

## Next Steps

- [Creating Resources](./creating-resources.md) - Detailed guide to building resources
- [Database & MikroORM](../database/overview.md) - Entity setup and panel configuration
- [Masked Fields](./masked-fields.md) - Hide personal data, with a logged look at the value
- [Forms](../forms/overview.md) - Form field types and validation
- [Tables](../tables/overview.md) - Table columns and filters
