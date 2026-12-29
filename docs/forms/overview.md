---
title: Overview
---

# Forms

KratosJs forms allow you to easily build dynamic forms in your app. Forms are used within resources, pages, and actions.

## Introduction

Form field classes can be found in the `@maxal_studio/kratosjs` package. They reside within the schema array of components. KratosJs ships with many types of fields, suitable for editing different types of data:

- [Text Input](/forms/text-input)
- [Select](/forms/select)
- [Textarea](/forms/textarea)
- [Checkbox](/forms/checkbox)
- [Toggle](/forms/toggle)
- [Radio](/forms/radio)
- [Date Time Picker](/forms/date-time-picker)
- [Color Picker](/forms/color-picker)
- [File Upload](/forms/file-upload)
- [Rich Editor](/forms/rich-editor)
- [Repeater](/forms/repeater)
- [Tags Input](/forms/tags-input)
- [Section](/forms/section)
- [Group](/forms/group)
- [Tabs](/forms/tabs)
- [Hidden](/forms/hidden)
- [Custom Fields](/forms/custom-fields) - Creating custom form fields

You may also create your own custom fields to edit data however you wish.

## Creating a Form

Fields may be created using the static `make()` method, passing its unique name:

```typescript
import { FormBuilder, TextInput } from '@maxal_studio/kratosjs';

const form = FormBuilder.make().schema([
	TextInput.make('name').label('Name').required(),
	TextInput.make('email').label('Email').email().required(),
]);
```

## Common Field Methods

All fields support common methods:

### Labeling

```typescript
TextInput.make('name').label('Full Name').placeholder('Enter your name').helperText('This will be displayed publicly');
```

### Validation

Validation rules can be declared two equivalent ways. Use the convenience
methods for the common cases:

```typescript
TextInput.make('email').required().email().min(5).max(255);
```

…or pass an array of rules, which is fully type-checked (autocomplete for every
known rule, template-literal hints for parameterized rules like `max:255`):

```typescript
TextInput.make('email').rules(['required', 'email', 'min:5', 'max:255']);
TextInput.make('email').rules('required|email|max:255'); // pipe-delimited string also works
```

Both styles feed the same engine, so they can be mixed freely.

**Rules are enforced on both the client and the server.** A single shared
validation engine runs in the browser (instant inline errors) _and_ in the API
(the source of truth) — so a value that bypasses the UI is still rejected by the
server with a `400` and a `{ field, rule, message }` body.

Built-in rules: `required`, `email`, `url`, `integer`, `numeric`, `alpha`,
`alpha_num`, `alpha_dash`, `uuid`, `json`, `confirmed`, `min:<n>`, `max:<n>`,
`min_value:<n>`, `max_value:<n>`, `regex:<pattern>`, `same:<field>`,
`confirmed:<field>`.

**`min` / `max` measure what the value is:**

| Field                                    | `.min(8)` means           |
| ---------------------------------------- | ------------------------- |
| text (`TextInput`, `Textarea`, password) | at least 8 **characters** |
| text with `.numeric()` or `.integer()`   | a number **at least 8**   |
| number value                             | a number at least 8       |
| array (multi-select, tags, repeater)     | at least 8 **items**      |

So `TextInput.make('password').password().min(12)` is a 12-character minimum, and
`TextInput.make('age').integer().min(18)` is an age of at least 18. `minValue`/`maxValue`
always compare the value; `minLength`/`maxLength` always count characters.

`regex` takes a string (the pattern source) or a `RegExp`, whose flags are kept
(`i`, `m`, `s`, `u`; `g` and `y` are dropped):

```typescript
TextInput.make('code').regex(/^[a-z]{3}-\d{4}$/i); // ABC-1234 and abc-1234 both pass
TextInput.make('sku').regex('^[A-Z0-9-]+$');
```

Rules can be conditional, evaluated against the live form context:

```typescript
// Required only when creating, not when editing
TextInput.make('password').required(context => context.operation === 'create');
```

Custom error messages:

```typescript
TextInput.make('email').email().validationMessages({ email: 'That email looks off.' });
```

> Plugins can register their own rules so they become first-class (and
> autocompleted) in `.rules([...])` — see [Creating Plugins](/plugins/creating-plugins#custom-validation-rules).

### State Management

```typescript
TextInput.make('name')
	.default('John Doe')
	.hidden(context => !context.get('showName'))
	.disabled(context => context.operation === 'view');
```

### Conditions without code (`when`)

A function condition is sent to the browser as source code and compiled there with
`new Function`, which needs `'unsafe-eval'` in the admin's Content-Security-Policy. A `when`
condition is data: the admin client reads it without running code, so it works under a policy
without `'unsafe-eval'`, and the server checks it the same way.

```typescript
import { TextInput, when } from '@maxal_studio/kratosjs';

TextInput.make('slug').hidden(when.operation('view'));
TextInput.make('amount').disabled(when.field('status').eq('approved'));
TextInput.make('reason').visible(when.all(when.field('status').eq('rejected'), when.recordExists()));
TextInput.make('code').enabled(when.not(when.recordExists())); // set on create, locked after
```

| Condition                                                | Holds when                             |
| -------------------------------------------------------- | -------------------------------------- |
| `when.field(name).eq(v)` / `.ne(v)`                      | the field's value is (not) `v`         |
| `when.field(name).in([...])` / `.notIn([...])`           | the value is (not) one of these        |
| `when.field(name).filled()` / `.blank()`                 | the value is truthy / falsy            |
| `when.field(name).gt(v)`, `.gte(v)`, `.lt(v)`, `.lte(v)` | the value compares so with `v`         |
| `when.operation('create' \| 'edit' \| 'view', ...)`      | the form is in one of these operations |
| `when.recordExists()`                                    | the form shows a stored record         |
| `when.all(...)`, `when.any(...)`, `when.not(c)`          | all, any, or not                       |

A field name may be a dot path (`meta.kind`). Conditions read the form's values, not the
signed-in user: hide a field per user on the server (the permissions plugin's field
permissions, or a form that differs per request).

### What the server saves

The server saves only the fields the form lets the user edit. A field that is
`disabled()`, `readOnly()` or `hidden()` for the operation is not saved, also when a
client sends a value for it, and so is a field inside a hidden or disabled section,
group or tab. Conditions are evaluated on the server the way the admin client
evaluates them: against the submitted values over the stored record, with
`context.operation` set to `create` or `edit`. A submitted value counts only for a field
the user may set. For any other field the stored value decides, and on create the field counts as empty. A record
that its own field locks (`status` is approved) can't be opened by sending another status, but the
user can set the status that locks it.

```typescript
TextInput.make('code').disabled(context => context.operation === 'edit'); // set on create, locked after
TextInput.make('status').disabled(); // never saved from the form
TextInput.make('tenant').hidden().default('main').dehydrated(); // hidden, but its value is saved
TextInput.make('preview').dehydrated(false); // shown, never saved
```

`dehydrated(true)` saves a locked field's value anyway; `dehydrated(false)` never
saves a field, but conditions read it: a switch that only shows other fields can be one. `required()`
does not apply to a field that is hidden, or locked and not saved: nobody can fill it in. Fields a plugin hides or makes read-only for a user (the permissions
plugin's field permissions) are not saved either, and fields it hides are left out of
the answer. Values your hooks set (`beforeCreate`, `beforeUpdate`) are always saved.
A [Repeater](/forms/repeater#storage) saves a list of objects, each row keeping only the
fields its schema declares, and [locked fields in it](/forms/repeater#conditions-and-locked-fields)
keep their stored value.

The server also checks value types (a text field takes a string, a hidden input a
plain value, never an object) and, for a select or radio with fixed options, that the
value is one of them.

### Hints

```typescript
TextInput.make('password').hint('Must be at least 8 characters').hintIcon('Lock').hintColor('warning');
```

## Form Context

Fields can access form context to make dynamic decisions:

```typescript
TextInput.make('confirmPassword')
	.hidden(context => !context.get('password'))
	.required(context => !!context.get('password'));
```

The context provides:

- **`operation`**: Current operation ('create', 'edit', 'view')
- **`get(field)`**: Get value of another field
- **`record`**: Current record (in edit/view operations)

## Layout & Nesting

`Section`, `Group`, `Tabs`, and `Repeater` are **container** components that nest other fields. They all expose their children through one declarative contract, so the framework discovers nested fields generically — default values, validation, permission filtering, and the form renderer all "just work" no matter how deeply fields are nested:

- nested components are serialized under a `schema` key,
- `isLayout` marks pure layout containers (Section/Group/Tabs/Tab) that hold no value of their own,
- `childScope: 'array'` marks containers whose children are an item template stored under the container's own name (`Repeater`).

Because this is a contract rather than hardcoded handling, plugins can ship their own container components and the core understands them automatically — see [Custom Container Components](/plugins/custom-components#creating-custom-container-components).

## Next Steps

Explore individual field types:

- [Text Input](/forms/text-input)
- [Select](/forms/select)
- [Textarea](/forms/textarea)
- [Checkbox](/forms/checkbox)
- [Toggle](/forms/toggle)
- [Radio](/forms/radio)
- [Date Time Picker](/forms/date-time-picker)
- [Color Picker](/forms/color-picker)
- [File Upload](/forms/file-upload)
- [Rich Editor](/forms/rich-editor)
- [Repeater](/forms/repeater)
- [Tags Input](/forms/tags-input)
- [Section](/forms/section)
- [Group](/forms/group)
- [Tabs](/forms/tabs)
- [Hidden](/forms/hidden)
- [Custom Fields](/forms/custom-fields) - Creating custom form fields
