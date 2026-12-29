# Module: validation (`src/validation/`, `src/validators/`)

## Purpose

One isomorphic rule engine (`ValidationEngine`) that both the backend `SchemaValidator`
and the React `useValidation` hook call with the same Laravel-style rule strings
(`'required'`, `'min:5'`, `'regex:...'`), so server and client agree on verdicts. The
backend validators also enforce types, drop locked fields and whitelist fields against a
serialized form/table schema.

## Files

- `src/validation/ValidationEngine.ts` → process-wide singleton `ValidationEngine` (`:112`): `register`, `registerMany`, `get`, `has`, `parseRule`, `validateValue`.
- `src/validation/rules.ts` → `builtInRules` (`:75`), `kindOf` (`:19`), `isEmpty` (`:46`); checklist for adding rules at `:52-74`.
- `src/validation/messages.ts` → `defaultValidationMessages` English catalog + `formatValidationMessage(key, params)` (`:55`).
- `src/validation/conditions.ts` → `resolveValidationCondition` (`:52`) and `evaluateFieldState` (`:81`), compiling serialized predicate strings with `new Function`.
- `src/validation/regex.ts` → `serializeRegexPattern` / `parseRegexParam` (`/src/flags` encoding, keeps only `imsu`).
- `src/validation/types.ts` → `ValueKind`, `RuleContext`, `RuleDefinition`, `RuleViolation`, `ValidateValueOptions`.
- `src/validators/SchemaValidator.ts` → form-schema validation for create/update.
- `src/validators/TableValidator.ts` → table-column whitelisting + inline-edit checks.
- Callers: `src/Resource.ts:201,216,253-257,271,278,315,355,407,467`; `src/panel/controllers/CrudController.ts:459,483` (list rows), `:713` (action forms → `validateCreate`).
- Client: `packages/kratosjs-react/src/hooks/useValidation.ts`; plugin rules registered at `packages/kratosjs-react/src/app.tsx:161-163`.

## Public API (from `src/index.ts`)

- `SchemaValidator` (static): `validateCreate(schema, data)` (`SchemaValidator.ts:42`), `validateUpdate(schema, data, existing?)` (`:61`), `dropLockedFields(schema, data, op, existing?)` (`:85`), `filterFields(schema, data, includedFields?)` (`:128`), `validateTypes(schema, data)` (`:183`), `validateRules(schema, data, {enforceRequired, operation})` (`:337`).
- `TableValidator` (static): `filterColumns(schema, records)` (`TableValidator.ts:13`), `validateEditableColumns(schema, data)` (`:44`), `getEditableColumns(schema)` (`:69`), `validateColumnValues(schema, data)` (`:78`).
- `ValidationEngine`, `builtInRules`, `kindOf`, `isEmpty`, `resolveValidationCondition`; types `ValueKind, RuleContext, RuleDefinition, RuleViolation, ValidateValueOptions, ConditionContext, ValidationEngineImpl` (`src/index.ts:178-189`).
- `ValidationError` (`src/resource/types.ts:43`): `new ValidationError(message, field?, rule?)` or `new ValidationError({ message, field, rule, messageKey, params })`. Mapped to HTTP 400 `code: 'validation_failed'` with `field, rule, messageKey, params` (`src/http/errorFormat.ts:72-86`, body `:112`).
- `panel.registerValidationRule(name, Omit<RuleDefinition,'name'>)` (`src/Panel.ts:1538`) → `ValidationEngine.register`.

## Extension points & hooks

- **Custom rules**: `RuleDefinition` = `{ name, validate(ctx) => true | false | string, appliesTo?, runOnEmpty?, messageKey?, params? }` (`types.ts:33-62`). Register on the server with `panel.registerValidationRule`, on the client via a plugin manifest `rules: Record<string, RuleDefinition>` (`packages/kratosjs-react/src/plugin.ts:51`). Same name overrides a built-in (`ValidationEngine.ts:21`).
- **Message resolution order** per violation (`ValidationEngine.ts:80-96`): per-field override `opts.messages[rule]` (from `.validationMessages()`, serialized under `validation.messages`) → string returned by `validate` → `messageKey` (default `validation.<name>`) + `params` (default `{ label: label ?? field, param }`) rendered via `formatValidationMessage`.
- **Conditions**: a rule may be serialized as `{ rule, condition }`; condition `true/undefined` → apply, `false` → skip, string → predicate run against `{ operation, get(field) }` (`conditions.ts:52-72`).
- Resource hooks `beforeValidate` / `afterValidate` wrap the validator calls (`src/Resource.ts:249-260`).

## Built-in rules (`rules.ts:75-207`)

`required` (runOnEmpty), `email`_, `url`_, `integer`, `numeric`, `alpha`_, `alpha_num`_, `alpha_dash`_, `uuid`_, `min`, `max`, `min_value`, `max_value`, `regex`, `same`, `confirmed`, `json`_ (_ = `appliesTo: ['string']`).

- `min`/`max` are kind-aware: number → value, array → count, string → length; a numeric string is compared by value only when the field also has `numeric` or `integer` (`rules.ts:29-43`). Message key `validation.min.number` vs `validation.min.string`.
- `confirmed` without param compares to `<field>_confirmation` in `allValues` (`rules.ts:191`).

## SchemaValidator flow

`validateCreate`: copy → `dropLockedFields(…, 'create')` → `validateTypes` (normalizes select values in place) → `validateRules({enforceRequired: true, operation: 'create'})` → `filterFields`.
`validateUpdate`: same with `'edit'`, `existing` record merged under data for conditions; `required` applies only to fields present in the payload (5.0, Gamnoid #40), a field left out is not required.

- `dropLockedFields` (`:85-123`): drops a submitted field when it (or an ancestor container) is `hidden`/`disabled`/`readOnly` (bool or serialized `hiddenFn/disabledFn/readOnlyFn`) or `dehydrated(false)`; `dehydrated(true)` keeps it. Iterates to a fixed point so a dropped value can't unlock another field. Conditions see `takenValues()` over the stored record: a submitted value for a field outside the form, or the rest of a related record, decides nothing (5.5). With a stored record it first accepts only what the record leaves open, step by step, so a field can't unlock itself; `assigned` (a relation's foreign key) wins over the submitted value. The work is in `settleLocks`, which runs for the form and again for every Repeater row (`LockScope`); `dropUnsaved` removes the `dehydrated(false)` fields only at the end, since conditions read them.
- **Repeater rows (5.5)**: `pairRows` finds the stored row of each submitted one (rows have no key), in this order: identical at its place, identical elsewhere, the same locked values (only fields locked in **both** the stored and the submitted row count) with the most equal fields, then the row at its place when its locked values were changed. With `addable(false)`/`deletable(false)` the rows left are paired too. It looks rows up by the always-locked values and compares at most 50 candidates, so a long list stays fast; it is skipped when nothing in a row can be locked. A paired row gets its locked values back, a new one loses them. Values put back are not type- or rule-checked (`settledRows`). A row's conditions read its own field names, then the form (`rowScope`; in the admin `src/runtime/valueScope.ts`). `test/repeaterRows.fuzz.test.ts` makes random edits.
- A field locked only by its own new value is accepted (`locksItself`); one locked by another accepted value is dropped.
- `required` is skipped for a hidden field and for a locked one that is not `dehydrated(true)` (the admin strips the rule in `FieldRenderer`). `checkItemCount`: `minItems`, `maxItems` (Repeater, TagsInput), `addable(false)`, `deletable(false)` against the stored count. Rule conditions on update read the stored record under the sent values.
- Layout containers (`isLayout === true`) share parent scope; array-scope containers (Repeater) validate their own rules on the array, then every row with the item fields (`:369-387`).
- Type checks by `component.type` (`:228-305`): text-like (`text-input`, `textarea`, `richEditor`, `color-picker`, `date-time-picker`, plus legacy lowercase) must be string (number allowed when `inputType === 'number'`); `radio` string|number + static options; `hidden` non-object; `select` normalized `{id|_id}` → id, multiple → array of string|number, static options; `tags-input`/`tags` array; `checkbox`/`toggle` boolean; `repeater` array of plain objects.
- `checkStaticOptions` (`:312`): only when `options` is a non-empty plain object and the field is not `creatable`/`relationship`; else error `validation.invalid_option`, rule `'in'`.
- `filterFields` keeps only schema field names (+ `includedFields`), and prunes Repeater rows to declared item fields recursively (`:149-165`).

## Config

No options. Defaults live in code: built-in rule set (`rules.ts`), English messages (`messages.ts`, also spread into `src/i18n/locales/core/en.ts`), editable table column types `['textinput','select','checkbox','toggle']` (`TableValidator.ts:70`).

## Gotchas

- **Unknown rule names are silently ignored** (`ValidationEngine.ts:61`): a typo (or a plugin rule registered only on the client) means no server validation.
- **Only the first violation is thrown** (`SchemaValidator.ts:419-428`); the client may show all.
- **`required` on update checks only keys present in the payload**: `{ name: '' }` fails for a required `name`, a payload without `name` passes (`test/requiredOnUpdate.test.ts`).
- Rules other than `required` don't run when the key is absent (`:409`) and all non-`required` rules skip empty values (`ValidationEngine.ts:63`).
- `appliesTo: ['string']` rules skip non-strings: `email` on a number value passes (`ValidationEngine.ts:65-66`). `kindOf` returns `'any'` for objects/Dates/null (`rules.ts:19-26`).
- `min`/`max`/`regex` with an unparsable param pass (`rules.ts:139, 149, 175-179`); malformed regex passes.
- `same`/`confirmed` use strict `===` (`rules.ts:185, 192`): `"5"` vs `5` fails.
- Server-side predicate conditions are recompiled from their source with `new Function` (`conditions.ts:37`): closures over outer variables throw a `ReferenceError` → for validation rules this means **apply** (`:58,66`), for hidden/disabled state it means **not locked** (`:86-90`). Compile cache is unbounded (`:24`).
- `validateTypes` throws before rules (`SchemaValidator.ts:49`), so type errors win over rule errors. Component types not listed in the switch (e.g. `fileUpload`) get no type check.
- `registerValidationRule` JSDoc example (`src/Panel.ts:1533-1536`) passes `message:` — not a `RuleDefinition` field, it is ignored; the default key `validation.<name>` has no template, so English falls back to `validation.invalid` (`messages.ts:56`).
- Client re-renders messages as `t('core:' + messageKey, params)` (`packages/kratosjs-react/src/hooks/useValidation.ts:90`): a custom rule's message must live in the `core` namespace (or `validate` must return a string).
- Server `message` is always English; locale-aware text relies on the client using `messageKey`. `params.label` is the label as serialized for the request (already `t()`-resolved).
- `TableValidator` is only used for updates when the resource has **no form** (`src/Resource.ts:252-257`). With a form, an inline table edit goes through `validateUpdate` + `filterFields`, so editing a column that is not a form field is silently dropped.
- `TableValidator.validateColumnValues`: `textinput` column must be a string even with `.type('number')` (`TableValidator.ts:93-99`); `SelectColumn` always serializes `options` (default `{}`), so a select column without options rejects every value (`:116-124`). Its messages are plain English, no `messageKey`.
- `TableValidator.filterColumns` always re-adds `id`/`_id` (`:30-35`) but only when truthy (`id: 0` dropped).
- `ValidationEngine` is a process-wide singleton: rules registered by one panel affect every panel in the process.

## Tests

- `test/validationEngine.test.ts` (rules, parseRule, regex flags, min/max numeric), `test/validationI18n.test.ts` (messageKey/params), `test/schemaValidatorRules.test.ts` (create vs update, conditions), `test/schemaValidatorContainers.test.ts` (layout/repeater scope, pruning), `test/schemaValidatorSelect.test.ts` (select normalization/options), `test/numericTextInput.test.ts`, `test/formContract.test.ts`, `test/writeAuthorization.test.ts` (locked fields / dehydrated), `test/repeaterLocks.test.ts` (rows, item counts, unsaved switches, `required` of hidden fields). **`TableValidator` has no direct test** (only type-level mentions); cover it before changing it.
- Client: `packages/kratosjs-react/src/hooks/useValidation.test.ts`.
- Run: `npx vitest run test/validationEngine.test.ts`.
