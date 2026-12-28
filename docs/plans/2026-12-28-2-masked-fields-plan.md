# Plan 2: masked fields with a timed, logged reveal

Status: reviewed 2026-12-28; the section "After the review" below wins over the text above it. Core and react in 5.4.0; the logging and permissions plugins get a release of their own.

## Goal and threat

An admin works with records without seeing a value (an account's email, an IBAN), and can look at one for a short time,
which is recorded. Protects against bulk reading, screenshots and shoulder surfing by people who may open the resource.
Not against an admin who may reveal, nor against the app's own server code. The time limit helps the screen, it is not
protection: the value has reached the browser. Requirement of the 5.0 security review (M7): a value counts as masked
only if every way out masks it. So the mask belongs to the resource, not to a column.

## API

```ts
import { mask } from '@maxal_studio/kratosjs';

class UserResource extends BaseResource {
	static maskedFields = {
		email: mask.email({ reveal: { ttl: '60s', freshAuth: { within: '5m' } } }), // j••••••@example.com
		iban: mask.last(4, { reveal: true }), // ••••••1234
		phone: mask.all(), // ••••••, no reveal
		taxId: mask.using(value => `${value.slice(0, 2)}••••`, { allow: ['search'] }),
	};
	static hooks() {
		return { onReveal: [async event => auditLog.write(event)] };
	}
}
```

- `reveal: true | { ttl = '60s' (5 s to 10 min), freshAuth?, limit = { max: 30, windowSeconds: 600 } | false, audit = true }`.
- `allow: ('search' | 'sort' | 'filter')[]`: default none, since each can be used to guess the value.
- A mask always gives a fixed number of `•` (no length leak) and always contains `••`. A custom mask that throws,
  returns the value itself or gives no `••` falls back to `••••••`. `null`, `undefined` and `''` stay as they are
  (whether a value exists is not hidden; documented).

## Where the server masks

One function, `maskRows(panel, registered, rows)` in `src/panel/masking.ts`, called right after `dataFilter` and
`onRead`, **before** formatters, record titles and media, so everything after it sees the mask. Hooks, `dataFilter`,
action conditions and action handlers see stored values (server code).

| Way out                                       | Where                                                                                                |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| list, relation list, select loading (`/list`) | `CrudController.handleList`, `RelationController.handleRelationData`                                 |
| record view, edit form, record title          | `handleFindById`                                                                                     |
| answers of create, update, relation create    | the three handlers, after `filterRecordFor`                                                          |
| global search: record, title, image           | `SearchController` (also the full rows it loads)                                                     |
| export                                        | `handleExport`                                                                                       |
| a related record inside a row (`populate`)    | recursion over relation properties with the ORM metadata: the masks of every resource on that entity |
| grouped lists                                 | grouping by a masked field is refused at start                                                       |
| the logging plugin's record data              | plugin: a resource's masked fields are redacted                                                      |

Rows are copied, never changed in place.

## Searching, sorting, filtering

`sanitizeListQuery` and the search field lists drop masked fields that are not in `allow`: sort, table search
(`searchColumns` too), filters named like the field, query-builder constraints, global search, the panel's default
searchable fields. At start the same conflicts in the static table are errors naming the fix, as are: an unknown
property, the primary key, a relation, an inline-editable column, grouping by the field.

## Writing

- The edit form gets the mask. The client does not send an unchanged masked field. The server also protects itself: in
  `handleUpdate`, a masked field whose sent value equals the mask of the stored value is dropped (unchanged); any other
  value containing `••` is 400 `masked_value` (create too), so a mask is never saved over a value.
- `beforeUpdate` and the other hooks see the stored value as before.

## Reveal: `POST /:resource/reveal { id, field }` → `{ value, expiresIn }`

In this order: signed-in user (without `panel.auth()` it is refused) → read access → the field is revealable → the user
sees the field (it is in their filtered form or table) → `actionAccessCheck('reveal:<field>')`, a permission of its own →
`freshAuth` → limit per user, resource and field in the auth store's counters (atomic, right with several servers) →
the record through the resource's scope and find hooks → `dataFilter('findById')` → `onReveal` hooks **awaited before
the answer**; an error there means nothing is revealed → the value with `Cache-Control: no-store`.

`onReveal(event)`: `{ field, record, recordId, resourceClass, user, ip, request, em }`. Start refuses a revealable field
that nothing records (no `onReveal` handler from the resource or a plugin) unless `reveal: { audit: false }`.

## Client (`packages/kratosjs-react`)

- The table and form schemas carry `masked: true | { reveal: { ttl } }` on the column or field; the reveal part only
  when this user may reveal it (checked server-side).
- `MaskedValue`: the mask and an eye button; the value with a countdown; masked again after the time, on a second click
  and on unmount. The value lives in that component's state only. Uses the existing step-up dialog for `freshAuth`.
- Table cell, grid card, record view: `MaskedValue`. Edit form: the mask read-only with "Reveal" and "Change"; "Change"
  gives an empty input, and only then the field is validated and sent.
- Create form: a normal input.
- Keyboard and screen reader: real buttons, `aria-live="polite"` for shown and hidden. Texts in every language.

## Plugins

- logging: `reveal` as an operation, on by default: one row per reveal (user, resource, record id, field, IP; never the
  value), written before the answer, an error passes on. Masked fields are redacted in logged record data.
- permissions: `reveal:<field>` listed among a resource's actions in the role editor. Until then only super admins reveal
  (an unknown action is refused).

## Tests

Every row of the table above, with a canary value that must appear in no answer; formatters and titles reading a masked
field; nested records through m:1, m:n and two resources on one entity; search, sort and filter oracles; the mask never
saved (unchanged, changed at the same time by someone else, forged); every refusal of reveal, in order; a failing audit;
parallel reveals at the limit; SQL and MongoDB; client component with fake timers; a real browser on `examples/app`.

## Limits to document

What the app's own code sends (action messages and data, widgets, custom routes, option lists), and computed properties
that contain the value, are the app's to mask: `mask.apply(UserResource, record)` is there for it.

## After the review (these rules win)

1. **Per entity, not per resource.** A mask holds for every resource on the entity (and its parent and child entities in
   the ORM); a resource opts out with `email: false`. Two different masks for one property: the start is refused.
2. **Names.** The rows carry MikroORM's `serializedName`: both names are masked.
3. **Paths.** One resolver, `resolveMasked(entity, path)`, follows `.` and `->` through the metadata. Used for table
   search (`searchUsing`), sort (`sortColumn`, default sort), filters, constraints, global search and grouping, on the
   main list and on relation lists, at request time; the start check only gives an early, clear error.
4. **Relation lists** pass their search fields (today the adapter's own, fixed at start, are used: a hidden column can be
   searched there; fixed too).
5. **Grouping**: no `by`, metric field or label field may be masked (`max(email)` returns a stored value).
6. **Formatters**: a masked field's own formatter is skipped. Other formatters see the mask string.
7. **Saving**: masked fields are taken out of the form's defaults and values after they are merged, and out of the
   payload; "Change" registers the input, "Cancel" removes it. The server refuses a submitted string containing `••`
   anywhere in the data of such a resource (nested rows and action forms too) unless that field already stores it; an
   unchanged mask is dropped. Checked after the user's form schema is applied and before media clean-up.
8. **Refused at start**: file and media fields, embedded, JSON and array properties, Repeater items, relations, the
   primary key, relations with a custom `serializer`. Numbers and dates mask to a string. A custom `dataAdapter` masks by
   name only.
9. **Reveal**: `id` is a string or a number, `field` is looked up as an own key, the stored key is logged. A field gone
   after `dataFilter` is 403 before `onReveal`. Without an action-access hook every reader may reveal: documented.
10. **Audit**: `reveal` in the logging plugin has a handler of its own that passes errors on (the others swallow them).
    The start check runs after `boot()`; its message names the plugin's `operations` option. A handler proves only that
    something runs, not that it records: documented. `audit: false` is dropped.
11. **Types**: `onReveal` is a new optional event; `ReadOperation` and `DataOperation` do not change.
12. **Limit**: two windows, 30 in 10 minutes and 200 a day per user, resource and field.
13. **Smaller API**: `allow` is dropped except `search: 'exact'` (the whole value, never a part of it).
14. **Documented**: a unique constraint tells that a value exists; tabs and always-on rules on a masked field show who
    matches; a user's own data (`auth/me`, profile, 2FA) is not masked; a database error's detail in the server log can
    hold a value.
