# Authentication (5.0: sessions and guards)

Configure auth once with `panel.auth({...})`. A sign-in creates a **session**: an opaque random id in an HttpOnly cookie, the session row in the app's database. No token ever reaches JavaScript, so there is nothing to refresh: no `/auth/refresh`, no access/refresh JWTs (`jsonwebtoken` is not a dependency any more).

```ts
import { entityUsers } from '@maxal_studio/kratosjs';
import { User } from './entities/User';

panel.auth({
	secret: process.env.AUTH_SECRET!, // ≥ 32 random chars; [current, ...previous] to rotate
	users: { default: entityUsers({ entity: User }) },
	// guards default to { admin: sessionGuard({ users: 'default' }) }; methods to [password()]
});
```

- `secret`: every key (session ids, CSRF tokens, personal access tokens, signed media URLs, `panel.deriveKey`) derives from it. Production `start()` refuses one under 32 characters or an example placeholder (`change-me`, …); development only warns. `secret: [next, current]` rotates: new values use the first, values made with the others still verify. Changing the secret without keeping the old one signs everyone out.
- Production refuses `start()` without `panel.auth(...)`. A panel with no sign-in on purpose calls `panel.auth(false)` (`viewsOnly()` panels are exempt).
- Sessions live in the app's database: KratosJs adds its `kratos_*` tables (sessions, access tokens, identities, codes, counters) to the ORM it builds and creates them with its own migration on boot (needs `@mikro-orm/migrations`, or `updateSchema: true`). A restart or a second instance signs nobody out. `panel.orm(existingOrm)`: add `...authEntities('sql' | 'mongo')` to its entities. Apps that run their own migrations (`migrate: false, updateSchema: false`) list `authMigrations(dialect)` themselves; start then only checks the tables. Don't put `authEntities()` in a MikroORM CLI config that generates migrations by diff: the generated migration would create the tables a second time (use `dropTables: false` instead).
- `store: new MemoryAuthStore()` (from `@maxal_studio/kratosjs/testing`) is for tests: `start()` refuses it unless `NODE_ENV` is `development` or `test`.

## Users: `entityUsers`

```ts
users: {
	default: entityUsers({
		entity: User,
		fields: { email: 'emailAddress' },          // defaults: email, password, firstname, lastname, profileMediaImage, role
		canSignIn: user => user.active,             // checked at sign-in AND on every request (403 account_disabled)
		extendUser: user => ({ department: user.department }), // extra public fields, merged over the default user
		// serializeUser: (user, ctx) => ({ id: String(user.id), email: user.email }), // replace the shape entirely
		// findById: (id, ctx) => ctx.getEm().findOne(User, { id }),   // returns the raw entity
		// verifyPassword: (plain, hash) => myCheck(plain, hash),       // not bcrypt (no rehash then)
	}),
},
```

- The user is loaded, checked with `canSignIn` and serialized on **every request** (no user data in the cookie): deactivating a user, a role change or `revokeSessions` takes effect on the next request. `auth({ cacheMs })` caches per process (other instances may lag by that long).
- The public user (`/auth/me`, `req.authUser`, views' `auth.user`) is `{ id, email, name, avatarUrl }` + `extendUser`. `role` appears only when present (core is role-free; the permissions plugin adds it).
- Primary keys can be numbers, UUIDs or ObjectIds; no custom `findById` needed.
- Several kinds of users (admins and players) are several sources: `users: { admins: entityUsers({ entity: Admin }), players: entityUsers({ entity: Player }) }` plus named guards (below). A user is always `(userSource, id)`.
- `defineUserSource(ctx => ({ findById, canSignIn, serialize, idOf, ... }))` for users that are not an entity.

## Guards

```ts
import { sessionGuard, tokenGuard } from '@maxal_studio/kratosjs';

panel.auth({
	secret,
	users: { default: entityUsers({ entity: User }) },
	guards: {
		admin: sessionGuard({ users: 'default' }), // the panel guard (panelGuard: 'admin' by default)
		api: tokenGuard({ users: 'default', maxLifetime: '90d', maxPerUser: 20 }),
	},
});
```

- `sessionGuard({ users, idle = '2h', absolute = '12h', sameSite, cookie: { name, domain, secure, prefix } })`: cookie `kratos_<guard>_session` (`__Host-` + `Secure` in production and on https; `trustProxy` decides the protocol). `SameSite=Strict` for the panel guard, `Lax` for others. `domain` needs `prefix: false`.
- `tokenGuard({ users, prefix = 'kjs', maxLifetime = '90d', allowNoExpiry = false, maxPerUser = 20, grantable })`: personal access tokens `kjs_<id>_<secret>` sent as `Authorization: Bearer`. Only a keyed hash is stored.
- **The panel API (resources, `/meta`, media) accepts only the panel guard's session.** Tokens are for your own routes (`adminRoute(panel)` uses the panel guard too, unless the route's options name a `guard`). A request with an `Authorization: Bearer` header is checked against token guards only (no cookie fallback; an invalid token is 401); other schemes (`Basic` from a staging proxy) are ignored.

## Protecting your routes

```ts
panel.route('get', '/account', { auth: 'required' }, handler); // the panel guard
panel.route('post', '/api/scores', { guard: 'api', abilities: ['scores:write'] }, (req, reply) =>
	reply.json({ user: req.auth!.user.id, can: req.auth!.can('scores:read') }),
);
panel.route('get', '/either', { guard: ['admin', 'api'] }, handler);
panel.route('get', '/feed', { guard: 'api', auth: 'optional' }, handler);
```

- `guard` and `abilities` imply `auth: 'required'`. A missing ability is `403 missing_ability`; a session holds every ability. Middleware forms: `requireAuth(panel, 'api')`, `requireAuth(panel, { guard, abilities })`, `optionalAuth(panel, guard)`, `adminRoute(panel)` (base path + panel guard), `viewAuth(panel, { guard })` (pages).
- `req.auth` = `{ guard, userSource, user, session?, token?, can(ability) }`; `req.authUser` is `req.auth.user`.

## Personal access tokens

```ts
const created = await panel.auth().tokens.create({
	guard: 'api', // optional when there is one token guard
	user: { id: user.id }, // or `req` (the request's user; a token-authenticated req can grant only its own abilities)
	name: 'CI',
	abilities: ['scores:write'], // default []; '*' only explicitly
	expiresIn: '30d', // required unless allowNoExpiry
});
created.plainText; // shown once
await panel.auth().tokens.list({ id: user.id }); // never the secrets
await panel.auth().tokens.revoke(tokenId, { id: user.id }); // with a user: only if it is theirs
```

Capped per user (`maxPerUser`) and rate limited (10 creations an hour per user). `tokens.create({ req })` needs a recent sign-in or confirmation (step-up, below): a token request is never fresh, so a token can't mint a token unless you set `auth({ freshAuth: { require: { 'tokens.create': false } } })`. With `user` instead of `req` (your own code) there is no check.

## Sign-in methods

- Default `[password()]`, named `'password'` (the 4.x name `'email'` still works). `POST ${basePath}/auth/login` `{ provider: 'password', email, password }`.
- `password({ cost = 12, limits, guards, validateCredentials })`: bcrypt cost 12; a lower-cost hash is rehashed on a good sign-in; passwords over 72 bytes are refused (`hashPassword` throws on them too); the email is matched case-insensitively; an unknown email costs as long as a wrong password. Failed attempts are limited per email (10) and per IP (100) per 15 min in the auth store's counters (database: shared by instances, survive restarts) → `429 too_many_attempts` + `Retry-After`. Tune with `auth({ loginAttempts: { perIdentifier, perIp, windowSeconds } | false })`. Set `trustProxy` or every user shares the proxy's IP.
- Store passwords with `hashPassword(plain)` (cost 12) / check with `verifyPassword(plain, hash)`; don't add `bcrypt`.
- Your own method: `defineSignInMethod({ name, button: { label, type: 'credentials', fields: ['email', 'pin'] }, authenticate({ credentials, req, users, counters, store, keys, factors }) })` returns the raw user or null; throw `SignInRefusal`/`HttpError` to refuse. Core then runs `canSignIn`, the hooks, every challenge and creates the session. Pass it in `auth({ methods: [password(), pin] })`. The admin login page renders `button.fields`.
- **Email codes**: `emailCode({ send: ({ to, code, purpose }) => mailer.send(...) })` (6 digits, 10 min, 5 tries per code; limits per address/IP in `kratos_auth_counters`). `POST /auth/email-code { email }` (always `sent`), then `POST /auth/login { provider: 'emailCode', email, code }`. `onNewUser(email, ctx)` to sign up. `send` runs after the answer. It is also a step-up confirm method.
- **Password reset**: `passwordReset({ send })` (not a sign-in button; a "Forgot your password?" link). `send` gets `{ kind: 'password_reset' | 'password_changed' | 'email_change' | 'email_changed', to, token?, ... }`; build the link `…/admin/login?reset_token=<token>&email=<to>`. `POST /auth/password-reset { email }`, `POST /auth/password-reset/confirm { email, token, password }` (revokes every session and token). Email change (signed in, fresh): `POST /auth/email-change { email }` mails the new address, `POST /auth/email-change/confirm { email, token }`.
- **OAuth**: `oauth.github({ clientId, clientSecret, onNewIdentity? })`, `oauth.google({ clientId, clientSecret, link: 'never' | 'verifiedEmail', hostedDomain?, isPrivileged?, allowPrivileged? })`. Users are found by the provider's account id in `kratos_identities`, never by email (except Google `verifiedEmail`: only a `gmail.com` address or the Workspace `hd` domain's own, never on the panel guard or for 2FA/privileged users). Unlinked account → `onNewIdentity(profile, { guard, users, req })` (create a NEW user or null; never return an existing user found by `profile.email`). Register the callback `<origin><basePath>/auth/oauth/<name>/callback` and pass it as `redirectUri` in production (otherwise it is built from the `Host` header; start warns). Start with `POST /auth/oauth/<name>/start { redirect }` → `{ url }` (the admin client does it); callback errors come back as `?kratos_auth_error=<code>`. Linking while signed in: `POST /auth/identities/<name>/link` (fresh), `/unlink` (fresh; `409 last_sign_in_method` when it is the user's only way to sign in), `GET /auth/identities`. Provider requests time out after `timeout` (`'10s'`). Redirects to other origins need `auth({ oauthRedirectOrigins })`. Tests pass a `fetch` stub (no network). `GitHubAuthProvider` (4.x, email matching) throws.

## Challenges (two-factor)

`panel.registerAuthChallenge({ type, isRequired(user, ctx), verify(user, payload, ctx), getChallengeData?, ttlSeconds? })` (contract unchanged from 4.x). Every method runs every challenge that `isRequired`. The sign-in answers `{ status: 'challenge', challenge: { type, data }, csrfToken }`; the pending sign-in is a `pending` session row with its own short-lived HttpOnly cookie (never authenticates). `POST /auth/challenge { type, payload }` with that `csrfToken` answers the next step or `{ status: 'authenticated', user, csrfToken }`. Limits: 5 wrong answers per pending sign-in → `429 challenge_locked` (sign in again); 10 per user in 15 min → `429 too_many_attempts`; expired → `401 challenge_expired`. A step lasts `ttlSeconds` (60–3600, default 300). Tune with `auth({ challengeAttempts: { perChallenge, perUser, windowSeconds } })`. `verify` may answer `{ passed, confirms }` instead of a boolean: a step of a confirm method's factor (its `challengeTypes`) stamps that method fresh on the new session; `confirms: 'recovery'` stamps that name instead (a recovery code signs in but is not a fresh `totp`), `false` nothing; the name of another confirm method is not stamped (5.0). A plugin with codes of its own counts in the auth store: `new ChallengeAttemptLimiter(limits, () => panel.auth().getStore().counters, 'prefix')`.

## Step-up (fresh auth)

Sensitive routes need a recent proof: `panel.route('post', '/payouts', { auth: 'required', freshAuth: { within: '5m', methods?: ['totp'] } }, h)`, `requireFreshAuth(panel, opts)` middleware, `Action.make('wipe').requireFreshAuth({ within: '10m' })`, or `await panel.auth().assertFreshAuth(req, 'my.operation')` in your code. Otherwise `403 fresh_auth_required` with `details: { methods: [{ name, challengeType?, label?, redirect? }], within }`; the admin client shows a confirm dialog and retries. Confirm: `GET /auth/confirm`, `POST /auth/confirm/start { method }` (emailCode sends a code), `POST /auth/confirm { method, payload: { password } | { code } }` → `{ status: 'confirmed', csrfToken }` (new session id). Built-in methods `password`, `emailCode`, and `google` for users with a Google identity (`redirect: true`: `POST /auth/confirm/start { method: 'google', redirect: '/admin/…' }` → `{ status: 'redirect', url }`, a re-login with `prompt=login&max_age=0` checked by `auth_time`; comes back with `?kratos_auth=confirmed`; `POST /auth/confirm` answers 400 `confirm_use_start`). GitHub is not a confirm method: GitHub-only users need `emailCode()` or get `enrolment_required`. Plugins add `totp` via `panel.registerConfirmMethod({ name, label?, challengeTypes?, isAvailable, verify, start?, redirect? })`; a `verify` that throws counts as a failure. Default list (`DEFAULT_FRESH_AUTH_ACTIONS`): `tokens.create`, `identities.link`, `identities.unlink`, `password.change`, `email.change`, `oauth.authorize`, `2fa.*`, `permissions.save`; tune with `auth({ freshAuth: { within, require: { name: false | { within, methods } } } })`. Wrong answers count per user per factor with sign-in (10 per 15 min, `auth({ factorAttempts })`; each attempt is counted atomically before it is checked, so parallel guesses never get more); a password sign-in for an unknown email spends a budget of its own, so it answers like a real account. Tokens and `actingAs()` sessions are never fresh: use `client.login()` in tests of such routes. A sign-in counts as fresh by default (its method and each challenge's factor: `password`, `totp`); `auth({ freshAuth: { signInCounts: ['password'] } })` (5.1) keeps a TOTP sign-in step from counting as a `totp` step-up, `signInCounts: false` makes every fresh-auth operation ask after sign-in (then tests confirm with `POST /auth/confirm` after `client.login()`). Recommended when 2FA guards sensitive operations: a stolen password plus one observed code otherwise passes `methods: ['totp']` checks for `within` after sign-in.

## Hooks and events

- `panel.registerAuthHook({ beforeAuthenticate(ctx), afterAuthenticate(user, ctx), beforeIssueTokens(user, ctx), afterIssueTokens(user, session, ctx), onLoginSuccess, onLoginFailure(error, ctx), beforeLogout, afterLogout })`, after `panel.auth()`. `ctx` = `{ provider, guard, userSource, req, credentials?, getEm }`; `session` = `{ guard, userSource, expiresAt, absoluteExpiresAt }`. Throw an `HttpError` to refuse with its status and message; other errors become a generic `Sign-in failed`.
- `panel.auth().on(event, fn)` (returns an unsubscribe function): `signed_in`, `sign_in_failed` (`reason`, `step`), `signed_out`, `challenge_passed`, `challenge_failed`, `session_revoked`, `token_created`, `token_revoked`, `identity_linked`, `identity_unlinked`, `fresh_auth_passed`, `fresh_auth_failed`, `password_reset_requested`, `password_reset_failed`, `password_reset_completed`, `email_change_requested`, `email_changed`, `oauth_authorized`, `oauth_denied`, `oauth_grant_revoked`. Ids only, never a password, code, token or session id. A throwing listener is logged, never fails the request. Prefer events for audit logs.

## Ending sessions

```ts
await panel.auth().revokeSessions({ id: user.id }); // every session + token + connected app (next request)
await panel.auth().revokeSessions({ id: user.id }, { tokens: false }); // sessions only
await panel.auth().revokeSessions({ users: 'players', id }); // another user source
await panel.auth().revokeOtherSessions(req); // "sign out my other devices": all but this request's session (5.0)
await panel.auth().revokeOtherSessions(req, { tokens: true }); // ... and every personal access token
await panel.auth().rotateSession(req, reply); // after a privilege change of the user themself: new id, returns the new CSRF token
await panel.auth().listSessions({ id: user.id }); // "where you're signed in" (no ids)
await panel.auth().forgetUser({ id }); // a user your own code deleted (resource deletes do it already)
```

`POST /auth/logout { everywhere: true }` ends every session of the user. `userFields.sessionVersion` (4.x) throws: drop it.

## CSRF

Every write authenticated by a session cookie needs the Origin check (a write with neither `Origin` nor `Sec-Fetch-Site` is refused) and the session-bound token in `X-Kratos-CSRF` (or a `_csrf` form field): `403 cross_site_request`, `419 csrf_mismatch`. The token comes from `/auth/login`, `/auth/challenge`, `/auth/me`, `GET /auth/csrf` (before sign-in: one bound to an HttpOnly `kratos_flow` cookie, needed by `/auth/login` itself) or the views' shared prop `csrfToken`. No cookie the page can read holds it (4.x's `kratosjs_csrf` cookie and `csrf` prop are gone). The admin client and the views router send it; a plugin client uses `authenticatedFetch` from `@maxal_studio/kratosjs-react`. Bearer-token requests need no CSRF token. Never mint tokens yourself.

## Routes (`${basePath}/auth`)

`GET /providers` (buttons), `GET /csrf` → `{ csrfToken, pendingCsrfToken?, pendingChallenge? }`, `POST /login` → `authenticated` | `challenge`, `POST /challenge`, `GET /me` → `{ user, csrfToken }` (401 with `details.csrfToken` when signed out), `POST /logout { everywhere? }`, plus the email-code, password-reset, email-change, confirm, oauth and identities routes above. `guard` (body or query) picks another session guard (default the panel guard). Errors are `{ message, code, requestId }` (+ `error`, a copy of `message`).

## Keys for your own data

`panel.deriveKey(purpose)` → 32 bytes, `HMAC-SHA256(secret, "kratosjs:key:<purpose>")`, byte-identical to 4.x for the same secret (a 4.x app passing its old `JWT_SECRET` value as `secret` keeps every derived key). `panel.deriveKeys(purpose)` adds the previous secrets' keys (to read old data). Never use the raw secret.

## Testing

```ts
import { createTestClient, memoryUsers, MemoryAuthStore } from '@maxal_studio/kratosjs/testing';

await panel.start(0);
const client = createTestClient(panel); // cookie jar, Origin, CSRF token on writes (refetched once on 419)
await client.login({ email: 'ada@example.com', password: 'secret' }); // provider defaults to 'password'
await client.actingAs({ id: 1 }); // a session without password or challenges
const api = client.withToken(created.plainText); // Authorization: Bearer
const res = await client.post('/users/list', { page: 1 }); // relative to basePath; { root: true } for app routes
```

Without a database: `panel.auth({ secret, store: new MemoryAuthStore(), users: { default: memoryUsers([{ id: 1, email: 'ada@example.com', password: 'secret' }]) } })` (`NODE_ENV=test`).

## Upgrading from 4.x

The 4.x shape (`jwt: { secret }`, `userEntity`, `userFields`, `serializeUser`, `extendUser`, `canSignIn`, `getUserById`, `providers: [new EmailAuthProvider()]`) still works through a shim with one-time warnings; token expiries are ignored. `GitHubAuthProvider` (→ `oauth.github()`; copy stored GitHub ids into `kratos_identities`) and `userFields.sessionVersion` throw. Every user signs in once after the upgrade. `panel.getAuthManager()` is gone: use `panel.auth()` (`revokeSessions`, `rotateSession`, `tokens`, `on`).
