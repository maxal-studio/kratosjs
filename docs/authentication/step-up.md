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
`oauth.authorize` (letting [an app of yours](./oauth-server.md) act for the user), `2fa.setup`, `2fa.disable`, `2fa.regenerate`, `2fa.reset`, `permissions.save`.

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

## What a sign-in counts as

By default a sign-in counts as a fresh confirmation: the session is stamped with the sign-in
method (`password`) and the factor of each challenge it passed (`totp` for the 2FA plugin's
step). Right after signing in, every fresh-auth operation then passes until `within` runs
out. Someone who has the password and saw one code could sign in and turn two-factor off at
once. `freshAuth.signInCounts` (5.1) changes that:

```typescript
panel.auth({
	// ...
	freshAuth: {
		signInCounts: ['password'], // a TOTP sign-in step is no step-up: methods: ['totp'] asks again
		// signInCounts: false,     // a sign-in counts as nothing: every operation asks to confirm
	},
});
```

A confirmation made after sign-in is always stamped later than the session's `createdAt`.
The 2FA plugin takes the code a confirmation was made with once more (the admin's confirm
dialog sends the request again with it), but never the code that signed in.

## Confirming

| Route                      | Does                                                                                                             |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `GET /auth/confirm`        | `{ methods: [{ name, challengeType?, label?, redirect? }] }` the user can use                                    |
| `POST /auth/confirm/start` | `{ method, redirect? }`: a first step (`emailCode` mails a code; `google` answers `{ status: 'redirect', url }`) |
| `POST /auth/confirm`       | `{ method, payload }` (`{ password }`, `{ code }`) → `{ status: 'confirmed', method, csrfToken }`                |

A confirmation gives the session a **new id** and a new CSRF token. A wrong answer is
`401 verification_failed`.

A method with `redirect: true` (`google`, from [`oauth.google()`](/authentication/oauth#confirming-with-google-step-up))
is confirmed at the provider: start it, send the browser to `url`, and it comes back to
`redirect` (a path of your site) with `?kratos_auth=confirmed`. `POST /auth/confirm` refuses it
with `400 confirm_use_start`. The session that started it is confirmed and gets a new id, as
with `POST /auth/confirm`: the callback's answer sets the new session cookie (the admin reloads
the page and learns the new CSRF token).

**Attempts** are counted per user and per factor (method), together with sign-in: 10 wrong
answers in 15 minutes (`auth({ factorAttempts: { max, windowSeconds } })`) lock that factor with
`429 too_many_attempts`, for password sign-in (when `loginAttempts` is on), confirmations and the
sign-in challenge of the same factor alike. A right answer resets the count. A `verify` that throws counts as a wrong answer.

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

`verify` returns `true` or `false`. If it throws, the attempt still counts against the budget:
an `HttpError` is answered as it is, any other error as `401 verification_failed` (and logged).
`label` names the method in the dialog; `redirect: true` with a `start` that returns
`{ status: 'redirect', url }` makes a provider-confirmed method (`ctx.reply` is there to set a
cookie).

## Next Steps

- [Email codes and password reset](/authentication/email-codes)
- [OAuth](/authentication/oauth)
- [Authentication Overview](/authentication/overview)
