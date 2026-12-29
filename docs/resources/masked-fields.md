---
title: Masked Fields
---

# Masked Fields

Some values should not be on every screen: a customer's email, a phone number, an IBAN. With `maskedFields` the server
sends `j••••••@example.com` instead, everywhere the panel shows the record. A user who may see the value can click an eye
button to look at it for a short time, and your audit log records who looked.

```typescript
import { BaseResource, mask } from '@maxal_studio/kratosjs';

export class CustomerResource extends BaseResource {
	static slug = 'customers';
	static entity = Customer;

	static maskedFields = {
		email: mask.email({ reveal: { ttl: '60s' } }), // j••••••@example.com, with an eye button
		iban: mask.last(4), // ••••••1234, never shown in full
		taxId: mask.all(), // ••••••
	};

	static hooks() {
		return {
			onReveal: [event => audit(event.user.id, 'looked at', event.field, 'of customer', event.recordId)],
		};
	}
	// form(), table() …
}
```

The value itself does not reach the browser: not in lists, records, relation lists, record titles, global search,
exports or the answer to a save. Formatters get the mask too.

## The masks

| Mask                     | Shows                                                                                                |
| ------------------------ | ---------------------------------------------------------------------------------------------------- |
| `mask.email()`           | The first character and the domain: `j••••••@example.com`                                            |
| `mask.last(4)`           | The last characters (at most 8): `••••••1234`. A value shorter than three times that shows only dots |
| `mask.all()`             | Only dots                                                                                            |
| `mask.using(value => …)` | Your own. The result must contain `••`, otherwise only dots are shown                                |

The number of dots is always the same, so a mask does not tell how long the value is. An empty value stays empty.

A masked field must be a plain value: text, a number or a date. The primary key, relations, JSON and lists can't be
masked.

## A mask belongs to the entity

When one resource masks a property, every resource on the same entity shows the mask, and so does a related record inside
another resource's row (`order.customer.email`). You can't forget one.

A resource whose users work with the values opts out for its own rows:

```typescript
export class SupportCustomerResource extends BaseResource {
	static slug = 'support-customers';
	static entity = Customer;
	static maskedFields = { email: false };
}
```

Limit who may open such a resource, with the [permissions plugin](/plugins/official) or
`static authorize`.

## Reveal

`reveal: true`, or options:

| Option      | Default                        |                                                                                                                      |
| ----------- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `ttl`       | `'60s'`                        | How long the page shows the value, `'5s'` to `'10m'`                                                                 |
| `freshAuth` | off                            | Ask the user to [confirm who they are](/authentication/step-up) first: `true` or `{ within: '5m' }`                  |
| `limit`     | 30 in 10 minutes and 200 a day | Reveals per user and field: `{ max, windowSeconds }`, a list of them, or `false`. Counted for all instances together |
| `form`      | none                           | Ask for something first, such as a reason: see [below](#ask-for-a-reason)                                            |

A user may reveal a field when all of this holds:

- they are signed in and may open the record,
- they see the field in their table or form,
- the panel's action access allows `reveal:<field>` on the resource. With the permissions plugin (5.2) this is a permission of
  its own, `reveal:email`, which a role must be given. Without a `registerActionAccessCheckHook()` hook, everyone who may
  open the record may reveal.

The `onReveal` hook runs **before** the value is sent, and when it throws, nothing is shown. It is required: a panel with a
field that can be revealed but no `onReveal` hook refuses to start. The event has `field`, `recordId`, `record`, `user`,
`formData`, `ip`, `request` and `em`. Do not store the value in your log.

The [logging plugin](/plugins/official#logging) (5.1) can write these rows for you, without an `onReveal` hook of your own:

```typescript
new LoggingPlugin({ operations: ['create', 'update', 'delete', 'action', 'error', 'media', 'auth', 'reveal'] });
```

### Ask for a reason

With a `form` (KratosJs 5.5), the eye button opens a small dialog first. The server validates it like any form, and the hook
gets the answers as `event.formData`:

```typescript
import { FormBuilder, mask, TextInput, ValidationError } from '@maxal_studio/kratosjs';

static maskedFields = {
	email: mask.email({
		reveal: {
			form: () =>
				FormBuilder.make().schema([
					TextInput.make('ticket').label('Ticket number').required().regex(/^T-\d+$/),
				]),
		},
	}),
};

static hooks() {
	return {
		onReveal: [
			async ({ user, field, recordId, formData, em }) => {
				if (!(await em.count(Ticket, { number: formData.ticket }))) {
					throw new ValidationError({ message: 'No such ticket', field: 'ticket', rule: 'exists' });
				}
				await audit(user.id, field, recordId, formData.ticket);
			},
		],
	};
}
```

- Give the form, or a function that returns one: the function runs per request, so its labels can use `t()`.
- Each look asks again. An answer the form refuses costs none of the user's reveals; one the hook refuses does.
- Closing the dialog while the value is on its way hides it from the page. The server may have counted and logged that look.
- `event.formData` holds the form's own fields only, and is `{}` without a form.
- `required()` accepts spaces, and an unchecked checkbox. For a reason somebody has to write, add `.regex(/\S/)`.
- A field that is only shown sometimes needs its `required` under the same condition: `.required(condition)`.
- The server checks a relationship select's shape, not that the record exists or that the user may pick it: do that in the hook.
- Files and rich text can't be part of it.
- `reveal` belongs to the resource. Another resource on the same entity with its own `reveal` asks for its own form, or for
  none.

After `ttl` the page hides the value and forgets it. This keeps values off screens and out of screenshots; it can't take
back what somebody has read.

## Forms

- **Edit:** the form shows the mask with a **Change** button. Unless the user clicks it, the field is not sent and the stored
  value stays.
- **Create:** an ordinary field.
- A mask is never saved. If a client sends one back, the server ignores it when it is what this user was shown, and refuses
  the request otherwise. In a field the user's form doesn't have, or has locked, everything is ignored: the answer never
  tells whether a guessed mask is right.
- `file`, `richEditor` and `repeater` fields can't be masked, and a Repeater can't edit a masked field of related records.

A condition (`hidden`, `required`) that reads a masked field sees the mask in the edit form, so it can tell whether there is
a value but not which one. On the server, the rules' conditions read the stored value. A rule that compares with another
field (`same:email`, your own rules) sees dots there, unless the user sent a new value.

## Search, sort and filters

Sorting, filtering or searching by a masked field would let a user guess the value, so they are off. A panel whose table
asks for them (`sortable()`, `searchable()`, a filter, a constraint, `defaultSort`, `groupBy` or a metric) refuses to start
and says which one. A custom filter that takes an object can't reach a masked field of a related record either.

To let users find a customer by the whole address, ask for it:

```typescript
static maskedFields = { email: mask.email({ search: 'exact' }) };
// and in table(): TextColumn.make('email').searchable()
```

A part of the address finds nothing.

## What you send yourself

Your own code reads the real values: hooks, actions, widgets, `panel.route()` handlers, jobs. Mask a record before you send
it:

```typescript
const customers = await em.find(Customer, {}, { limit: 5 });
return { rows: mask.apply(CustomerResource, customers) }; // copies, with the masks
```

Also know that:

- a unique constraint tells that a value exists already;
- a tab or a fixed filter on a masked field shows which records match;
- the signed-in user's own data (`/auth/me`, the profile page) is not masked;
- a database error in your server log can hold a value.

## Next Steps

- [Hooks](/resources/hooks)
- [Security](/backend/security)
- [Step-up](/authentication/step-up)
