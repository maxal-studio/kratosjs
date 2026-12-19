# Authentication

Configure auth once on the panel with `.auth({...})`. Sessions use **HTTP-only cookies** (no localStorage); the access-token cookie is set by the server.

```ts
import { EmailAuthProvider } from '@maxal_studio/kratosjs';
import { User } from './entities/User';

adminPanel.auth({
	jwt: {
		secret: process.env.JWT_SECRET!, // ≥ 32 random chars; production refuses shorter or placeholders
		accessTokenExpiry: '15m',
		refreshTokenExpiry: '7d',
	},
	userEntity: User,
	providers: [new EmailAuthProvider()],
	// extendUser: user => ({ role: user.role }),   // expose extra columns to the client + req.user
	// userFields: { email: 'emailAddress' },        // map non-standard field names
});
```

## `userEntity` defaults

Login challenges (2FA codes) are rate-limited by core: 5 wrong answers per challenge token → `429 { code: 'challenge_locked' }` (sign in again); 10 per user in 15 minutes → `429 { code: 'too_many_attempts' }` + `Retry-After`; an expired/unknown token → `401 { code: 'challenge_expired' }`. A step lasts `ttlSeconds` (60–3600, default 300) — give set-up steps more. Tune with `auth({ challengeAttempts: { perChallenge, perUser, windowSeconds } })` (counted in `panel.http({ rateLimitStore })`, memory by default: several instances must share one store, e.g. Redis, or each allows the full limit). Answers are counted before they are checked (parallel guesses can't race the limit) and a correctly answered challenge token can't be reused, on any instance sharing the store. A plugin with codes of its own uses `new ChallengeAttemptLimiter(limits, () => panel.getRateLimitStore(), 'prefix')`: `await reserve(id, userKey, ttlMs)` → `{ allowed, reason: 'user' | 'challenge', retryAfterMs }`, then `await recordSuccess(id, userKey, ttlMs)` (false: answered elsewhere first). The challenge component gets the code as `errorCode` (`AuthChallengeProps`): on `challenge_expired`/`challenge_locked` show the error as a page error and focus "Back to sign in" instead of marking the field invalid.

Auth routes answer errors in the panel's shape, `{ message, code, requestId }`, plus `error` (a copy of `message`, kept until 5.0 — read `message` in new clients). Errors thrown from auth hooks/providers keep their message and status **only if they are `HttpError`s** (`throw new ForbiddenError('Account disabled')`); anything else is logged and answered `Sign-in failed` / `Authentication failed`.

With `userEntity` set, `EmailAuthProvider` gets sensible defaults: `validateCredentials` looks the user up and verifies the password (core uses `bcryptjs`; helpers `hashPassword` / `verifyPassword`), and `getUserById` is provided (it queries the entity's primary key; the token's id becomes a number only for numeric keys, so UUID/string/custom-typed keys work — no custom `getUserById` needed). Override any of them by passing your own to the provider or to `.auth()`.

## User shaping — one place

Providers return the **raw entity**. A single `serializeUser` shapes it for the client across every provider and endpoint. To expose extra columns without rewriting providers, use **`extendUser`** — it merges over the default serialized user and applies everywhere:

```ts
extendUser: user => ({ role: user.role, department: user.department }),
```

The full serialized user is encoded in the JWT. `role` is included only when present (core stays role-free; a permissions plugin adds it).

## Sign-in limits, account checks, ending sessions (v4)

```ts
panel.auth({
	jwt: { secret: process.env.JWT_SECRET!, accessTokenExpiry: '15m', refreshTokenExpiry: '2w' },
	userEntity: User,
	loginAttempts: { perIdentifier: 10, perIp: 100, windowSeconds: 900 }, // defaults; false = off
	canSignIn: user => user.active, // refused → 403 account_disabled (password and OAuth)
	userFields: { sessionVersion: 'tokenVersion' }, // integer column; enables revokeSessions
	oauthRedirectOrigins: ['https://app.example.com'], // besides same-site paths
});
await panel.revokeSessions(user.id); // after a password/role change: refresh tokens die
await panel.getAuthManager().renewSession(reply, req.authUser!); // keep THIS browser signed in (fresh cookies)
```

- Failed sign-ins past the limit answer `429 too_many_attempts` + `Retry-After`. Counts live in `panel.http({ rateLimitStore })` (memory by default; share one, e.g. Redis, across instances). Set `trustProxy` or all users share the proxy IP.
- Tokens use one derived key per type (access/refresh/challenge), HS256 only. Never sign or verify KratosJS tokens with `jsonwebtoken` + the raw secret: use `panel.getAuthManager().generateTokens(user)` / `getCurrentUser(token)`.
- Lifetimes: seconds or `'15m'`, `'12h'`, `'7d'`, `'2w'`, `'1y'`, `'90 days'`; an unknown unit throws at start. Exported helpers: `parseDuration()`, `assertStrongSecret()`.
- Secret: production `start()` fails on a JWT secret under 32 characters or an example placeholder. Need a key for your own encryption/signing? `panel.deriveKey(purpose)` (32 bytes, per purpose) — never reuse the raw secret.
- `/auth/me` answers 401 when `getUserById` returns null. Logout with `{ everywhere: true }` bumps the session version.

## OAuth

Add OAuth providers alongside email in the `providers` array. Each provider returns the raw user entity, which flows through the same `serializeUser` / `extendUser`. The callback runs the same pipeline as password sign-in (hooks, `canSignIn`, challenges): with 2FA the browser returns to `redirect_uri#kratos_challenge=<json>` and the login page finishes the code step. `redirect_uri` must be a same-site path, the server's own origin, or an `oauthRedirectOrigins` entry. GitHub links by verified email only.

## Cookie writes from other sites (CSRF)

A POST/PUT/PATCH/DELETE authenticated by the cookie answers `403 cross_site_request` when `Sec-Fetch-Site`/`Origin` says another site sent it. Same-origin admin/Views are unaffected; a separate front end must be in `panel.http({ cors: { origin: [...], credentials: true } })` or send `Authorization: Bearer`. Before sign-in `GET /meta` has branding only (no navigation).

## Refresh (important)

Refresh is **stateless**: the server verifies the refresh JWT's signature and re-issues tokens (no server-side session store — survives restarts, multi-instance-safe). Concurrency is handled on the **frontend** via a single-flight guard: when a burst of requests 401 together, the first performs one `/auth/refresh` and the rest await it.

The refresh cookie's `path` must match the auth mount (`${basePath}/auth/refresh`, default base `/kratosjs/api`) — the framework derives this automatically. **Do not hardcode `/auth/refresh`**, or the browser won't send the cookie and users get logged out ~15 min after login.

## Client

The React client picks up auth automatically — no client auth config. Login posts `{ provider: 'email', email, password }` to `${basePath}/auth/login`.
