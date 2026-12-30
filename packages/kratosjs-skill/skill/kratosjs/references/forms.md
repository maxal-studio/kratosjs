# Forms

`form()` returns `FormBuilder.make().schema([ ...fields ])`. Fields are created with `Input.make('fieldName')` and chained.

```ts
import {
	FormBuilder, TextInput, Textarea, SelectInput, Checkbox, Toggle, Radio,
	DateTimePicker, ColorPicker, FileUpload, RichEditor, Repeater, Section,
	Group, TagsInput, Tabs, HiddenInput, type FormContext,
} from '@maxal_studio/kratosjs';

static form() {
	return FormBuilder.make().schema([
		FileUpload.make('image').label('Image').image(),
		TextInput.make('name').label('Name').required().min(2).max(120),
		TextInput.make('price').label('Price').type('number').required().minValue(0),
		SelectInput.make('brand').label('Brand').relationship('brand', 'name', 'brands').searchable(),
		SelectInput.make('status').options({ pending: 'Pending', paid: 'Paid' }).default('pending').required(),
		Textarea.make('description').rows(5),
		Toggle.make('active').default(true),
	]);
}
```

## Input types

| Class               | Notes                                                                                                                                                                                                                                         |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TextInput`         | `.type('number'\|'email'\|'password'\|'tel'\|'url')` or shortcuts `.password()`, `.email()`, `.url()`, `.tel()`, `.numeric()`; numeric range `.minValue(n)` / `.maxValue(n)` / `.step(n)`; `.mask(...)`, `.inputMode(...)`.                   |
| `Textarea`          | `.rows(n)`.                                                                                                                                                                                                                                   |
| `SelectInput`       | `.options({ value: label })` **or** `.relationship(field, titleAttr, resourceSlug)`; `.multiple()`, `.native()`, `.searchable()`, `.creatable()` + `.createOptionForm(FormBuilder)`, `.formatOptionLabelUsing(fn)`.                           |
| `Checkbox`          | Single boolean checkbox.                                                                                                                                                                                                                      |
| `Toggle`            | Boolean switch.                                                                                                                                                                                                                               |
| `Radio`             | `.options({ value: label })`.                                                                                                                                                                                                                 |
| `DateTimePicker`    | `.format('YYYY-MM-DD HH:mm')`, `.minDate/.maxDate`, `.timezone('America/New_York')` (5.6+; default: the user's own). A `Date` property is sent as a moment, a day stays that day.                                                             |
| `ColorPicker`       | Color value.                                                                                                                                                                                                                                  |
| `FileUpload`        | `.image()`, `.multiple()`, `.acceptedFileTypes([...])`, `.maxSize(kilobytes)`, `.directory('x')`, `.disk('local-uploads')`, `.visibility('public')`. Stores media JSON.                                                                       |
| `RichEditor`        | TipTap rich-text HTML.                                                                                                                                                                                                                        |
| `TagsInput`         | Free-form tag list.                                                                                                                                                                                                                           |
| `Repeater`          | Repeatable sub-form: `.schema([...])`. Stores a list of objects (JSON column); rows keep only declared fields. In a row, conditions read the row's fields, then the form's; a locked field keeps its stored row's value (empty in a new row). |
| `Section` / `Group` | Layout wrappers grouping fields: `.schema([...])`.                                                                                                                                                                                            |
| `Tabs`              | Tabbed layout of field groups.                                                                                                                                                                                                                |
| `HiddenInput`       | Non-visible value carried through the form.                                                                                                                                                                                                   |

## Common methods (all inputs)

`.label(text)`, `.required(cond?)`, `.default(value)`, `.hidden(cond?)`, `.disabled(cond?)`, `.readOnly(cond?)`, `.dehydrated(bool = true)`, `.placeholder(text)`, `.helperText(text)`, `.hint(text)`, `.columnSpan(n)` / `.columnSpanFull()`, `.searchable()`, `.afterStateUpdated(fn)`.

## What the server saves (v4)

- `disabled()` / `readOnly()` / `hidden()` fields (also inside a hidden section, group or tab, and fields a plugin hides or locks) are **not saved**; `.dehydrated()` saves one anyway, `.dehydrated(false)` never saves a field, but conditions read it (a switch that only shows other fields). `required()` is skipped for a hidden or unsaved locked field. Values set in `before*` hooks are always saved.
- Types are checked: text-like inputs (`TextInput`, `Textarea`, `RichEditor`, `ColorPicker`, `DateTimePicker`) take strings, except number inputs (`.type('number')` / `.numeric()`), which also take a JSON number (the admin client sends one); a plain `TextInput` given a number is `400`. `HiddenInput` takes plain values only, select/radio values must be one of their fixed options, `Repeater` rows must be objects and keep only declared fields.

## Validation

Chainable rules live on every field: `.required()`, `.min(n)` / `.max(n)` (characters on text, the value on numbers or when the field also has `.numeric()`/`.integer()`, the count on arrays), `.minLength(n)` / `.maxLength(n)`, `.minValue(n)` / `.maxValue(n)` (text inputs), `.email()`, `.url()`, `.numeric()`, `.integer()`, `.alpha()`, `.alphaNum()`, `.alphaDash()`, `.uuid()`, `.regex(/re/i)` (a RegExp keeps `i`/`m`/`s`/`u` flags; a string is the bare source), `.confirmed()`, `.same('otherField')`, and custom `.rule(fn)` / `.rules([...])`. Validation is isomorphic (same engine front and back); failures return HTTP 400.

## Conditional fields (`FormContext`)

`.required()`, `.hidden()`, and `.disabled()` accept a boolean **or** a predicate receiving a `FormContext`. The context exposes the current operation and field values:

```ts
TextInput.make('password')
	.password()
	.required((c: FormContext) => c?.operation === 'create') // only required on create
	.hidden((c: FormContext) => c?.operation === 'view'); // hidden on the view screen

TextInput.make('verifyReason')
	.required()
	.hidden(c => !c.get('isVerified')); // depends on another field's value
```

`c.operation` is `'create' | 'edit' | 'view'`; `c.get('field')` reads a sibling field's current value. `.visible(pred)` / `.enabled(pred)` are the negated forms (fixed in 5.0; before, a predicate there never worked). Predicates are serialized as source and run in the browser and on the server: they cannot use variables from the surrounding code.

**Prefer `when` (5.1)** for `.hidden()`, `.visible()`, `.disabled()` and `.enabled()`: a declarative condition the admin client reads without `new Function`, so it works under a CSP without `'unsafe-eval'` (a predicate there is refused and silently counts as absent), and the server checks it the same way.

```ts
import { when } from '@maxal_studio/kratosjs';

HiddenInput.make('role').hidden(when.operation('view'));
TextInput.make('amount').disabled(when.field('status').eq('approved'));
TextInput.make('reason').visible(when.all(when.field('status').in(['rejected', 'held']), when.recordExists()));
```

`when.field(name)`: `.eq/.ne(v)`, `.in/.notIn([...])`, `.filled()`, `.blank()`, `.gt/.gte/.lt/.lte(v)` (dot paths read nested values); `when.operation('create' | 'edit' | 'view', ...)`, `when.recordExists()` (edit or view), `when.all/any(...)`, `when.not(c)`. Form values only: no user or role (decide per user on the server). Not for `.readOnly()` or table columns.

A select nobody chose in shows `.placeholder(text)` (or "Select...") and sends an empty value, saved as `''` in a text column and as `null` in any other (relation, number, enum); `.required()` refuses it. Before 5.6 a native select without a placeholder showed and sent its first option: always set one there.

Empty number, date and relation inputs are saved as `null` (or the column's default on create), text of digits as a number; what the column can't hold, a value taken in a unique column and a missing related record answer 400 with the field (5.6+). No need to convert in `beforeCreate`/`beforeUpdate`.

Select and radio options may be per request: `.options(async ({ user, em }) => ({ value: label }))` (an `async` function) is resolved on the server in the schema endpoints and before validation; the value must be one of that request's options (none resolved → no value accepted).

## Custom fields

Register a custom React field component on the client and reference it by name — see the custom-fields section of the framework docs and `references/plugins.md` for the client-side registration pattern.
