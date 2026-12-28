# Module: auth (`src/auth/`)

## Purpose

Sign-in for the admin API, `panel.route()` routes and views, modelled on Laravel Sanctum (5.0;
4.x had stateless JWTs). **Guards** decide how a request proves who it is: a `sessionGuard`
keeps an opaque session id in an HttpOnly cookie, a `tokenGuard` takes personal access tokens
(`Authorization: Bearer kjs_…`). **User sources** say where users come from
(`entityUsers({ entity })`, or your own). **Sign-in methods** check credentials (`password()`, or
`defineSignInMethod()`). Sessions, tokens and auth counters live in an **auth store**
(`docs/modules/auth-store.md`: the app's database by default, `MemoryAuthStore` in tests). The
design is section 3 of `docs/plans/2026-12-21-issues-plan.md`.

## Files

- `shim.ts` — `AuthConfig` and `resolveAuthConfig`: the 5.0 config, plus the 4.x keys mapped
  with one-time warnings (table at the top of the file). `GitHubAuthProvider` and
  `userFields.sessionVersion` throw with a pointer to the migration guide.
- `AuthService.ts` — the runtime (`panel.auth()` returns it): request authentication,
  sessions (create, touch, rotate, revoke), pending sign-ins and challenges, tokens, CSRF,
  events, hooks. Exports `ROTATION_GRACE_MS` (10 s) and `LEGACY_COOKIES`.
- `guards.ts` — `sessionGuard()`, `tokenGuard()`, `resolveGuard()` (defaults, validation).
- `users.ts` — `UserSource`/`BoundUserSource`, `entityUsers()`, `memoryUsers()` (testing
  subpath only), `defineUserSource()`, `resolveUserFields`, `composeSerializer`.
- `signin/password.ts` — `password()`: bcrypt cost 12, rehash of lower-cost hashes, > 72 bytes
  refused, dummy hash for unknown emails, lazy password populate, case-insensitive email, login
  counters before the check.
- `methods.ts` — `defineSignInMethod()`, `SignInRefusal`, `SignInMethodContext` (`store`, `keys`,
  `factors`: the `FactorBudget`).
- `signin/emailCode.ts` — `emailCode()` (#1): code request, sign-in, and the `emailCode` confirm
  method. Internals behind `Symbol.for('kratosjs.emailCodeMethod')` (`emailCodeInternals()`).
- `signin/passwordReset.ts` — `passwordReset()`: reset request/confirm, email change
  request/confirm (`passwordResetInternals()`); not a sign-in method (`authenticate` refuses).
- `signin/oauth/` (#3, #16) — `index.ts` `oauth.github()`/`oauth.google()` (`oauthInternals()`,
  `OAUTH_USER` symbol the callback signs in with), `providers.ts` (`githubSpec`, `googleSpec`,
  `OAuthProfile`; `spec.reauthenticates`: Google yes, GitHub no), `jwks.ts` (`JwksCache`,
  `verifyIdToken`: RS256 pinned, kid required, refetch an unknown kid at most once a minute, never
  twice in one call when the cache had expired), `pkce.ts` (`createPkce`, `sameValue`, `OAuthError`).
- `oauthFlows.ts` — `OAuthFlows`: flow rows, `kratos_oauth_flow` cookie, callback (signin, link,
  confirm), redirect checks (`oauthRedirectOrigins`), unlink, `confirmMethod(oauth)` (the OAuth
  confirm method of a provider that re-authenticates).
- `codes.ts` — `CodeCounters` (send/failure limits per address and IP), `codeKeys` (keyed HMACs of
  address and code), `normalizeAddress`, `afterResponse` (mail after the answer).
- `freshAuth.ts` (#8, #38) — `requireFreshAuth()`, `ConfirmMethod`, `FreshAuthConfig`,
  `DEFAULT_FRESH_AUTH_ACTIONS`, `NOT_A_CONFIRMATION` (`acting_as`).
- `routes.ts` — the `/auth/*` routes; `sendAuthError`.
- `csrf.ts` — header/field names, `FlowCsrf` (pre-session token bound to the HttpOnly
  `kratos_flow` cookie), `isSecureRequest`.
- `keys.ts` — `AuthKeys` (`deriveKey`, MACs over every secret, newest first), `assertStrongSecret`.
- `events.ts` — `AuthEvents`, `AuthEventMap`, `isEnrolmentChallenge`.
- `middleware.ts` — `authStep(panel, { guard, mode, abilities, failClosed })`, `guardList`.
- `legacy.ts` — the deprecated 4.x provider classes, read only by the shim.
- `ChallengeAttemptLimiter.ts`, `duration.ts` (`parseDuration`), `password.ts`
  (`hashPassword` cost 12, throws over 72 bytes; `verifyPassword`), `serializeUser.ts`,
  `normalizeRole.ts`, `formatUserDisplayName.ts`, `types.ts`.
- `store/` — see `docs/modules/auth-store.md`.
- Wiring outside the folder: `Panel.auth()`/`start()`/`stop()` (`src/Panel.ts`), the pipeline
  auth step and auth routes (`src/http/pipeline.ts`), `requireAuth`/`optionalAuth`/`adminRoute`
  (`src/http/routeMiddleware.ts`), `viewAuth`/`csrfProtection` (`src/views/middleware.ts`), the
  form-route CSRF step (`src/views/pipeline.ts`), shared view props (`src/views/ViewService.ts`),
  `hasAuthCredentials` (`src/http/credentials.ts`), `routeRateLimit` `by: 'user'`, the CRUD
  delete path (`forgetEntityUsers`), the test client and the contract suite's auth section
  (`src/http/testing/testClient.ts`, `authContract.ts`).

## Config

```ts
panel.auth({
	secret: process.env.AUTH_SECRET!, // or [current, ...previous] to rotate; ≥ 32 chars in production
	users: { default: entityUsers({ entity: User }) }, // fields, serializeUser, extendUser, canSignIn, findById…
	guards: { admin: sessionGuard({ users: 'default' }), api: tokenGuard({ users: 'default' }) }, // default: { admin: sessionGuard }
	panelGuard: 'admin', // the session guard of the admin API (default 'admin')
	methods: [password()], // default [password()]
	store, // default: the MikroORM store in the app's database (registerAuthStore)
	cacheMs: 0, // cache a valid session for this long (default 0: every request reads the store)
	loginAttempts: { perIdentifier, perIp, windowSeconds } | false, // password() limits
	challengeAttempts: { perChallenge, perUser, windowSeconds },
	factorAttempts: { max: 10, windowSeconds: 900 }, // per user per factor: password, confirm, challenge
	freshAuth: { within: '5m', require: { 'tokens.create': false } }, // the default fresh-auth list
	oauthRedirectOrigins: ['https://app.example.com'], // OAuth redirects outside this site
	oauthServer: oauthServer({ ... }), // the owner's native apps sign in here: docs/modules/oauth-server.md
});
panel.auth(false); // no sign-in on purpose (production start() otherwise refuses an open admin API)
const auth = panel.auth(); // the AuthService
```

- `sessionGuard({ users, idle = '2h', absolute = '12h', cookie: { name, domain, secure, prefix }, sameSite })`:
  cookie `kratos_<guard>_session` (`__Host-` + `Secure` when secure: `cookie.secure ?? NODE_ENV ===
'production' || https`), `Path=/`, HttpOnly, SameSite strict for the panel guard, lax otherwise.
  The pending sign-in cookie is `<cookie>_pending`.
- `tokenGuard({ users, prefix, maxLifetime = '90d', allowNoExpiry, maxPerUser = 20, grantable })`: tokens
  `kjs_<20 base62 id>_<40 base62 secret>`; the store keeps `HMAC(deriveKey('auth:tokens'),
secret)`; abilities default to none, `'*'` only when given; creation limited to 10/hour per user.
- Several user sources need explicit guards; the same user id in two sources are two users.

## Request rules

- **Credential precedence.** An `Authorization: Bearer` header means token guards only: a valid
  cookie never rescues a bad or unaccepted token, and a bearer the route's guards cannot read
  answers 401 even on `auth: 'optional'` routes. Another scheme (`Basic`, which a browser repeats
  on every request behind a password-protected proxy) is not a token and changes nothing
  (`isBearer()` in AuthService.ts; the form-route CSRF step skips bearer requests the same way).
- **`__Host-` cookies are cleared with `Secure`** (`serializeClearCookie`): a browser ignores a
  Set-Cookie of a `__Host-`/`__Secure-` name without it, the clearing one too. The test client's
  jar refuses such lines like a browser, so a test catches a cookie that would not clear.
- Two session guards may not share a cookie (or one guard's `<name>_pending`): `auth()` throws.
- **The panel API takes only the `panelGuard`** (session). Tokens never reach it.
- **Routes:** `panel.route(method, path, { auth, guard, abilities }, handler)`; `guard` or
  `abilities` alone mean `auth: 'required'`; the default guard is the panel guard. Missing
  ability → 403 `missing_ability`. `requireAuth(panel, { guard })`, `optionalAuth(panel, { guard })`,
  `adminRoute(panel, { auth, abilities })`, `viewAuth(panel, { guard, onAuthFailure })`.
- **`req.auth`** = `{ guard, userSource, user, session? | token? }`; `req.authUser` is
  `req.auth.user` (the serialized user, read from the user source on every request unless
  `cacheMs`). `RequestContext.auth` carries it too.
- **Session lifecycle.** Idle and absolute expiry with 5 s skew; the row is touched (lastSeenAt)
  only when not just rotated; sign-in and a finished challenge create a session under a **new
  id** (the browser's earlier session of that guard is deleted); `rotateSession` keeps the old id
  valid for 10 s. `canSignIn` and the user lookup run on every request: a disabled or deleted
  user is signed out on the next request.
- **CSRF (session-bound).** Every unsafe cookie request needs `X-Kratos-CSRF` (or a `_csrf`
  field on a `{ body: 'form' }` route) = `HMAC(deriveKey('auth:csrf'), "session\0<guard>\0<id>")`,
  plus `Origin` or `Sec-Fetch-Site` from this site or a trusted origin (CORS with credentials).
  Missing/foreign origin → 403 `cross_site_request`; wrong token → 419 `csrf_mismatch`. There is
  no readable CSRF cookie. Signed out, the token is bound to the HttpOnly `kratos_flow` cookie
  (login CSRF; `GET /auth/csrf`). Bearer requests need no token.
- `hasAuthCredentials(headers, spec)` (adapters' `requiresCredentials` routes) checks only the
  cookies/bearer the route's guards accept (`panel.credentialSpec(guards)`).
- **Old cookies.** `kratosjs_access_token` / `kratosjs_refresh_token` are ignored and cleared on
  the first answer that runs auth.
- **Production refusals at `start()`:** no `panel.auth()` without `panel.auth(false)` (views-only
  panels excepted); `MemoryAuthStore` unless `NODE_ENV` is `development` or `test`. A warning
  (not a refusal) for every OAuth method without `redirectUri`: its callback URL is then built
  from each request's `Host` header.

## Routes (under `${basePath}/auth`, JSON only)

| Route                                                                                                | Answer                                                                                                                                              |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /providers`                                                                                     | `{ providers: AuthButtonConfig[] }` (methods of the guard)                                                                                          |
| `GET /csrf`                                                                                          | `{ csrfToken, pendingCsrfToken? }` (session or flow token; the pending sign-in's token when one exists)                                             |
| `POST /login` `{ provider \| method, ...creds }`                                                     | needs the pre-session token; `{ status: 'authenticated', user, csrfToken }` or `{ status: 'challenge', challenge: { type, data? }, csrfToken }`     |
| `POST /challenge` `{ type, payload }`                                                                | needs the pending token; next challenge or authenticated; 401 `verification_failed`/`challenge_expired`, 429 `challenge_locked`/`too_many_attempts` |
| `GET /me`                                                                                            | `{ user, csrfToken }`, or 401 with `details.csrfToken`                                                                                              |
| `POST /logout` `{ everywhere? }`                                                                     | deletes the session (every session of the user with `everywhere`)                                                                                   |
| `POST /email-code` `{ email }`                                                                       | login CSRF; `{ status: 'sent' }` always (with `emailCode()`)                                                                                        |
| `POST /password-reset` `{ email }`, `/password-reset/confirm` `{ email, token, password }`           | login CSRF; `sent` always / `reset` (revokes every session and token of the user)                                                                   |
| `POST /email-change` `{ email }`, `/email-change/confirm` `{ email, token }`                         | session + fresh `email.change` / session; confirm rotates the session                                                                               |
| `GET /confirm`, `POST /confirm/start` `{ method, redirect? }`, `POST /confirm` `{ method, payload }` | step-up; `{ status: 'confirmed', method, csrfToken }` (rotates the session); an OAuth method's start answers `{ status: 'redirect', url }`          |
| `POST /oauth/:provider/start` `{ redirect }`                                                         | login CSRF; `{ url }`, sets the flow cookie                                                                                                         |
| `GET /oauth/:provider/callback`                                                                      | always a 302: `redirect`, `?kratos_auth=challenge\|linked\|confirmed` or `?kratos_auth_error=<code>`                                                |
| `GET /identities`, `POST /identities/:provider/link` `{ redirect }`, `/unlink`                       | session; link and unlink need fresh `identities.link`/`identities.unlink`                                                                           |

`?guard=` (or `guard` in the body) picks a session guard (default: the panel guard). There is no
`/refresh`. `GET /csrf` also answers `pendingChallenge: { type }` with `pendingCsrfToken`.

## Sign-in pipeline and extension points

- `signIn`: method lookup (name or alias; `password()` answers `'password'` and `'email'`) →
  `beforeAuthenticate` hooks → `method.authenticate(ctx)` (returns the raw entity or null;
  throw `SignInRefusal`/`HttpError` for a typed answer; any other error is a 401 "Sign-in failed")
  → `canSignIn` → serialize → `afterAuthenticate` hooks (their changes to the user are kept,
  also across challenges) → challenges → `beforeIssueTokens` → session → `afterIssueTokens(user,
{ guard, userSource, expiresAt, absoluteExpiresAt }, ctx)` → `onLoginSuccess`. `onLoginFailure`
  runs on every failure. Hooks run in registration order.
- **Challenges** (`registerAuthChallenge`, the `AuthChallengeProvider` contract is unchanged):
  required challenges are collected in registration order into a **pending session row**
  (`stage: 'pending'`, own HttpOnly cookie, lifetime = the step's `ttlSeconds`, 60–3600, default
  300). Attempts are counted per pending row and per user (`ChallengeAttemptLimiter` over
  `store.counters`); a right answer is accepted once; `canSignIn` is checked again.
- **Events** (`panel.auth().on(name, fn)`, ids only, never secrets): `signed_in`,
  `sign_in_failed { reason, step, method, userId?, challengeType? }`, `signed_out`,
  `challenge_passed`/`challenge_failed { type, userId, enrolment }` (`enrolment` from
  `isEnrolmentChallenge`: types ending in enrol/enroll/setup, Gamnoid #49), `session_revoked`,
  `token_created`, `token_revoked`; G2: `identity_linked`/`identity_unlinked { provider }`,
  `fresh_auth_passed`/`fresh_auth_failed { method, reason }`, `password_reset_requested`,
  `password_reset_failed { reason }`, `password_reset_completed`, `email_change_requested`,
  `email_changed` (snake_case like the G1b events, not the plan's dotted names).
- **Service API:** `revokeSessions({ users, id }, { tokens })`, `revokeOtherSessions(req, { tokens? })`
  (W7: every session of the request's user, all guards and stages, but the one whose id hash
  the request presented, `deleteForUser(…, { exceptIdHash })`; tokens only with `tokens: true`;
  401 `missing_credentials` without a session, 409 `session_rotated` for an id in its rotation
  grace; the current session's own rotated predecessor (its old id, in grace) ends too; drops
  the user's cache entries, emits `session_revoked`; no CSRF or fresh-auth check of its own: the
  calling route has them), `forgetUser(user)` (also called
  when a resource deletes an entity of an `entityUsers` source), `rotateSession(req, reply)`,
  `listSessions(user)`, `tokens.create({ guard, user, name, abilities, expiresIn })` /
  `tokens.list(user)` / `tokens.revoke(id, user?)`, `deriveKey(purpose)` / `deriveKeys(purpose)`,
  `getStore()`, `createSessionFor(guard, userId)` (test client `actingAs`; outside a request, so user sources
  get a fork from `OrmManager.getContextEm()`, never the global EntityManager that
  `allowGlobalContext: false` refuses), `assertFreshAuth(req,
options | name)`, `isFresh`, `registerConfirmMethod`, `listConfirmMethods`, `startConfirm`,
  `confirm`. `forgetUser` is one `store.deleteUser()` (one transaction on SQL).
- **Fresh auth (#8, #38).** `session.confirmations` maps a method name to when it was last
  proved: sign-in stamps the method and every confirm method whose `challengeTypes` include a
  passed challenge, unless the challenge's `verify` answered a `ChallengeVerdict` `{ passed,
confirms }` (W7: `confirms: 'recovery'` stamps that name instead, `false` stamps nothing; a name of
  another registered confirm method (`password`, `emailCode`) is not stamped, only the step's own
  method or a name that is no confirm method;
  kept per pending row in `data.stamps`; an object is judged by `passed`, never by being truthy;
  `acting_as` is never stamped). The 2FA plugin answers `{ passed: true, confirms:
'recovery' }` for a recovery code (E3; taken as recommended, owner to confirm); `POST /auth/confirm` stamps one and rotates the session. `acting_as` never
  counts; a token request is never fresh (403 `fresh_auth_required`, `details.reason: 'token'`).
  Required by `panel.route(…, { freshAuth })`, `requireFreshAuth(panel, opts)`,
  `Action.requireFreshAuth()` (checked in `CrudController.handleAction` for every action of that
  name, and in `handleExport` for the export action it runs), `tokens.create({ req })`
  and the names in `DEFAULT_FRESH_AUTH_ACTIONS` (plugins call `assertFreshAuth(req, '2fa.disable')`).
  Confirm methods: `password` (guard has `password()`), `emailCode`, the OAuth methods whose
  provider re-authenticates (Google, named like the method), then registered ones. A method's
  `verify` that throws counts as a wrong answer (the budget is spent; an `HttpError` keeps its
  answer, anything else is a 401 `verification_failed`); a sign-in challenge of a confirm
  method's factor that throws spends the budget too.
- **What a sign-in counts as (5.1, Gamnoid E0).** `auth({ freshAuth: { signInCounts } })`: `true` (default, 5.0 behaviour) stamps the sign-in method and the challenges' factors at `createdAt`; `false` stamps nothing; a list keeps only those names (`AuthService.signInStamps`). Checked in the constructor (anything else throws). Every later confirmation (`stampFreshAuth`, `confirmSessionByRedirect`) is stamped with `confirmationTime(row)` = `max(now, createdAt + 1)`, so a stamp newer than `createdAt` always comes from `POST /auth/confirm` or a redirect confirm: the 2FA plugin relies on it to take a code twice only after a confirmation. Default unchanged because flipping it breaks apps' tests that sign in with `client.login()` and call a fresh-auth route (a 6.0 candidate). Test: `test/freshAuthSignInCounts.test.ts`.
- **OAuth confirm (wave 6).** `ConfirmMethod.redirect: true` (and `label`): `POST /auth/confirm`
  refuses it (400 `confirm_use_start`, no budget spent); `POST /auth/confirm/start { method:
'google', redirect? }` checks the budget (429) and starts a flow with intent `confirm`, bound
  to the session (`initiator`), whose authorize URL adds `prompt=login&max_age=0`
  (`ConfirmMethodContext.reply` sets the flow cookie). The callback checks the initiator as for
  a link, then: the subject must be an identity of that user (`confirm_identity_mismatch`), and
  the ID token's `auth_time` must be after the flow's creation (60 s skew) and not in the
  future (`reauthentication_required`); both spend the method's factor budget. On success it
  stamps `confirmations[<method>]` and rotates the initiator row like `POST /auth/confirm`
  (`confirmSessionByRedirect`: the provider's redirect does not carry the SameSite=Strict
  session cookie, so the row is found by the flow's `initiator` hash; the new id's cookie is set
  on the callback's 302, the old id stays unconfirmed for its 10 s grace, so a copy of it is
  never made fresh; review fix), and redirects with `?kratos_auth=confirmed`. Available to users with an identity of that provider.
  GitHub is not one (no re-login parameter): a GitHub-only user without `emailCode()` still gets
  `enrolment_required`. The admin's confirm dialog shows a redirect method as a button that
  goes to the provider and comes back to the page.
- **Factor budget.** `factor:<method>:<source>:<id>` on `store.counters`, max 10 per 900 s.
  `reserve` (W7, security) counts the attempt with one atomic `counters.increment` **before** the
  check (count > max → 429), so of parallel guesses at most `max` are checked; a wrong answer
  needs nothing more, `succeeded` resets, `release` (a `decrement`) gives back an attempt that was
  not checked (a disabled account in a challenge). `blocked` (read only) and `failed` stay for
  plugins but race (`blocked` then `failed` lets every parallel guess through): the 2FA and
  profile plugins use `reserve` since E3. The MikroORM store reads the count back after its
  `hits = hits + 1`, so in a burst it may see a later count and refuse a little early (never late).
  Core uses `reserve` in password sign-in, `POST /auth/confirm`, sign-in challenges of a confirm
  method's factor and the OAuth confirm callback; `startConfirm` of a redirect method only reads
  `blocked`. Shared
  by password sign-in (only when `loginAttempts` is on), `/auth/confirm`, and sign-in challenges
  of a confirm method's `challengeTypes`. Password sign-in with an unknown email spends a budget
  of its own (`factor:password:<source>:unknown:<sha256(source\0email)>`), so with
  `loginAttempts.perIdentifier` above `factorAttempts.max` the 429 comes after as many tries for
  an unknown address as for an account (no account enumeration; wave 6).
- **OAuth.** Flow row (stage `flow`, 10 min, data `{ provider, state, nonce, verifier, intent,
redirect, redirectUri, initiator? }`), raw id in the HttpOnly Lax `kratos_oauth_flow` cookie,
  deleted on the callback (single use; one flow per browser). Sign-in: identity by
  `(source, provider, subject)`; else `link: 'verifiedEmail'` (Google, OIDC, verified and
  `emailAuthoritative`: a `gmail.com` address or the `hd` domain's own; not the panel guard, not
  privileged) or `onNewIdentity`; then `signIn()` with `OAUTH_USER` credentials (hooks,
  `canSignIn`, challenges). Link: the initiator session must still be the browser's (the guard
  cookie is compared when the browser sends it; a SameSite=Strict cookie is not sent on the
  provider's redirect, and the HttpOnly flow cookie plus the live initiator row are the proof).
  Redirect targets: a same-origin path as the URL parser resolves it (dot segments folding into
  `//host` refused), or an `oauthRedirectOrigins` origin. Provider requests: `timeout` (10 s)
  and answers capped at 1 MiB (`readBody` in `jwks.ts`). Unlink refuses the last way to sign in
  (`409 last_sign_in_method`): it needs a password hash with a `password()` method, an
  `emailCode()` method and an address, or an identity of another provider the guard offers.
- **Password reset tokens** are hashed together with the user's current password hash, so a
  token mailed before any password change (reset, profile, admin) stops working.
- **Keys.** `deriveKey(purpose) = HMAC-SHA256(secret, "kratosjs:key:<purpose>")`, byte-identical
  to 4.x. Purposes used by core: `auth:sessions`, `auth:tokens`, `auth:csrf`; media signers derive
  from every secret and verify with previous ones.
- **Counters** (`store.counters`): `login:id:<sha256(source\0email)>`, `login:ip:<ip>`,
  `token:create:<source>:<id>`, challenge keys, `factor:<method>:<source>:<id>`, and the code
  limits `<prefix>:send|fail:addr:<hash>` and `…:ip:<ip>` (prefixes `email-code`, `password-reset`,
  `email-change`). Codes live in `store.codes` as keyed HMACs (`keys.mac('auth:codes', …)`).

## Gotchas

- `MemoryAuthStore` is refused when `NODE_ENV` is unset: tests must set `test`/`development`.
- `cacheMs > 0` delays revocation and `canSignIn` by up to that long on other instances.
- A route that accepts only a token guard answers 401 to a browser that has only a cookie.
- `memoryUsers()` never rehashes (`rehash: false`), so cheap test hashes stay cheap; it has
  `setPasswordHash`/`setEmail` for reset and email-change tests.
- Mail (`send`) runs after the answer (`afterResponse`): tests wait a tick (`setImmediate`).
- `GET /auth/me` during a pending sign-in answers 401 with the **flow** token in
  `details.csrfToken`; the pending cookie and its token stay valid. A client that takes that
  token for `POST /auth/challenge` gets 419; `GET /auth/csrf` gives the pending one as
  `pendingCsrfToken`. The test client keeps it separately (W7; the React client retries with it).
- Tests never hit the network: OAuth tests pass `fetch` stubs (`test/oauthStub.ts`).
- OAuth confirm exists only for Google (and other providers with `spec.reauthenticates`): a
  GitHub-only user without `emailCode()` gets `enrolment_required` and cannot pass a fresh-auth
  step (link/unlink included). Offer `emailCode()` to such users.
- Set `redirectUri` on every OAuth method in production (start warns): without it the callback
  URL comes from the request's `Host` header, which a proxy may rewrite.
- Code and reset addresses must match `ADDRESS` (`src/auth/codes.ts`): no spaces and none of
  `<>()[]\,;:"`, so a mailer never reads one as a list or a display name.
- Views without `panel.auth()` still get a CSRF token (flow cookie, a random per-process key).
- The 4.x shared view prop `csrf` is `csrfToken`.

## Tests

- Core (W7): `factorBudgetRace` (parallel guesses on Memory and SQLite stores), `revokeOtherSessions`
  (409 for a graced id, the rotated predecessor ends), `challengeConfirms` (recovery-code verdicts, no
  stamping another method), `actingAsGlobalContext` (`actingAs` under `allowGlobalContext: false`), `challengeAfterMe` (and the contract suite's
  "keeps a pending sign-in across GET /auth/me").
- Core (G2): `emailCode`, `passwordReset`, `freshAuth`, `oauthGoogle`, `oauthGithub`,
  `identityLinking`; `memoryAuthStore`/`authStore.sqlite` (`deleteUser`). Wave 6: `oauthGoogle`
  ("a confirm method for fresh auth"), `oauthGithub` (not a confirm method), `oauthJwks`,
  `freshAuth` (throwing verify / challenge), `signInRules` (unknown-email budget), `authShim`
  (production `redirectUri` warning).
- Core: `guards.session`, `guards.token`, `passwordSignIn` (#28, lazy password, resource delete),
  `challengesPending` (#49), `csrfSession`, `signInRules` (limits, hooks, errors, steps, roles,
  rate limits by user), `authShim` (every 4.x row, secret rotation, start rules), `challengeAttemptStore`,
  `memoryAuthStore`, `crossSiteWrites`, `authUserPrimaryKey`, `routeLayer`, `testClient`,
  `formBlockSubmit`, `panelHttp`, `routeSchema` (OpenAPI guard schemes).
- Every adapter: the contract suite's auth section (`src/http/testing/authContract.ts`), run by
  `test/httpContract.inMemory.test.ts` and each `packages/kratosjs-*` contract test.
- React: `packages/kratosjs-react/src/auth/*.test.ts(x)` (`signInScreens.test.tsx`: fields, email
  code, OAuth start, reset, step-up dialog), `src/api/authenticatedFetch.test.ts`,
  `src/views/router.csrf.test.tsx` (419 retry).
