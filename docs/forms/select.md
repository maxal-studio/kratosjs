---
title: Select
---

# Select

The select field allows you to choose from a list of options.

## Basic Usage

```typescript
import { SelectInput } from '@maxal_studio/kratosjs';

SelectInput.make('role').options({
	admin: 'Admin',
	user: 'User',
	guest: 'Guest',
});
```

## Nothing chosen

A select without a value shows its placeholder, "Select..." unless you set one. It then sends an empty value, saved as
empty text in a text column and as `null` (or the column's default) in any other. `required()` refuses it, so nobody saves a choice they did not make:

```typescript
SelectInput.make('reason')
	.options({ fraud: 'Fraud', duplicate: 'Duplicate' })
	.placeholder('Choose a reason')
	.required();
```

Give a choice that has a usual answer a `default()`.

::: tip Changed in 5.6
Before, a native select without a placeholder showed its first option, and sent it although nobody had chosen it.
:::

## Options per request

Give `options()` an `async` function to compute the options on the server for each request
(the signed-in user and the request's entity manager):

```typescript
SelectInput.make('lookup').options(async ({ user, em }) => {
	const lookups = await em!.find(Lookup, { owner: user?.id, closed: false });
	return Object.fromEntries(lookups.map(l => [String(l.id), l.title]));
});
```

- The options are resolved in the schema endpoints (resource forms, action forms) and
  before a write, an action's form data or a form block's submit is validated: the value
  must be one of the options resolved for that request. When the function returns no
  options, no value is accepted.
- An `async` function is resolved per request and never called when the form is built. A
  plain function that returns a promise, or that throws without the request context (an
  `async` function compiled to ES2016 or older), is resolved per request too, but it is
  called once without arguments when the form is built to find that out: prefer `async`.
  A plain function that returns options is still called once when the form is built.
- The admin asks for the form again each time it is opened, so new options show at once. (Forms
  without such options are kept for the session. Before 5.5 these were too.)

## Multiple Selection

Allow users to select multiple options:

```typescript
SelectInput.make('tags')
	.options({
		frontend: 'Frontend',
		backend: 'Backend',
		design: 'Design',
	})
	.multiple();
```

## Searchable

Make the select searchable:

```typescript
SelectInput.make('country')
	.options({
		us: 'United States',
		uk: 'United Kingdom',
		ca: 'Canada',
	})
	.searchable();
```

## Creatable

Allow users to create new options:

```typescript
SelectInput.make('tags')
	.options({
		javascript: 'JavaScript',
		typescript: 'TypeScript',
	})
	.creatable()
	.multiple();
```

## Placeholder

```typescript
SelectInput.make('role')
	.options({
		admin: 'Admin',
		user: 'User',
	})
	.placeholder('Select a role...');
```

## Default Value

```typescript
SelectInput.make('role')
	.options({
		admin: 'Admin',
		user: 'User',
	})
	.default('user');
```

## Required

```typescript
SelectInput.make('role')
	.options({
		admin: 'Admin',
		user: 'User',
	})
	.required();
```

## Relationships

Load options from a related resource via `POST /:resource/list`. The first argument is the **entity relation property**; the third is the **related resource** (class or slug) whose `static slug` drives the API route:

```typescript
import { UserResource } from '../resources/UserResource';

// Pass the related resource class (recommended)
SelectInput.make('author').label('Author').relationship('author', 'name', UserResource);

// Or pass the slug string directly
SelectInput.make('post').label('Post').relationship('post', 'title', 'posts');
```

| Argument         | Description                                                                             |
| ---------------- | --------------------------------------------------------------------------------------- |
| `name`           | MikroORM relation property on the entity (e.g. `author`, `post`)                        |
| `titleAttribute` | Field shown as the option label (e.g. `name`, `title`)                                  |
| `resource`       | Required. Related `BaseResource` class or slug string (e.g. `UserResource` → `'users'`) |

The relation property name (`author`) and the resource slug (`users`) are often different — always pass the related resource so the select calls the correct list endpoint.

## Complete Example

```typescript
SelectInput.make('role')
	.label('User Role')
	.options({
		admin: 'Administrator',
		user: 'User',
		guest: 'Guest',
	})
	.required()
	.default('user')
	.placeholder('Select a role...')
	.hint('Choose the user role')
	.hintIcon('User');
```
