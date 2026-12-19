---
title: Extending Login
---

# Extending the Login Flow

The login flow is **provider-agnostic and extensible**. Plugins can intercept it and add
steps — like two‑factor authentication, email verification, captcha, device approval, or a
forced password rotation — without modifying any `AuthProvider` (email, OAuth, or your own
custom adapter).

There are two layered extension points, both registered on the panel after `panel.auth()`:

| API                                     | Use it for                                                                                                           |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `panel.registerAuthHook(hooks)`         | Low‑level, cross‑cutting concerns: rate limiting, audit logging, captcha, mutating the user object.                  |
| `panel.registerAuthChallenge(provider)` | The common "pause login until the user passes a verification step" case (e.g. 2FA). Built on top of the hook engine. |

## The login response is a discriminated union

Because login can now pause, `POST /auth/login` (and `POST /auth/challenge`) return a
**discriminated union** instead of always returning a user + tokens:

```ts
type LoginResult =
	// authenticated immediately — the session cookie is set
	| { status: 'authenticated'; user: AuthUser; tokens: { expiresIn: number } }
	// one or more challenges must be satisfied before any token is issued
	| { status: 'challenge'; challenge: { type: string; challengeToken: string; data?: unknown } };
```

When `status` is `'challenge'`, **no `kratosjs_access_token` / `kratosjs_refresh_token`
cookie is set**. The `challengeToken` is a short‑lived (5‑minute) signed JWT — a
"half‑authenticated continuation token". The client must echo it back to
`POST /auth/challenge`; it is **not** a session credential and can never authenticate a
normal request.

## The flow

```
POST /auth/login
  → runHooks('beforeAuthenticate')
  → provider.authenticate(credentials) → raw entity
  → serializeUser(entity) → user
  → runHooks('afterAuthenticate')
  → for each registered challenge: isRequired(user)?
       • none required → issue tokens, set cookies → { status: 'authenticated' }
       • one+ required → sign a challengeToken     → { status: 'challenge' }

POST /auth/challenge  { challengeToken, type, payload }
  → verify the challengeToken (short-lived, type:'challenge') → else 401 { code: 'challenge_expired' }
  → too many wrong answers on this token? → 429 { code: 'challenge_locked' }  (sign in again)
  → too many for the user?                → 429 { code: 'too_many_attempts' } + Retry-After
  → challenge.verify(user, payload)?
       • more challenges remain → return the next   { status: 'challenge' }
       • none remain → issue tokens, set cookies     → { status: 'authenticated' }
```

## Lifecycle hooks

`registerAuthHook` accepts any subset of these ordered, async‑capable hooks. They run for
**every** provider, in registration order.

```ts
panel.registerAuthHook({
	name: 'login-audit',
	beforeAuthenticate: async ctx => {
		// ctx: { provider, req, credentials?, getEm }
		// throw here to reject the attempt, with a typed error for a message the user sees:
		// throw new ForbiddenError('Account disabled')  →  403 { error: 'Account disabled' }
	},
	afterAuthenticate: async (user, ctx) => {
		/* may mutate user */
	},
	beforeIssueTokens: async (user, ctx) => {},
	afterIssueTokens: async (user, tokens, ctx) => {},
	onLoginSuccess: async (user, ctx) => {},
	onLoginFailure: async (error, ctx) => {},
	beforeLogout: async ctx => {},
	afterLogout: async ctx => {},
});
```

### Errors the client sees

The auth routes (`/auth/login`, `/auth/challenge`, `/auth/me`, `/auth/refresh`, OAuth) answer
`{ error, code? }`. A typed error (`ForbiddenError`, `UnauthorizedError`, any `HttpError`)
thrown by a hook or provider keeps its **message and status**. Any other error is logged and
answered with a generic message (`Sign-in failed` on login, `Authentication failed`
elsewhere), so a database error's SQL never reaches the client. Wrong credentials answer
`401 Invalid credentials`.

## Challenge providers

A challenge provider is the ergonomic way to add a verification step. KratosJs handles the
challenge token, the pause/resume state machine, and chaining multiple challenges — you only
implement the three callbacks:

```ts
panel.registerAuthChallenge({
	type: 'email-code',
	// Should this user be challenged?
	isRequired: async (user, ctx) => userNeedsEmailVerification(user),
	// Verify the user's response. Return true to pass.
	verify: async (user, payload, ctx) => checkCode(user, (payload as any).code),
	// Optional non-secret data sent to the client with the challenge (never secrets).
	getChallengeData: async (user, ctx) => ({ sentTo: maskEmail(user.email) }),
	// Optional: seconds the user has to answer (60 to 3600, default 300)
	ttlSeconds: 300,
});
```

A step expires after `ttlSeconds` (5 minutes by default); the next step gets its own. Give a
step that takes longer (setting something up, reading codes to save) more time, so people
who need it aren't sent back to the password (WCAG 2.2.1).

Multiple challenge providers chain automatically: the user clears one, the server returns
the next, and tokens are issued only once all are satisfied.

The matching **client UI** is registered in the plugin's client manifest under
`authChallenges` (keyed by the same `type`). See
[Auth Challenge Plugins](/plugins/auth-plugins) for the full server + client pattern, with
2FA as the worked example.

## Attempt limits

Wrong answers are counted so that a known password cannot be paired with a brute-forced
short code. By default a challenge token is refused after **5** wrong answers (the user
signs in again), and a user is refused for **15 minutes** after **10** wrong answers across
tokens. A refused answer gets a `429` even when the code is right: `code: 'challenge_locked'`
for the token ("go back and sign in again"), or `code: 'too_many_attempts'` with
`Retry-After` and the wait in the message for the user. An expired or unknown token answers
`401 { code: 'challenge_expired' }`. A correct answer resets the user's counter. An answer is counted **before** it is
checked, so parallel requests can't slip past the limit, and a challenge token answered
correctly can't be used again (`429`).

```typescript
panel.auth({
	jwt: { secret: process.env.JWT_SECRET! },
	userEntity: User,
	challengeAttempts: { perChallenge: 5, perUser: 10, windowSeconds: 900 },
});
```

The counts live in the panel's rate-limit store, with password sign-ins: this process's
memory by default. Several instances behind a load balancer must share one store (Redis, see
[Rate-limit store](/backend/http-adapters#rate-limit-store)), or each allows the full limit.
Every check is one `increment` in the store, so answers sent to several instances at once
can't pass a limit, and a challenge token can be answered correctly only once anywhere. If the
store stops answering, each instance counts in its own memory until it is back (see
[Rate-limit store](/backend/http-adapters#rate-limit-store)).

A plugin that checks codes of its own (plugin-2fa's turn-on and turn-off codes) can use the
same limiter over the panel's store:

```typescript
import { ChallengeAttemptLimiter } from '@maxal_studio/kratosjs';

const attempts = new ChallengeAttemptLimiter(
	{ perUser: 5, windowSeconds: 900 },
	() => panel.getRateLimitStore(),
	'my-plugin',
);

const reservation = await attempts.reserve(attemptId, userId, 60_000);
if (!reservation.allowed) {
	// reason 'user': wait reservation.retryAfterMs; 'challenge': this token is used up
}
// ... check the code; on success:
await attempts.recordSuccess(attemptId, userId, 60_000); // false: already answered elsewhere
```

## Notes

- Register hooks and challenges **after** `panel.auth(...)` — both throw otherwise.
- Core ships none of these challenges itself; 2FA lives entirely in
  `@maxal_studio/kratosjs-plugin-2fa`.
- The challenge token is opaque to the frontend — never decode it for trust decisions.
