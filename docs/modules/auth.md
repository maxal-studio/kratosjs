# Module: auth (`src/auth/`)

## Purpose

Stateless JWT sign-in for the admin API and for `panel.route()` routes. There are pluggable providers (email/password, GitHub OAuth, or your own), one serializer that turns a user entity into the public `AuthUser`, and lifecycle hooks plus multi-step challenges (two-factor). There are attempt limits on passwords and on challenge answers. Revocation uses an optional per-user session version (`sv`). Nothing is stored on the server per session. The design is about to change, so this doc records exactly how tokens work today.

## Files

- `src/auth/AuthManager.ts` — registries (providers, hooks, challenges), the login pipeline, token issue and refresh, cookies, `revokeSessions`/`renewSession`, and every `/auth/*` route (`getRouteDefinitions`, :650).
- `src/auth/jwt.ts` — HS256 sign and verify for access, refresh and challenge tokens; per-purpose keys; `parseDuration`; `assertStrongSecret`.
- `src/auth/middleware.ts` — `authMiddleware` (401/403) and `optionalAuthMiddleware` (never blocks). Both set `req.authUser`.
- `src/auth/AuthProvider.ts` — abstract provider: `authenticate`, optional `getAuthorizationUrl`/`handleCallback`/`bindPanelDefaults`, and `getButtonConfig`.
- `src/auth/providers/EmailAuthProvider.ts` — provider `email`; installs the default `validateCredentials`.
- `src/auth/providers/GitHubAuthProvider.ts` — provider `github`; OAuth code exchange that keeps verified emails only.
- `src/auth/ChallengeAttemptLimiter.ts` — counts wrong challenge answers in a `RateLimitStore`.
- `src/auth/serializeUser.ts` — `defaultSerializeUser`: `{id, email, name, avatarUrl}`, with no role.
- `src/auth/normalizeRole.ts` — `normalizeRoleId` and `withNormalizedRole` (a relation or reference becomes its id string).
- `src/auth/password.ts` — bcryptjs `hashPassword` (10 rounds) and `verifyPassword` (never throws).
- `src/auth/formatUserDisplayName.ts` — builds `firstname [lastname]`.
- `src/auth/types.ts` — `AuthUser`, `UserFieldMap`, `JWTConfig`, `AuthHooks`, `AuthChallengeProvider`, `LoginResult`, and others.
- Wiring outside the folder:
    - `Panel.auth()` at `src/Panel.ts:2129-2246`.
    - Auth route mounting at `src/http/pipeline.ts:266-279`.
    - `requireAuth`/`optionalAuth`/`adminRoute` in `src/http/routeMiddleware.ts`.
    - `viewAuth` in `src/views/middleware.ts:28`.
    - The cross-site write check in `src/http/crossSite.ts`.
    - Login limits in `src/http/rateLimit.ts:103`.

## Public API

`src/index.ts:415` does `export * from './auth'`, which re-exports everything in `src/auth/index.ts`:

- Classes:
    - `AuthManager`, `ChallengeAttemptsExceededError` (code `challenge_locked`, sent as 429).
    - `AuthProvider`, `EmailAuthProvider(config?)`, `GitHubAuthProvider(config)`.
    - `ChallengeAttemptLimiter(limits?, store?, prefix='challenge')`.
- Functions:
    - `authMiddleware(am)`, `optionalAuthMiddleware(am?)`.
    - `generateAccessToken(user, cfg, {sv?})`, `generateRefreshToken(user, cfg, {sv?})`.
    - `verifyAccessToken(token, secret) → AuthUser|null`, `verifyRefreshToken(token, secret) → {userId, sv?}|null`.
    - `generateChallengeToken(payload, cfg, ttl=300)`, `verifyChallengeToken`.
    - `parseDuration`, `getTokenExpiration`, `assertStrongSecret`.
    - `defaultSerializeUser`, `normalizeRoleId`, `hashPassword`, `verifyPassword`.
- Types: `AuthUser`, `AuthTokens`, `JWTConfig`, `UserFieldMap`, `ResolvedUserFieldMap`, `AuthDefaultsContext`, `SerializeUser(Context)`, `ExtendUser`, `AuthHooks`, `AuthHookContext`, `AuthChallengeProvider`, `LoginResult`, `ChallengePayload`, `ChallengeAttemptLimits`.
- From `src/index.ts:39-40` (`src/http/credentials.ts`): `ACCESS_TOKEN_COOKIE` (`'kratosjs_access_token'`) and `hasAuthCredentials(headers)`, which checks presence only.
- From `src/index.ts:104`: `adminRoute`, `requireAuth`, `optionalAuth`.
- Panel methods:
    - `auth(config)` (:2129) and `revokeSessions(userId)` (:2276).
    - `getAuthManager()` (:2358), `getAuthMiddleware()`, `getOptionalAuthMiddleware()`.
    - `registerAuthHook(hooks)` (:2369) and `registerAuthChallenge(c)` (:2384). Both throw if called before `auth()`.
    - `attachAuth()` (deprecated) and `deriveKey(purpose)` (:962).
- `AuthManager` methods for apps and plugins:
    - `attemptLogin` (:375), `verifyChallenge` (:415), `refresh` (:516), `getCurrentUser(token)` (:509).
    - `revokeSessions(id)` (:551), `renewSession(reply, user)` (:565), `hasSessionVersions()` (:572).
    - `generateTokens(user, claims)` (:494), `login(provider, creds)` (:281; see Gotchas).
- The test client (`@maxal_studio/kratosjs/testing`, `src/http/testing/testClient.ts:135`): `client.login()` POSTs to `/auth/login` and keeps the cookies in a jar.

## Token model (current)

- **Algorithm and keys.** HS256 only (`jwt.ts:8`). Each token type has its own key: `HMAC-SHA256(secret, "kratosjs:jwt:<access|refresh|challenge>")`, base64url (`jwt.ts:18-26`). A token of one type cannot verify as another, and each verify also checks the `type` claim. There is no `iss`/`aud`, and access and refresh tokens carry no `jti`.
- **Access token** (`jwt.ts:66-80`). The payload is **the whole serialized user** (`{...user}`) plus `type:'access-token'`, `sv` (only when session versions are on) and `role` (only when present, normalized to an id). `exp` comes from `accessTokenExpiry`, default `'15m'`.
    - `verifyAccessToken` drops only `type, iat, exp, nbf, sv` and returns the rest as `AuthUser` (`jwt.ts:113`).
- **Refresh token** (`jwt.ts:86-99`). Payload `{id, type:'refresh-token', sv?}`. Default lifetime `'7d'`.
- **Challenge token** (`jwt.ts:161-170`). Payload `{userId, provider, pending:[types], type:'challenge'}` plus a random `jti`. The TTL is the step's `ttlSeconds`, clamped to 60–3600, default 300. It is returned in the response **body**, never set as a cookie.
- **Where `sv` is checked: on refresh only** (`AuthManager.ts:526-529`). `authMiddleware`/`getCurrentUser` only verify the signature (`AuthManager.ts:509-511`, `middleware.ts:52`): no database read, no `sv`, no `canSignIn`.
    - So after `revokeSessions` an access token keeps working until it expires.
    - `req.authUser` on every API call is the token payload, not a fresh database row.
- **Cookies** (`AuthManager.ts:214-239`):
    - `kratosjs_access_token`: `path:/`, `maxAge` = access lifetime.
    - `kratosjs_refresh_token`: `path: ${basePath}/auth/refresh`, which is `/kratosjs/api/auth/refresh` by default and is set from the mount at `AuthManager.ts:657`. `maxAge` = refresh lifetime.
    - Both cookies get `httpOnly` (default true), `secure` (default `NODE_ENV==='production'`), `sameSite` (default `'lax'`) and an optional `domain`. These come from `jwt.cookie`.
    - `clearAuthCookies` passes only `path`/`domain`.
- **Reading a token**: the `Authorization: Bearer` header wins, then the cookie (`middleware.ts:12-27`).
    - A cookie on a cross-site unsafe request is ignored, and `authMiddleware` answers 403 `cross_site_request`. Header tokens are exempt.
    - `AuthManager`'s private `extractToken` (:606) skips this check. It is used by `/me` and `/logout`.
- **Response bodies never contain tokens**: only `tokens:{expiresIn}` (seconds). `/refresh` also accepts `{refreshToken}` in the body for clients that don't use cookies (:807-815).
- **Secret strength**: `assertStrongSecret` (`jwt.ts:42`) throws in production when the secret is missing, a placeholder, or under 32 characters; elsewhere it only warns.
- **Other keys derived from the JWT secret**, so rotating the secret affects them too:
    - The CSRF key (`Panel.ts:974-980`).
    - The media receipt and private-file signers (`Panel.ts:2030, 2040`).
    - `deriveKey` (`Panel.ts:967`), used by plugin-2fa as `deriveKey('2fa-secrets')`.

## Routes (all under `${basePath}/auth`, registered with `{auth:'none'}`, `src/http/pipeline.ts:276-278`)

| Method | Path                        | Behaviour                                                                                                                                                                                                                                |
| ------ | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/providers`                | `{providers: AuthButtonConfig[]}` (:666)                                                                                                                                                                                                 |
| POST   | `/login`                    | body `{provider, ...credentials}`. Answers `{status:'authenticated', user, tokens:{expiresIn}}` and sets cookies, or `{status:'challenge', challenge:{type, challengeToken, data}}` with no cookies (:680, :625)                         |
| POST   | `/challenge`                | body `{challengeToken, type, payload}`. Same two answer shapes (:703)                                                                                                                                                                    |
| GET    | `/me`                       | Token from header or cookie. Verify, then `getUserById(id)`; when that returns null, 401 `invalid_token`. Answers `{user}` (:751)                                                                                                        |
| POST   | `/refresh`                  | Body token or cookie. Checks `sv`, then `getUserById`, then issues **both** tokens again and sets cookies. Answers `{tokens:{expiresIn}}` (:791)                                                                                         |
| POST   | `/logout`                   | 403 for a cookie-only cross-site request. Hooks `beforeLogout`/`afterLogout`. `{everywhere:true}` with session versions on calls `revokeSessions` for the access token's user. Clears cookies (:837)                                     |
| GET    | `/oauth/:provider`          | Sets the `oauth_state_<p>` cookie (32 random bytes hex, 10 min, httpOnly, lax, path /) and, after `safeRedirect`, `oauth_redirect_uri_<p>`. Then 302 to the provider (:860)                                                              |
| GET    | `/oauth/:provider/callback` | Compares the `state` query against the cookie and clears both cookies. Then runs the provider callback, `canSignIn`, `serializeUser` and the hooks. Answers 302 with cookies, or 302 to `<redirect>#kratos_challenge=<json>` (:932-1025) |

## Login pipeline & extension points

- **Password login**, `attemptLogin` (:375):
    1. `beforeAuthenticate(ctx)`. `ctx.credentials` is set only here.
    2. The login limit is reserved.
    3. `provider.authenticate()` returns the raw entity, or null for a 401.
    4. The limit is released.
    5. `canSignIn(entity)`; a refusal is 403 `account_disabled`.
    6. `serializeUser` and `withNormalizedRole`.
    7. `afterAuthenticate(user, ctx)`.
    8. `resolveOrIssue`.
- **Challenges** (`resolveOrIssue`, :383). Every registered challenge whose `isRequired(user, ctx)` is true is collected **in registration order**. The `pending` list is fixed at that point.
    - With an empty list, `issueTokens` runs: `beforeIssueTokens`, `generateTokens` (with `sv`), `afterIssueTokens`, `onLoginSuccess`.
    - Otherwise a challenge token is returned for `pending[0]`, together with `getChallengeData()`.
    - Registering the same `type` again replaces the earlier challenge (:200).
- **`verifyChallenge`** (:415):
    1. Verify the token; it must have `pending[0] === type`, else 401 `challenge_expired`.
    2. `challengeLimiter.reserve`.
    3. `getUserById(decoded.userId)`.
    4. `challenge.verify(user, payload, ctx)`; false gives 401 `verification_failed`.
    5. `recordSuccess`, which also uses the token up.
    6. Issue the next challenge token, or the session tokens.
- **`onLoginFailure(error, ctx)`** runs on every failure of `/login`, `/challenge` and the OAuth callback (:696, :744, :1006). That includes 429s.
- **Hooks** run in registration order, each awaited (`runHook`, :205). A throw in any hook fails the login.
- **Login throttling** (:309-369, defaults at `rateLimit.ts:103-111`):
    - Two keys: `login:id:<sha256(lowercased trimmed email|username|identifier)>` (limit 10) and `login:ip:<req.ip>` (limit 100), in a 900 s window.
    - An attempt is counted **before** the password check. Going over the limit is 429 `too_many_attempts` with `retryAfter`.
    - A success resets the identifier key and decrements the IP key.
    - `loginAttempts:false` turns this off. OAuth is never throttled.
- **Challenge limits** (`ChallengeAttemptLimiter.ts:58-61`):
    - `perChallenge` 5: over it, 429 `challenge_locked`, and the user signs in again.
    - `perUser` 10 per `userId:type` in 900 s: 429 `too_many_attempts` with minutes to wait.
    - Keys are `challenge:{user|token|used}:…`; the token is stored only as a sha256.
- **Store**: login and challenge counts both use the panel's `RateLimitStore` (`panel.http({rateLimitStore})`, pushed in at `Panel.ts:928`). The default is an in-process `MemoryRateLimitStore`.

## Config (`panel.auth({...})`, `src/Panel.ts:2129`)

- `jwt: {secret, accessTokenExpiry='15m', refreshTokenExpiry='7d', cookie?}`. The lifetimes are parsed at construction, so a typo throws (`AuthManager.ts:148-149`).
- `providers`. Default: `[new EmailAuthProvider()]` when `userEntity` is set, else `[]` (:2220). Every provider gets `bindPanelDefaults(ctx)` (:2232).
- `userEntity` turns on the default email lookup and the default `getUserById` (:2312-2331). The default `getUserById` does a primary-key `findOne`, returns null if `canSignIn` refuses, then `serializeUser`.
- `userFields`. Defaults (`Panel.ts:2282-2291`): `email`, `password`, `firstname`, `lastname`, `image='profileMediaImage'`, `role`.
    - `sessionVersion` has no default. Setting it needs **both** this field and `userEntity` (:2197-2200). The column is read and bumped through a forked EntityManager (:2249-2268); a missing user reads as `sv:0` (`AuthManager.ts:543`).
- `serializeUser` replaces the default; `extendUser` is merged over it (:2299-2305). The result **is** the access-token payload.
- `getUserById` overrides the default.
- `verifyPassword` (default bcrypt).
- `challengeAttempts`, `loginAttempts`, `oauthRedirectOrigins` (exact origins).
- `canSignIn(entity)`. It is checked on password and OAuth sign-in, and through the **default** `getUserById` on `/me`, `/refresh` and `/challenge`.
- OAuth `defaultRedirect` is `panel.getPanelPath()` (`pipeline.ts:274`).

## Providers

- **EmailAuthProvider** (default `validateCredentials`, `EmailAuthProvider.ts:44-62`):
    - Runs `em.findOne(userEntity, {[fields.email]: email.toLowerCase()})` with **no `populate`/`fields`**.
    - Returns null when `user[fields.password]` is falsy, then calls `verifyPassword`.
    - It is installed only when the app passed no `validateCredentials` and `userEntity` is set. Otherwise `authenticate` throws (:69-73), which answers 401 `login_failed` and logs the error.
- **GitHubAuthProvider**:
    - Authorize URL: scope `user:email`, `redirect_uri = config.redirectUri` (:65-74).
    - Callback: exchanges the code (`state` is sent too), calls `GET /user`, then `GET /user/emails`, and keeps the **verified primary** email, or else the first verified one (:139-162). No verified email means null, which is 401 `oauth_failed`.
    - It then calls the app's `findUser({id, email, name, avatar_url, login})`.
    - **Linking (by GitHub id or by email) and user creation are left entirely to the app's `findUser`**; core links nothing.

## Gotchas

- **A `lazy: true` password property is never loaded.** The default `validateCredentials` uses a plain `findOne` (`EmailAuthProvider.ts:52`), so `user[f.password]` is undefined and every login answers "invalid credentials".
    - The lookup also lowercases the input but not the column, so stored emails must already be lowercase.
    - A missing `email` throws on `toLowerCase`, which surfaces as a generic 401 plus an error log.
- **Revocation is refresh-only** (see Token model). `revokeSessions`, `canSignIn` and role changes take effect on API calls only once the access token expires (15 min by default).
    - Logout without `everywhere` does not invalidate the refresh token: tokens are stateless, and a copied refresh token stays valid for 7 days unless session versions are on.
    - Refresh issues a new refresh token, but the old one stays valid (`AuthManager.ts:536`). There is no rotation.
- **Turning session versions on logs everyone out once.** A refresh token without `sv` fails against `sv:0` (`decoded.sv undefined !== 0`, :527).
- **`sessionVersion` without `userEntity` is silently ignored** (`Panel.ts:2198`). `revokeSessions` then throws (`AuthManager.ts:552`), and `/logout {everywhere}` silently skips the revocation.
- **`logout {everywhere:true}` needs a still-valid access token** to know the user (:849-851). With an expired one it answers 200 "logged out" and revokes nothing.
- **`afterAuthenticate` changes are lost when a challenge is pending.** `/challenge` reloads the user with `getUserById` (:445), and the session tokens encode _that_ user. A custom `getUserById` that skips `canSignIn` lets a disabled user finish a challenge.
- **`AuthManager.login()` (:281) bypasses** hooks, limits, `canSignIn`, challenges and `sv`. It is public; don't use it for real sign-ins.
- **`/refresh` and `/challenge` need a user lookup.** Without `userEntity` or `getUserById` they answer 500 `user_lookup_not_configured` (:796, :730). The pipeline reads the private `_getUserById` field with `(authManager as any)` (`pipeline.ts:272`).
- **OAuth callback failures come back as JSON, not redirects.** `sendAuthError` with status 500, or the typed status, so a `canSignIn` refusal is a 403 JSON page in the browser (:1021-1023).
    - OAuth state and redirect cookies ignore `jwt.cookie.domain`/`secure` (:903-919).
    - The `GitHubAuthProviderConfig.baseUrl` field and `AuthProviderConfig.autoCreateUser` are never read anywhere in `src/`.
- **The access token carries the full serialized user**, including `avatarUrl` (possibly a signed media URL that expires before the token does) and any `extendUser` fields. Keep it small, because it travels in a cookie on every request.
- **`withNormalizedRole` is applied inconsistently.** `/me` applies it to `getUserById` output (:780), and `generateAccessToken` normalizes the role, but `getUserById` output itself is not normalized.
- `composeCustomRouteHandler` (`src/http/pipeline.ts:180`) still contains the old "auth required whenever configured" logic, but nothing calls it.
- **Bodies are JSON only** on the Express adapter (`express.json`). The `/auth/*` routes expect JSON bodies.

## JWT blast radius (everything that assumes the current token/cookie model)

- **Core, src/:**
    - `src/auth/jwt.ts`, `src/auth/AuthManager.ts`: cookies, routes, refresh, `sv`.
    - `src/auth/middleware.ts`: token extraction and `req.authUser = payload`.
    - `src/http/credentials.ts`: the `ACCESS_TOKEN_COOKIE` name and the `hasAuthCredentials` presence check. Used by the Express, Fastify, Hapi and Koa adapters for `requiresCredentials` upload routes (`ExpressAdapter.ts:166`, `FastifyAdapter.ts:166`, `HapiAdapter.ts:188`, `KoaAdapter.ts:223`) and by `InMemoryHttpAdapter.ts:298`.
    - `src/http/pipeline.ts:155-161, 186-189, 233, 266-279`: the auth steps, `requiresCredentials`, and auth-route mounting.
    - `src/http/routeMiddleware.ts` (`requireAuth`/`optionalAuth`), `src/views/pipeline.ts:225-241` (adminRoute auth), `src/views/middleware.ts:28-59` (`viewAuth`).
    - `src/Panel.ts`: `auth()` :2129, `revokeSessions` :2276, the `_jwtSecret` derivations (CSRF :974, media signers :2030/:2040, `deriveKey` :962), `getRouteTable` `requiresCredentials` :2884-2893, and the start warning :1651.
    - `src/panel/metadata.ts:14`: an anonymous user gets stripped metadata.
    - `src/views/ViewService.ts:254`: shared prop `auth.user = req.authUser`, embedded in HTML.
    - `src/http/context.ts:11,47`: `RequestContext.user`.
    - `src/http/routeRateLimit.ts:23`: `by:'user'` keys on `authUser.id`.
    - `src/http/crossSite.ts`: the CSRF model for cookie writes.
    - `src/http/testing/testClient.ts` (cookie jar login) and `src/http/testing/contractSuite.ts:251-524` (hard-codes the cookie names).
    - All controllers in `src/panel/controllers/*` read `req.authUser` (the token payload) for access checks and hooks.
- **React, packages/kratosjs-react/src:**
    - `auth/authApiClient.ts`: `/auth/providers|login|challenge|me|refresh|logout`, with refresh single-flight keyed by API base.
    - `auth/AuthContext.tsx`: a proactive refresh timer at `expiresIn-60` s (min 60 s) (:55-75), refresh after a 401 from `/me` (:88), and the `#kratos_challenge=` fragment (:21).
    - `auth/LoginPage.tsx:217`: the OAuth URL with `redirect_uri`.
    - `auth/ProtectedRoute.tsx`.
    - `api/authenticatedFetch.ts:22-29` and `api/http.ts:49`: retry after refresh on 401, `credentials:'include'`.
    - `auth/types.ts`: `LoginResult`/`AuthTokens` shapes.
    - Tests: `auth/authApiClient.test.ts`, `authFlow.test.tsx`, `loginRedirect.test.tsx`.
- **Plugins (outside this repo):**
    - `kratosjs-plugin-2fa/src/TwoFactorPlugin.ts:130,158,203,281` (`registerAuthChallenge`, `deriveKey`).
    - `kratosjs-plugin-profile/src/profileController.ts:404-407` (`hasSessionVersions`, `revokeSessions`, `renewSession`).
    - plugin-permissions reads `role` from `req.authUser` through `extendUser`.

## Tests

- `npx vitest run test/<name>.test.ts`:
    - `authManager`, `authChallengeRoute`, `challengeSteps`, `challengeAttemptStore`.
    - `authHardening` (session versions, login limits), `authRefreshCookie`, `authErrorMessages`.
    - `authUserPrimaryKey`, `canSignInSession`, `serializeUser`, `githubVerifiedEmail`.
    - `crossSiteWrites`, `deriveKey`, `rateLimitStoreOutage`, `routeLayer` (`requireAuth`/`adminRoute`), `testClient`.
- React (from `packages/kratosjs-react`): `npx vitest run src/auth/authApiClient.test.ts src/auth/authFlow.test.tsx`.
