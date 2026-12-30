# Module: formbuilder (`src/formbuilder/`)

## Purpose

Fluent, chainable builders that describe a resource's create/edit/view form and serialize it to a
JSON tree (`SerializedForm`) the React admin renders. The backend also re-reads that JSON to
validate and filter writes (`SchemaValidator`, see `validation.md`). Nothing here talks to HTTP or
the database; builders are plain objects whose only output is `toJSON()`.

## Files

- `src/formbuilder/index.ts` — barrel (re-exported from `src/index.ts`).
- `src/formbuilder/types.ts` — `FormContext`, `Resolvable<T>`, validation-rule authoring types (`KratosValidationRules`, `ParameterizedRule`, `ValidationRuleInput`), `SerializedComponent`, `SerializedForm`.
- `src/formbuilder/Component.ts` — base `Component` (name/label/state/hidden/disabled/extraAttributes mixins) + the children contract (`getChildComponents`, `isLayoutComponent`, `getChildScope`) and base `toJSON()`.
- `src/formbuilder/form/Field.ts` — `Field extends Component`: validation, helperText, hint, autofocus, columnSpan, afterStateUpdated; `formatStateUsing`; `Field.configureUsing`.
- `src/formbuilder/form/FormBuilder.ts` — `FormBuilder` container (`schema`, `columns`, `toJSON`, `configureUsing`).
- `src/formbuilder/Serializer.ts` — thin static helpers around `toJSON()` / `JSON.stringify`.
- `src/formbuilder/concerns/*.ts` — mixins (`HasName`, `HasLabel`, `HasState`, `CanBeHidden`, `CanBeDisabled`, `CanBeReadOnly`, `CanBeValidated`, `CanBeLengthConstrained`, `HasOptions`, `HasPlaceholder`, `CanBeSearchable`, `CanBeAutofocused`, `CanRenderHtml`, `CanSpanColumns`, `HasAfterStateUpdated`, `HasDescription`, `HasHelperText`, `HasHint`, `HasExtraAttributes`).
- `src/formbuilder/form/components/*.ts` — concrete components (below).
- Related, outside the folder: `src/utils/formSchemaTraversal.ts` (walkers over the _serialized_ tree), `src/panel/applyGlobalConfiguration.ts` (applies `configureUsing` callbacks), `src/utils/dataFormatters.ts:58` (runs `formatStateUsing` on read), `src/panel/enrichFormSchema.ts` (fills missing `relationship.resource` slugs).

### Components (serialized `type` in brackets)

| Class                 | type                        | Notes                                                                                                                                                                                                                      |
| --------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ----- |
| `TextInput`           | `text-input` (+`inputType`) | `email()/numeric()/url()` set input type AND add the rule; `password/tel/type`, `minValue/maxValue` (add `min_value:`/`max_value:` rules), `step`, `mask`, `inputMode`, length, readOnly, renderHtml. `TextInput.ts:21-62` |
| `Textarea`            | `textarea`                  | rows/cols/autosize + placeholder/length/readOnly/renderHtml                                                                                                                                                                |
| `SelectInput`         | `select`                    | `options`, `multiple`, `native`, `creatable`, `searchable`, `disableOption(s)`, `relationship(name, titleAttr, ResourceClass                                                                                               | slug)`(throws on anything else,`SelectInput.ts:75-89`), `createOptionForm`, `formatOptionLabelUsing` (stringified) |
| `Radio`               | `radio`                     | `options`, `inline`, `boolean(trueLabel='Yes', falseLabel='No')`                                                                                                                                                           |
| `Checkbox` / `Toggle` | `checkbox` / `toggle`       | `inline`; Toggle on/off icon+color. `Checkbox.boolean()` is a no-op (`Checkbox.ts:16-19`)                                                                                                                                  |
| `DateTimePicker`      | `date-time-picker`          | format, displayFormat, timezone (IANA name; default the user's), native, min/maxDate (Date → ISO), firstDayOfWeek; the panel adds `instant` for a `Date` property (sent as a moment)                                       |
| `ColorPicker`         | `color-picker`              | `format('hex'                                                                                                                                                                                                              | 'rgb'                                                                                                              | ...)` |
| `TagsInput`           | `tags-input`                | separator (`,`), suggestions, min/maxItems, addable/deletable/reorderable, showInPopup                                                                                                                                     |
| `FileUpload`          | `fileUpload`                | acceptedFileTypes, `image()`, min/maxSize (KB), multiple, maxFiles, `disk()`/`storage()` → serialized `bucket` (`FileUpload.ts:141-144`), directory, visibility                                                            |
| `RichEditor`          | `richEditor`                | toolbarButtons, extensions, fileAttachments, embeds, htmlSource                                                                                                                                                            |
| `HiddenInput`         | `hidden`                    |                                                                                                                                                                                                                            |
| `Repeater`            | `repeater`                  | Field with `childScope: 'array'`; item `schema`, default/min/maxItems, addable/deletable/reorderable, itemLabel, collapsible                                                                                               |
| `Section`             | `section`                   | layout; `make(heading?)`; heading, icon, description, collapsible/collapsed, compact, aside, columns, columnSpan                                                                                                           |
| `Group`               | `group`                     | layout; `make(fields[]                                                                                                                                                                                                     | name)`; columns, columnSpan, description                                                                           |
| `Tabs` / `Tab`        | `tabs` / `tab`              | layout; `Tabs.tabs([{label, icon?, schema}])` is turned into `Tab` children on every `getChildComponents()` call (`Tabs.ts:59-67`)                                                                                         |

## Public API (from `src/index.ts`)

`FormBuilder, Field, Component, Serializer, TextInput, SelectInput, Textarea, Toggle, Section, Checkbox, Radio, DateTimePicker, ColorPicker, FileUpload, Repeater, TagsInput, RichEditor, Group, Tabs, Tab, HiddenInput`;
traversal helpers `traverseFormComponents, traverseComponent, getChildComponents, collectFieldNames, isValueComponent, isArrayScope` (`src/utils/formSchemaTraversal.ts`);
types `FormContext, SerializedComponent, SerializedForm, ValidationRule, ValidationRules, KratosValidationRules, ValidationRuleName, ParameterizedRule, ValidationRuleInput`.

Key signatures:

- `X.make(name)` → `new this(name)` + `configure()` (`Component.ts:165-169`); constructor sets `name` and `statePath` to the same string.
- `Resolvable<T> = T | (() => T) | ((ctx: FormContext) => T)` with `FormContext = { get(field), operation?: 'create'|'edit'|'view' }` (`types.ts:10-19`).
- `.dehydrated(bool=true)` (`Component.ts:22`): `true` = save even when locked, `false` = never save.
- `Field.formatStateUsing((value, record) => any|Promise)` — applied server-side when a record is read (`dataFormatters.ts:58-90`).
- Validation: `required/email/url/numeric/integer/alpha/alphaDash/alphaNum/uuid/json/confirmed(cond?)`, `min/max(n|fn, cond?)`, `regex(str|RegExp|fn)`, `same(field)`, `rule(r, cond?)`, `rules([...] | 'a|b')`, `validationMessages`, `validationAttribute` (`CanBeValidated.ts`). Rule _behaviour_ lives in `src/validation/rules.ts`; `types.ts:53-81` only gives autocomplete.

## Serialization: static vs per-request

- `Resource.form()` is a static method returning a fresh `FormBuilder`. The panel calls it **once per request** (cached in a `WeakMap` keyed by the request context) and applies global configuration: `Panel.resourceForm()` `src/Panel.ts:2530-2537`; per-request cache `Panel.ts:2553-2568`. Outside a request it rebuilds on every call. Covered by `test/perfResourceBuilds.test.ts`.
- `toJSON()` evaluates every `Resolvable` **on the server at serialization time, synchronously, with no arguments** (`Component.ts:31-33`, each mixin's `evaluate`). So `options(() => ...)`, `label(() => t(...))`, `placeholder(fn)` etc. are per-request values computed once; they never see form state. Exception (Gamnoid #43): an `async` function given to `options()` is **not** evaluated at serialization; a plain function is evaluated once with no arguments and becomes per-request when it returns a promise, or when it throws and declares a parameter (`fn.length > 0`: an async function transpiled to a plain one destructuring `{ user, em }`); the select/radio serializes `asyncOptions: true` (no `options`) and the server resolves it per request with `{ user, em }` (`src/formbuilder/perRequestOptions.ts` `resolveFormOptions`, matched by field name): in the form and table schema endpoints, in `applyUserFormSchema` (create/update/findById/relation create), before an action's `formData` and a FormBlock submit are validated. `SchemaValidator.checkStaticOptions` fails closed for `asyncOptions` fields: no resolved options → any non-empty value is invalid.
- Exceptions — these keep the _function source_ (`fn.toString()`) and run **in the browser** (and, for locking, again on the server via `new Function`, `src/validation/conditions.ts:27-45`): `hidden(fn)` → `hiddenFn`, `disabled(fn)` → `disabledFn` (`Component.ts:104-121`), rule conditions → `validation.rules[].condition` (`Field.ts:31-57`), `afterStateUpdated` → `afterStateUpdatedFn` (`Field.ts:99-102`), `formatOptionLabelUsing` → `optionLabelFormatter` (`SelectInput.ts:188-190`). Closures, imports and outer variables are lost.
- Function-valued _rules_ (e.g. `min(() => n)`) are called at serialization (`Field.ts:36`).
- Relationship selects serialize only `{name, titleAttribute, resource}`; option records are fetched by the client. `SchemaController.handleFormSchema` (`src/panel/controllers/SchemaController.ts:47-53`) then runs `formSchemaFilter` and `enrichFormSchemaRelationships`.

## Extension points & hooks

- `FormBuilder.configureUsing(cb)` / `Field.configureUsing(cb)` — process-global callback lists (`src/utils/configurable.ts:18-33`), applied by `applyFormConfiguration` (`src/panel/applyGlobalConfiguration.ts:22-25`) each time `Panel.resourceForm()` builds a form: form first, then every node of the tree recursively (`walkFormComponents`, `:51-56`).
- Custom component: subclass `Field` (value) or `Component` (layout); override `toJSON()` (call `super`), and for containers `getChildComponents()`, `isLayoutComponent()`, `getChildScope()` — the backend traversal (`formSchemaTraversal.ts`) and `SchemaValidator.dropLockedFields` then understand it with no special-casing (`Component.ts:44-72`, `test/formContract.test.ts`).
- Panel hooks consuming the serialized form: `formSchemaFilter` (`src/panel/PanelHooks.ts:119`), used by `SchemaController` and `src/panel/recordAccess.ts:19`.

## Config / defaults (all set in field initializers)

FormBuilder `columns = 1` (not emitted when 1, `FormBuilder.ts:62-65`). Section `collapsible=false`, `collapsed=true` (`Section.ts:14-15`). Repeater addable/deletable/reorderable `true`, `defaultItems=0`. TagsInput separator `','`. RichEditor default toolbar `RichEditor.ts:12-39`, extensions `:44`. Toggleable/hidden/disabled default `false`. `Radio.boolean()` labels `'Yes'/'No'` (untranslated).

## Gotchas

1. **`when` conditions (5.1, Gamnoid E0)** (`src/formbuilder/conditions.ts`, exported from the barrel): `when.field(name).eq/ne/in/notIn/filled/blank/gt/gte/lt/lte`, `when.operation(...)`, `when.recordExists()`, `when.all/any/not` build a `ConditionAst` (`{ op, field, value }`, `{ all }`, `{ any }`, `{ not }`). `hidden`/`visible`/`disabled`/`enabled` take one; `visible`/`enabled` wrap it in `{ not }`. `Component.toJSON()` writes it as `hiddenWhen`/`disabledWhen` (no `hiddenFn`), which the admin client already interprets with `evaluateConditionAst` (kratosjs-react `runtime/conditions.ts`, no `new Function`), so it works without `'unsafe-eval'`. The server's `evaluateFieldState` evaluates the same tree with core's `evaluateConditionAst` (keep the two interpreters in step; unknown operator → false) and `SchemaValidator.dropLockedFields` reads `hiddenWhen ?? hiddenFn ?? hidden`. `isHidden()`/`isDisabled()` answer false for a tree, as for a function. No user/role condition: the form values only. Not for `readOnly()` or table columns (their own concerns). Test: `test/whenConditions.test.ts`.
1. **`visible(fn)` / `enabled(fn)`** negate through `negateCondition` (`src/formbuilder/negateCondition.ts`): the stored function negates in-process and its `toString()` is the self-contained `(...args) => !((<source>)(...args))`, so the client and the server recompile it (fixed in 5.0; before, the serialized closure referenced a free `condition` and always evaluated `false`). Like every serialized predicate it cannot use outer variables. Tests: `test/builderConditionFixes.test.ts`, react `runtime/negatedConditions.test.ts`.
1. **Function `Resolvable`s on layout components evaluate to `false`.** `Component`'s mixin chain is `HasExtraAttributes(CanBeDisabled(CanBeHidden(...)))` (`Component.ts:153`); the outermost `evaluate` is `CanBeDisabled`'s, which returns `false` for any function (`CanBeDisabled.ts:36-44`). `Section/Group/Tabs/Tab` extend `Component` directly, so `Section.make().heading(() => 'H')` serializes no heading and `label: false`; `Tabs.tabs([{ label: () => t('x') }])` gives `label: false`. Pass strings (call `t()` eagerly — the form is built per request anyway). `Field` subclasses are fine (their outer `evaluate` calls the function).
1. **`readOnly(fn)` is evaluated with no context at serialization** (`TextInput.ts:138`, `Textarea`), never shipped as a function. `readOnly(ctx => ctx.operation === 'edit')` throws a TypeError inside `toJSON()` (500 on the schema route); `ctx?.operation` silently yields `false`. `SchemaValidator.dropLockedFields` reads a `readOnlyFn` key (`src/validators/SchemaValidator.ts:99`) that nothing emits.
1. `TextInput.email/numeric/url/password/tel(cond)` evaluate `cond` immediately at build time (`TextInput.ts:21-62`), unlike `CanBeValidated.email(cond)` which keeps the condition.
1. `Section` emits `collapsed: true` by default even when not collapsible (`Section.ts:15`, `:138-141`).
1. `Field.configureUsing(cb)` is applied to **every** node, including layout components (`applyGlobalConfiguration.ts:53` casts `component as Field`): a callback calling `field.required()` will throw on a `Section`. Guard with `instanceof Field`. Callbacks are process-global and never cleared by `Panel`; two panels in one process share them.
1. Forms outside a resource (`Action.form(builder)`, `FormBlock.make(form)`) are configured by `configureFormOnce` and serialized when they are sent (5.6), so `Field.configureUsing` reaches them.
1. `Repeater` with `formatStateUsing` is skipped: array-scope containers only recurse (`dataFormatters.ts:64-73`).
1. `getValidationRules()`, `isHidden()`, `isDisabled()`, `isReadOnly()` getters are not used by the framework (serialization reads the private `_fields`); `getValidationRules()` would call condition functions with no args.
1. Non-`hidden`/`disabled` component flags that are function-valued (`multiple`, `native`, `collapsible`) are resolved once per request with no context — there is no per-form-state version.

## Tests

- `test/formContract.test.ts` — children contract, Tabs→Tab, Repeater scope, traversal.
- `test/builderMixinChaining.test.ts`, `test/builderMixinTypes.test.ts` — mixin chaining/types.
- `test/numericTextInput.test.ts`, `test/fileUploadBucket.test.ts`, `test/formSchemaRelationships.test.ts`.
- `test/schemaValidatorContainers.test.ts`, `test/schemaValidatorRules.test.ts`, `test/schemaValidatorSelect.test.ts`, `test/writeAuthorization.test.ts` (locked/dehydrated fields) — the server reading of the serialized form.
- `test/perfResourceBuilds.test.ts` — once-per-request build, request locale.

Run one: `npx vitest run test/formContract.test.ts`.
