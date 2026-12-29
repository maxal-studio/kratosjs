# Masked fields: guessing a hidden mask (bug), and a reveal that asks for a reason

Both reported by Gamnoid after its upgrade to 5.4.0. Target: 5.5.0. Nothing breaks, no migration.

## 1. Bug: a user who can't see a masked field can try out its mask

`PanelMasking.guardWrite` drops a mask that is the stored value's own and refuses every other one, before fields outside
the user's form are dropped. So for a field the user is **not** shown, 200 or 400 tells whether a guessed mask is right.

Rules after the fix (corrected after the plan review):

1. A mask in a field the user's form does not take (missing, locked), or the action's form does not have: dropped, right or
   wrong, like any value there.
2. A masked field sent as exactly what this user was **shown**: unchanged, dropped. Compared with the masked record after the
   find hooks and `dataFilter`, never with the stored value: a filter may take the field away or replace it (`null`).
3. Any other text with `••`: 400.

- Other values outside the form still reach `beforeValidate`, as today.
- The exemption "the stored field already holds that text" follows the same rule: only for a field that is shown.
- What the user is shown is only computed when the request holds a mask (a rare request), so normal saves cost nothing.
- `showsField` moves from `RevealController` to `recordAccess.ts`, used by both.
- Masks inside related records sent with their key are dropped whatever they hold: no change.

Tests (fail before): right mask, wrong mask and full value get the same status and body, and nothing is written, for: a form
filter that hides the field, one that locks it, a `dataFilter` that removes it (full value may be written there), create,
relation create, an action with a form and one without, single and bulk.

## 2. A reveal can ask for something first

```ts
static maskedFields = {
	email: mask.email({
		reveal: {
			form: FormBuilder.make().schema([TextInput.make('ticket').label('Ticket number').required().regex(/^T-\d+$/)]),
		},
	}),
};
static hooks() {
	return { onReveal: [event => audit(event.user.id, event.field, event.recordId, event.formData.ticket)] };
}
```

**Core**

- `RevealOptions.form?: FormBuilder | (() => FormBuilder)`. The function is called per request, for labels made with `t()`.
- `ResolvedReveal.form`. `mask.ts` imports the type only.
- Start check: the form has at least one field and no file upload (nothing stores one here); a function is called once.
- `masking.describe` adds the form for a user who may reveal: `masked: { reveal: { ttl, form } }`, per-request select
  options resolved like an action's form.
- `POST /:resource/reveal { id, field, formData }`: after the permission checks and fresh auth, before counting:
  `SchemaValidator.validateCreate(form, formData)`. An invalid form answers 400 with the field, and costs no reveal. Without a
  form, `formData` is ignored.
- `RevealEvent.formData: Record<string, any>`: only the form's own fields; `{}` without a form. A hook that throws a
  `ValidationError` with a `field` (an unknown ticket) shows its message in the dialog.

**kratosjs-react**

- `MaskedValue`: with `reveal.form` the eye button opens a small dialog with `FormRenderer`, submit reveals. An error stays in
  the dialog. Each look asks again.
- The dialog is a portal on `document.body`: a masked value can be in a table row (click opens the record) or inside the edit
  `<form>`. React events cross portals, so click and submit stop at the dialog. Escape closes only the dialog, not the drawer
  below. Focus goes to the first field and back to the button.
- The fresh-auth prompt must appear above it.

**Logging plugin 5.2.0**: the `reveal` row's `data` gets `formData` (sensitive names redacted), also without `logRecordData`: the
form exists for this row.

**Docs**: masked-fields page, hooks page, module docs, skill (resources, hooks), changelog. CLI: only versions.

Example app: the phone's reveal asks for a reason, for the browser check.

## Found by the plan review

- Done here: a `dataFilter` that replaces the value; `same:email` told which address is right (rules now see dots); field ids
  of the dialog; Escape closes only the top layer; the dialog has Cancel and no plugin slots; documentation of `required`, conditional
  `required`, relationship selects and several resources on one entity.
- Not done, separate: a value for a field **outside** the user's form still counts when the lock of another field is decided
  (`amount` locked while `status` is approved, `status` hidden: sending `status: 'draft'` unlocks `amount`); `required` of a
  field hidden by a condition is still enforced on create.
