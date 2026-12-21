---
title: Step-up (confirm it's you)
---

# Step-up: confirm it's you

Some operations should not run on a session that was left open on a shared computer: creating
an API token, linking an OAuth account, changing the email, turning off two-factor. KratosJs
asks for a **recent sign-in or confirmation** before them. A session remembers when the user
last proved who they are, per method (`password`, `emailCode`, `totp`, …): at sign-in, and at
`POST /auth/confirm`.

## Requiring it

```typescript
import { Action, requireFreshAuth } from '@maxal_studio/kratosjs';

// A route: within 5 minutes (the default), any method
panel.route('post', '/payouts', { auth: 'required', freshAuth: { within: '5m' } }, handler);

// Middleware form, with a method list
panel.route('post', '/danger', { auth: 'required' }, requireFreshAuth(panel, { methods: ['totp'] }), handler);

// A table action
Action.make('wipe').label('Wipe data').requireFreshAuth({ within: '10m' });

// In your own code (a plugin's route): by the name of an operation
await panel.auth().assertFreshAuth(req, 'payouts.send');
```

Without a recent confirmation the answer is
`403 { code: 'fresh_auth_required', details: { methods: [{ name, challengeType? }], within } }`.
The **admin client** opens a "Confirm it is you" dialog with those methods, confirms, and sends
the request again. A user with none of the listed methods gets `403 enrolment_required`.

A request authenticated by an **API token is never fresh** (`details.reason: 'token'`): a token
can't create another token or change the account. The test client's `actingAs()` session is
not fresh either; sign in with `login()` (or confirm) in tests of such routes.

## The default list

These operations require a confirmation within `auth({ freshAuth: { within } })` (default
`'5m'`) unless you turn them off:

`tokens.create`, `identities.link`, `identities.unlink`, `password.change`, `email.change`,
`2fa.setup`, `2fa.disable`, `2fa.regenerate`, `2fa.reset`, `permissions.save`.

```typescript
panel.auth({
	// ...
	freshAuth: {
		within: '10m',
		require: {
			'tokens.create': false, // a script that signs in and mints a token at once
			'permissions.save': { within: '2m', methods: ['totp'] },
		},
	},
});
```

Core checks `tokens.create` (`tokens.create({ req })`), `identities.*` and `email.change`. The
other names are for plugins (2FA, profile, permissions) to check with `assertFreshAuth`.

## Confirming

| Route                      | Does                                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------- |
| `GET /auth/confirm`        | `{ methods: [{ name, challengeType? }] }` the user can use                                        |
| `POST /auth/confirm/start` | `{ method }`: a first step (`emailCode` mails a code)                                             |
| `POST /auth/confirm`       | `{ method, payload }` (`{ password }`, `{ code }`) → `{ status: 'confirmed', method, csrfToken }` |

A confirmation gives the session a **new id** and a new CSRF token. A wrong answer is
`401 verification_failed`.

**Attempts** are counted per user and per factor (method), together with sign-in: 10 wrong
answers in 15 minutes (`auth({ factorAttempts: { max, windowSeconds } })`) lock that factor with
`429 too_many_attempts`, for password sign-in (when `loginAttempts` is on), confirmations and the
sign-in challenge of the same factor alike. A right answer resets the count.

Events: `fresh_auth_passed { method }`, `fresh_auth_failed { method, reason }` (`reason`:
`verification_failed`, `rate_limited`, `unavailable`).

## Your own confirm method

`password` (when the guard has `password()`) and `emailCode` (with `emailCode()`) are built in;
the 2FA plugin adds `totp`. Register others:

```typescript
panel.registerConfirmMethod({
	name: 'pin',
	// a sign-in challenge of the same factor: it stamps `pin` at sign-in, shares the budget,
	// and the admin dialog shows that challenge's component
	challengeTypes: ['pin-challenge'],
	isAvailable: async (user, { users }) => Boolean(((await users.findById(user.id)) as any)?.pinHash),
	verify: async (user, payload, { users }) => checkPin(await users.findById(user.id), (payload as any)?.pin),
});
```

## Next Steps

- [Email codes and password reset](/authentication/email-codes)
- [OAuth](/authentication/oauth)
- [Authentication Overview](/authentication/overview)
