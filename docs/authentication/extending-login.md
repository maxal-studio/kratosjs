---
title: Extending Login
---

# Extending the Login Flow

Sign-in is built from parts you can add to without touching the others: **sign-in methods**
find and check the user, **hooks** run around every sign-in, and **challenges** add a
verification step (two-factor authentication, email verification, a forced password change)
to every method.

| API                                          | Use it for                                                                                          |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `defineSignInMethod({ name, authenticate })` | Another way to prove who you are (a PIN, a directory, a magic link), passed in `auth({ methods })`. |
| `panel.registerAuthHook(hooks)`              | Cross-cutting concerns: captcha, extra checks, changing the user before the session.                |
| `panel.registerAuthChallenge(provider)`      | "Pause sign-in until the user passes a step" (2FA).                                                 |
| `panel.auth().on(event, listener)`           | Audit logs and alerts (ids only); see [Auth events](/authentication/overview#auth-events).          |

Register hooks and challenges **after** `panel.auth(...)`: both throw otherwise. A plugin's
`register()` runs during `start()`, so plugins can register them there.

## The login response

`POST /auth/login` (and `POST /auth/challenge`) answer one of two shapes:

```ts
type LoginResult =
	// signed in: the session cookie is set; csrfToken goes in X-Kratos-CSRF on writes
	| { status: 'authenticated'; user: AuthUser; csrfToken: string }
	// a step remains: no session yet; csrfToken goes with the answer to /auth/challenge
	| { status: 'challenge'; challenge: { type: string; data?: unknown }; csrfToken: string };
```

A pending sign-in is a row in the auth store marked `pending`, with its id in a short-lived
HttpOnly cookie (`kratos_<guard>_session_pending`). It can never authenticate a request. When
the last step passes, the row is deleted and a new session is created under a new id.

## The flow

```
POST /auth/login  { provider, guard?, ...credentials }   (X-Kratos-CSRF: the pre-session token)
  → hooks.beforeAuthenticate
  → method.authenticate(credentials) → raw user (or null: 401 invalid_credentials)
  → canSignIn(user)?                 → else 403 account_disabled
  → serialize the user
  → hooks.afterAuthenticate
  → for each registered challenge: isRequired(user)?
       • none → hooks.beforeIssueTokens, create the session, set the cookie,
                hooks.afterIssueTokens, hooks.onLoginSuccess  → { status: 'authenticated' }
       • some → create a pending sign-in                       → { status: 'challenge' }

POST /auth/challenge  { type, payload, guard? }            (X-Kratos-CSRF: the pending sign-in's token)
  → no pending sign-in, or it expired   → 401 { code: 'challenge_expired' }
  → too many wrong answers on it        → 429 { code: 'challenge_locked' }   (sign in again)
  → too many for the user               → 429 { code: 'too_many_attempts' } + Retry-After
  → challenge.verify(user, payload)?    → else 401 { code: 'verification_failed' }
       • more challenges remain → the next one          → { status: 'challenge' }
       • none remain            → create the session    → { status: 'authenticated' }
```

## Lifecycle hooks

`registerAuthHook` accepts any subset of these ordered, async-capable hooks. They run for
**every** sign-in method, in registration order.

```ts
import { ForbiddenError } from '@maxal_studio/kratosjs';

panel.registerAuthHook({
	name: 'login-checks',
	beforeAuthenticate: async ctx => {
		// ctx: { provider (the method's name), guard, userSource, req, credentials, getEm }
		if (await isBlockedIp(ctx.req.ip)) throw new ForbiddenError('Sign-in is blocked from this network');
	},
	afterAuthenticate: async (user, ctx) => {
		/* may change user before the session (and the challenges) see it */
	},
	beforeIssueTokens: async (user, ctx) => {
		/* every challenge passed; the session is about to be created. Throw to refuse. */
	},
	afterIssueTokens: async (user, session, ctx) => {
		// session: { guard, userSource, expiresAt, absoluteExpiresAt }
	},
	onLoginSuccess: async (user, ctx) => {},
	onLoginFailure: async (error, ctx) => {},
	beforeLogout: async ctx => {},
	afterLogout: async ctx => {},
});
```

The names are the 4.x ones: `beforeIssueTokens` and `afterIssueTokens` now run around the
session. For an audit log, prefer [auth events](/authentication/overview#auth-events): they
carry the guard, the user id, the method and the reason of a failure.

### Errors the client sees

The auth routes answer errors as `{ message, code, requestId }` (plus `error`, the same text,
for older clients). A typed error (`ForbiddenError`, `UnauthorizedError`, any `HttpError`)
thrown by a hook or a method keeps its **message and status**. Any other error is logged and
answered with a generic message (`Sign-in failed` on login, `Authentication failed`
elsewhere), so a database error's SQL never reaches the client.

## Custom sign-in methods

A sign-in method only finds and checks the user. KratosJs then runs `canSignIn`, the hooks and
**every challenge** (a method cannot skip two-factor) and creates the session.

```ts
import { defineSignInMethod, entityUsers, password, SignInRefusal } from '@maxal_studio/kratosjs';

const pin = defineSignInMethod({
	name: 'pin',
	button: { label: 'Sign in with a PIN', icon: 'KeyRound', type: 'credentials', fields: ['email', 'pin'] },
	async authenticate({ credentials, users, counters, req }) {
		const email = String(credentials.email ?? '');
		// Count attempts in the auth store (database): shared by every instance
		const tries = await counters.increment(`pin:${email.toLowerCase()}`, 15 * 60_000);
		if (tries.count > 5) {
			throw new SignInRefusal(429, 'Too many attempts', { code: 'too_many_attempts', reason: 'rate_limited' });
		}
		const user = await users.findForSignIn?.(email);
		return user && (await checkPin(user, credentials.pin)) ? user : null; // null: 401 invalid_credentials
	},
});

panel.auth({
	secret: process.env.AUTH_SECRET!,
	users: { default: entityUsers({ entity: User }) },
	methods: [password(), pin],
});
```

- The client posts `{ provider: 'pin', email, pin }` to `POST /auth/login`. Everything but
  `provider` (or `method`) and `guard` reaches `authenticate` as `credentials`.
- `authenticate` gets `{ credentials, req, guard, users, counters, store, keys, factors, now }`:
  `users` is the guard's user source (`findById`, `findForSignIn`, `idOf`, …), `counters` the
  auth store's database-backed counters, `store` the auth store (`codes` for one-time codes),
  `keys` the panel's MAC keys, and `factors` the per-user, per-factor attempt budget
  (`blocked`, `failed`, `succeeded`) shared with [step-up](/authentication/step-up).
- Return the raw user as the source returns it, or `null`. Throw a `SignInRefusal` (status,
  message, `{ code, reason, userId?, retryAfter? }`) to refuse with a reason that the
  `sign_in_failed` event reports, or any `HttpError`.
- `button` is what `GET /auth/providers` lists. The admin login page shows a form with the
  `credentials` method's `fields` (email and password by default; `email`, `password` and `code`
  get their own labels, other fields show their name). `email_code` and `oauth` buttons have
  their own screens, and a `password_reset` method is a "Forgot your password?" link.
- `guards: ['admin']` limits a method to some session guards (default: all of them).

## Challenge providers

A challenge provider adds a verification step. KratosJs keeps the pending sign-in, the
pause and resume, the CSRF token of the step and the chaining of several challenges; you
implement the callbacks. The contract is the same as in 4.x:

```ts
panel.registerAuthChallenge({
	type: 'email-code',
	// Should this user be challenged? (ctx.guard tells which guard they sign into)
	isRequired: async (user, ctx) => userNeedsEmailVerification(user),
	// Verify the user's response. Return true to pass.
	verify: async (user, payload, ctx) => checkCode(user, (payload as { code?: string }).code),
	// Optional non-secret data sent to the client with the challenge (never secrets).
	getChallengeData: async (user, ctx) => ({ sentTo: maskEmail(user.email) }),
	// Optional: seconds the user has to answer (60 to 3600, default 300)
	ttlSeconds: 300,
});
```

A step expires after `ttlSeconds` (5 minutes by default); the next step gets its own, and a
whole pending sign-in lasts at most 2 hours. Give a step that takes longer (setting something
up, reading codes to save) more time, so people who need it aren't sent back to the password
(WCAG 2.2.1).

Several challenges chain: the user clears one, the server returns the next, and the session is
created only once all pass. `verify` gets the user as the sign-in left it (changes made in
`afterAuthenticate` are kept).

The matching **client UI** is registered in the plugin's client manifest under
`authChallenges` (keyed by the same `type`). See
[Auth Challenge Plugins](/plugins/auth-plugins) for the full server + client pattern, with
2FA as the worked example.

## Attempt limits

Wrong answers are counted so that a known password cannot be paired with a brute-forced short
code. By default a pending sign-in is refused after **5** wrong answers (the user signs in
again), and a user is refused for **15 minutes** after **10** wrong answers across sign-ins. A
refused answer gets a `429` even when the code is right: `code: 'challenge_locked'` for the
pending sign-in ("go back and sign in again"), or `code: 'too_many_attempts'` with
`Retry-After` and the wait in the message. An answer is counted **before** it is checked, so
parallel requests can't slip past the limit, and a right answer is accepted once.

```typescript
panel.auth({
	secret: process.env.AUTH_SECRET!,
	users: { default: entityUsers({ entity: User }) },
	challengeAttempts: { perChallenge: 5, perUser: 10, windowSeconds: 900 }, // the defaults
});
```

The counts live in the auth store (your database), so every instance shares them and a restart
does not reset them.

A plugin that checks codes of its own (plugin-2fa's turn-on and turn-off codes) can use the
same limiter over the same counters:

```typescript
import { ChallengeAttemptLimiter } from '@maxal_studio/kratosjs';

const attempts = new ChallengeAttemptLimiter(
	{ perUser: 5, windowSeconds: 900 },
	() => panel.auth().getStore().counters,
	'my-plugin',
);

const reservation = await attempts.reserve(attemptId, userId, 60_000);
if (!reservation.allowed) {
	// reason 'user': wait reservation.retryAfterMs; 'challenge': this attempt is used up
}
// ... check the code; on success:
await attempts.recordSuccess(attemptId, userId, 60_000); // false: already answered elsewhere
```

## Notes

- Core ships no challenge itself; 2FA lives in `@maxal_studio/kratosjs-plugin-2fa`.
- `challenge_passed` and `challenge_failed` [events](/authentication/overview#auth-events)
  report each step, with `enrolment: true` for a set-up step (a type ending in `-setup` or
  `-enrol`).
- In tests, `createTestClient(panel).login(...)` returns the challenge; answer it with
  `client.post('/auth/challenge', { type, payload })` (see [Testing](/backend/testing)).
