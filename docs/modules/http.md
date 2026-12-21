# HTTP layer

## Purpose

`src/http/` is the framework-neutral HTTP contract. Core composes every route into one function (`KratosHandler`) and hands adapters a flat, ordered route table. An adapter package (`packages/kratosjs-express`, `-fastify`, `-hapi`, `-koa`, `-nestjs`) only translates native request/response objects into `KratosRequest` and a `ReplyDriver`. It also owns body parsing, CORS, static serving and the admin SPA mount. Auth, ORM context, rate limits, validation, error shaping and lifecycle hooks are all inside the composed handler.

## Files

| Path                            | Role                                                                                                                                     |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `src/http/KratosHttpAdapter.ts` | Abstract adapter class. Defines the driving order (init → useStatic → registerRoute → serveAdminSpa → listen)                            |
| `src/http/types.ts`             | `KratosRequest`, `KratosReply`, `KratosMiddleware`, `RouteDefinition`, `StaticMount`, `AdapterInitContext`, `ReplyDriver`, `CorsOptions` |
| `src/http/pipeline.ts`          | `composeHandler` (middleware engine), `composePanelHandler`, `buildPanelRouteTable` (the panel's own API routes)                         |
| `src/http/lifecycle.ts`         | `withRequestLifecycle`: X-Request-Id, in-flight tracking, `onResponse` hooks and the access log                                          |
| `src/http/context.ts`           | `buildRequestContext`, `withEm` (lazy `context.em`), `continueWithUser`                                                                  |
| `src/http/request.ts`           | `buildKratosRequest`, `stripPrototypeKeys`, `parseByteSize`, request-id and forwarded-origin logic                                       |
| `src/http/reply.ts`             | `createReply(driver)`: status, headers, cookies, terminal methods, double-send guard                                                     |
| `src/http/cookies.ts`           | `serializeCookie`, `serializeClearCookie`, `parseCookieHeader`                                                                           |
| `src/http/credentials.ts`       | `ACCESS_TOKEN_COOKIE`, `hasAuthCredentials`, `MISSING_CREDENTIALS` (presence check run before the body is read)                          |
| `src/http/crossSite.ts`         | `isCrossSiteWrite`, `trustedOriginsOf` (CSRF check for cookie-authenticated writes)                                                      |
| `src/http/securityHeaders.ts`   | `resolveSecurityHeaders` (default response headers)                                                                                      |
| `src/http/clientIp.ts`          | `compileTrustProxy`, `resolveClientIp`, `normalizeAddress`                                                                               |
| `src/http/bodyLimits.ts`        | `DEFAULT_BODY_LIMIT`, `DEFAULT_UPLOAD_BODY_LIMIT`, `BodyLimitTable`, `compileRoutePath`, `assertPortableRoutePath`                       |
| `src/http/rateLimit.ts`         | `RateLimitStore`, `MemoryRateLimitStore`, `withMemoryFallback`, login-attempt limit defaults                                             |
| `src/http/routeRateLimit.ts`    | `rateLimit()` middleware, `hitRateLimit`, `routeRateLimitStep`, `assertRateLimit`                                                        |
| `src/http/routeMiddleware.ts`   | `adminRoute` marker, `requireAuth`, `optionalAuth`                                                                                       |
| `src/http/HttpError.ts`         | `HttpError` plus 400/401/403/404/409/413/429/503 subclasses, `isHttpError` (Symbol brand)                                                |
| `src/http/errorFormat.ts`       | `describeError`, `defaultErrorBody`, `buildErrorResponse`, `adapterErrors`, `bodyParserError`, `missingCredentialsResponse`              |
| `src/http/errors.ts`            | `sendError`, `handleError`, `answeredError` (a WeakMap of the error each reply answered)                                                 |
| `src/http/staticFiles.ts`       | Content types, `untrustedFileHeaders`, cache-control rules, precompressed siblings, `resolveStaticFile`                                  |
| `src/http/adminSpa.ts`          | `AdminSpaService` (prod bundle, Vite dev server), `transformAdminIndexHtml`, `normalizePanelPath`                                        |
| `src/http/routeSchema.ts`       | `RouteSchema`, `validateRequestStep`, `withResponseSchemas`, `assertRouteSchema`                                                         |
| `src/http/standardSchema.ts`    | The vendored Standard Schema v1 types, `isStandardSchema`, `issuePath`                                                                   |
| `src/http/openapi.ts`           | `buildOpenApiDocument` (used by `panel.openapi()`)                                                                                       |
| `src/http/logger.ts`            | `KratosLogger`, `consoleLogger`, `silentLogger`, `childLogger`, global `getLogger`/`setLogger`                                           |
| `src/http/serverOptions.ts`     | `ServerOptions`, `applyServerTimeouts`                                                                                                   |
| `src/http/testing/*`            | `InMemoryHttpAdapter` (reference adapter on bare `node:http`), `createTestClient`, `runHttpAdapterContractSuite`, `createStubPanel`      |

The panel-side wiring lives in `src/Panel.ts` (`http()` :915, `route()` :1200, `start()` :1606, `stop()` :1758, `getRouteTable()` :2876). Custom route composition is in `src/views/pipeline.ts` (`composeRoute` :203). See `panel.md` and `views.md`.

## Public API

**Package exports** (`package.json` "exports"): only `.` (`src/index.ts`) and `./testing` (→ `dist/http/testing/index.js`) expose HTTP code. There is no `./dist/http` subpath, so the `src/http/index.ts` barrel is reachable only through `src/index.ts`. The root barrel re-exports most of it. These are **not** re-exported at the root: `handleError`, `isHashedBuildAsset`, `isUniqueUploadName`, `acceptedPrecompressed`, `normalizePanelPath`, `ErrorReplyTarget`.

Root exports (`src/index.ts:20-104, 244-255`):

- Contract: `KratosHttpAdapter`, `createReply(driver): KratosReply`, `buildKratosRequest(init): KratosRequest`, `composeHandler(steps, handler): KratosHandler`, and the types (`HttpMethod`, `KratosRequest`, `KratosReply`, `KratosHandler`, `KratosMiddleware`, `KratosRouteHandler`, `KratosRequestInit`, `CookieOptions`, `CorsOptions`, `RouteDefinition`, `StaticMount`, `AdapterInitContext`, `ReplyDriver`, `PublicMetadata`).
- Adapter helpers: `parseByteSize`, `BodyLimitTable`, `compileRoutePath`, `assertPortableRoutePath`, `DEFAULT_BODY_LIMIT`, `DEFAULT_UPLOAD_BODY_LIMIT`, `ACCESS_TOKEN_COOKIE`, `hasAuthCredentials`, `MISSING_CREDENTIALS`, `contentTypeFor`, `untrustedFileHeaders`, `staticContentType`, `adminFileCacheControl`, `mountCacheControl`, `precompressedSibling`, `resolveStaticFile`, `IMMUTABLE_CACHE_CONTROL`, `NO_CACHE_CONTROL`, `applyServerTimeouts`, `compileTrustProxy`, `resolveClientIp`, `serializeCookie`, `serializeClearCookie`, `parseCookieHeader`, `AdminSpaService`, `transformAdminIndexHtml`.
- Errors: `HttpError(status, message, { code, details, cause, headers })`, `BadRequestError`, `UnauthorizedError`, `ForbiddenError`, `NotFoundError`, `ConflictError`, `PayloadTooLargeError`, `TooManyRequestsError(msg, { retryAfter })`, `ServiceUnavailableError(msg, { retryAfter })`, `isHttpError`, `sendError(reply, error, req?, { legacyErrorField? })`, `buildErrorResponse`, `describeError`, `defaultErrorBody`, `codeForStatus`, `adapterErrors`, `bodyParserError`, `missingCredentialsResponse`.
- Middleware: `rateLimit(rule)`, `hitRateLimit(req, reply, rule, subject)`, `adminRoute(panel, { auth? })`, `requireAuth(panel)`, `optionalAuth(panel)`.
- Misc: `resolveSecurityHeaders`, `MemoryRateLimitStore`, `withMemoryFallback`, `buildOpenApiDocument`, `isStandardSchema`, `consoleLogger`, `silentLogger`, `childLogger`, `getLogger`. Types: `RateLimitStore`, `RouteRateLimit`, `RouteSchema`, `SchemaRequest`, `StandardSchemaV1`, `ErrorFormatter`, `ErrorInfo`, `ErrorResponse`, `OnResponseHook`, `ResponseInfo`, `OpenApiOptions`, `ServerOptions`, `KratosLogger`, `TrustProxy`.

`@maxal_studio/kratosjs/testing` (`src/http/testing/index.ts`) exports `InMemoryHttpAdapter`, `runHttpAdapterContractSuite`, `createStubPanel`, `createTestClient` and their types. It must not import vitest (it ships as CJS). The caller passes `{ describe, it, expect, beforeAll, afterAll }` in `config.test` (`contractSuite.ts:22-28`).

### The adapter contract (`KratosHttpAdapter.ts:27-69`)

An adapter must implement `name`, `init(ctx)`, `registerRoute(def)`, `useStatic(mount)`, `serveAdminSpa(spa)`, `listen(port, cb?)`, `getPort()` (the real port after `listen(0)`), `close()` and `getNative()`. Its obligations, from `types.ts`:

- **`init`:** parse JSON with `ctx.bodyLimit`. Apply CORS per `ctx.cors` (`false` means no headers). Send `ctx.securityHeaders` on every response; a header the handler sets wins. Optionally apply `ctx.trustProxy` to the framework. Call `ctx.notFound` last: always when the adapter owns the server, and only when `ctx.customNotFound` on a shared app (NestJS, `new ExpressAdapter({ app })`). Apply `ctx.server` (host plus `applyServerTimeouts`). See `types.ts:287-344`.
- **`registerRoute`:**
    - Keep registration order as match precedence.
    - Honour `route.bodyLimit` with a JSON 413, and never parse an over-limit body.
    - On `requiresCredentials` routes, answer `missingCredentialsResponse(...)` (401) before reading the body when `hasAuthCredentials(headers)` is false (`types.ts:240-256`).
    - Paths use literal segments and `:name` only.
- **Error shaping:** send errors raised before the handler runs (body too large, invalid JSON, 415, missing credentials) as `panel.errorResponse(adapterErrors.x(), kratosRequest)`. This applies the app's `formatError` and adds the `requestId` (`errorFormat.ts:166-178`).
- **`useStatic`:** for `untrusted` mounts, add `untrustedFileHeaders`. For cache headers use `mountCacheControl` (`types.ts:261-276`).
- **`serveAdminSpa`:**
    - Production: serve `spa.adminDistDir` with `adminFileCacheControl`, plus a GET/HEAD catch-all, gated by `spa.shouldFallback()`, that sends `spa.getIndexHtml()` with `Cache-Control: no-cache`.
    - Development: mount `(await spa.createDevServer()).middlewares`, then a catch-all that serves `renderIndexHtml(originalUrl)`.
- **Per request:** call `buildKratosRequest({ method, url, protocol, host, ip, remoteAddress, params, query, body, headers, raw, panel })`, then `createReply(driver)`, then `await route.handler(req, reply)`. `ReplyDriver` = `setStatus`, `setHeader`, `appendHeader`, optional `getHeader`, `sendBody`, `raw` (`types.ts:373-387`). `InMemoryHttpAdapter.ts:435-463` (`NodeReplyDriver`) is the minimal template.

## Request pipeline (order of steps)

Startup (`Panel.start`, `Panel.ts:1606-1751`):

1. Plugins register.
2. The OpenAPI route is added (`:1642`).
3. Production warnings: no auth; CORS `origin:true` + credentials.
4. Server i18n is built and the ORM is initialised.
5. Default assets and the Views assets mount (`immutable`) are added.
6. `_routeTable = getRouteTable()` (`:1710`).
7. `adapter.init(ctx)` (`:1712`), then `useStatic` for each mount, then `registerRoute` for each route.
8. `AdminSpaService` is created (it throws in production when there is no `dist/admin-client` or `dist/admin` build, or none in `panel.adminClient({ distDir })`'s folder, `adminSpa.ts` constructor).
9. `serveAdminSpa`, then `listen`.

Route table order (`Panel.ts:2876-2902`): every `panel.route()`/plugin route comes first, so custom routes beat `/:resource` patterns. The panel API from `buildPanelRouteTable` (`pipeline.ts:207-351`) follows. Every handler is wrapped in `withRequestLifecycle`.

Per request, in reference-adapter order (`InMemoryHttpAdapter.ts:122-194`; Express in `packages/kratosjs-express/src/ExpressAdapter.ts:133-195`):

1. Security headers are set on the native response.
2. CORS runs. An `OPTIONS` preflight is answered 204.
3. Routes are matched in table order.
4. `requiresCredentials` pre-check → 401 `missing_credentials`.
5. The body is read up to the route limit (413 `payload_too_large`). JSON is parsed (400 `invalid_json`). A non-JSON content type leaves `body` undefined.
6. `buildKratosRequest` (`request.ts:41-97`):
    - Header names are lowercased and `path`/`url` are split.
    - `protocol`/`host` come from `X-Forwarded-Proto`/`-Host` only when the socket is a trusted proxy (`:105-128`).
    - `ip` is resolved via `trustProxy` (`:154-158`).
    - Prototype keys are stripped from the body (`:136-151`).
    - Cookies are parsed and `id` is set from the trusted request-id header or a UUID (`:10-32`). `log` is created lazily.
7. `withRequestLifecycle` (`lifecycle.ts:23-40`):
    - Sets `X-Request-Id`.
    - Calls `panel.trackRequest`. While stopping it answers 503 `Connection: close`, `Retry-After: 5` (`Panel.ts:735-752`).
    - Runs the composed handler.
    - In `finally`: `release()`, then `panel.finishRequest` (the `onResponse` hooks, then the access log, `Panel.ts:757-776`).
8. The composed steps:
    - **Panel API** (`composePanelHandler`, `pipeline.ts:139-172`): `ormContextStep` → `localeContextStep` → `panel.getMiddleware()` (`panel.middleware([...])` plus `use()` with scope `all`/`panel`) → `authMiddleware` (required, only when auth is configured) or `optionalAuthMiddleware` → `resolveResourceStep` (404 `resource_not_found`) → `contextRunnerStep` → controller.
    - **`panel.route()`** (`views/pipeline.ts:203-298` plus `Panel.ts:1200-1270`): `ormContextStep` → `localeContextStep` → `use()` with scope `all`/`routes` → the `publicMetadata` step (if configured) → admin auth (`adminRoute` only; fails closed with 401 `auth_not_configured`) → `contextRunnerStep` → error catcher (`handleRouteError`, view-aware) → the `rateLimit` rules with `by: 'ip'` → `requireAuth`/`optionalAuth` (the `auth` option on non-admin routes) → user/function `rateLimit` rules → `validateRequestStep` → the user's middleware → the handler (wrapped by `withResponseSchemas` when `schema.response` is set).
9. `composeHandler` (`pipeline.ts:43-75`):
    - A step continues by awaiting `next()`. Calling `next()` twice throws.
    - The chain stops once `reply.sent` is true.
    - A thrown error goes to `sendError` unless the reply was already sent; in that case it is only logged.
10. Unmatched requests go to static mounts (GET/HEAD), then the SPA fallback (GET/HEAD under `panelPath`), then `ctx.notFound` (`Panel.buildNotFoundHandler`, `Panel.ts:1128-1139`). That handler uses `panel.notFound()` outside the API base path and otherwise answers a JSON 404 `Cannot <METHOD> <path>`. It is also lifecycle-wrapped.

## Extension points & hooks

- `panel.use(mw, { scope: 'all' | 'panel' | 'routes' })` (`Panel.ts:618`) runs after the ORM and locale steps and **before auth**. `panel.middleware([...])` (`:589`) replaces the list of panel-API-only middleware.
- `panel.onResponse((req, reply, { statusCode, durationMs, error? }) => …)` (`:682`) fires after every lifecycle-wrapped route and the not-found handler, after the response is sent. A hook that throws is logged and does not stop the other hooks. `error` is whatever `sendError` recorded on the reply (`errors.ts:24-29, 47-54`).
- `panel.http({ formatError })` takes `(info: ErrorInfo, req?) => body` (`errorFormat.ts:10-42`). It applies to every core error answer, including adapter-level ones. If the formatter throws, or its result can't be serialised, the default body is used (`:146-156`).
- `panel.logger(logger | false)` (`Panel.ts:703`). Every request gets `req.log` (a child with `requestId`).
- `panel.http({ rateLimitStore })` takes a `RateLimitStore` (`increment`, `get`, `reset`, optional `decrement`). It is auto-wrapped with `withMemoryFallback` (`Panel.ts:920-928`).
- Route options: `{ auth, bodyLimit, schema, rateLimit, openapi }` (`src/views/types.ts:165-192`). `panel.openapi({ info, path, include, toJSONSchema, errorSchema, securitySchemes, version })` (`Panel.ts:653`). The document is built once, on its first request (`Panel.ts:1640-1647`).
- Adapters may read `RouteDefinition.source` (`'panel' | 'auth' | 'plugin' | 'app'`) for debugging.

## Config (`panel.http(options)`, `Panel.ts:146-198, 915-935`)

| Option                                                            | Default                                                                                                                                                                            | Where the default is set                                                               |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `bodyLimit`                                                       | `'1mb'`                                                                                                                                                                            | `bodyLimits.ts:5`, applied at `Panel.ts:1716`                                          |
| `uploadBodyLimit`                                                 | `'50mb'` (the media upload routes)                                                                                                                                                 | `bodyLimits.ts:8`, `Panel.ts:1007`                                                     |
| `cors`                                                            | `false`                                                                                                                                                                            | `Panel.ts:1717`                                                                        |
| `trustProxy`                                                      | unset (`req.ip` = the connection's address)                                                                                                                                        | compiled eagerly at `Panel.ts:930-932` (throws on a bad CIDR)                          |
| `rateLimitStore`                                                  | `new MemoryRateLimitStore()`                                                                                                                                                       | `Panel.ts:257`                                                                         |
| `securityHeaders`                                                 | the headers below; `false` sends none                                                                                                                                              | `securityHeaders.ts:32-58`, resolved at `Panel.ts:1718`                                |
| `formatError`                                                     | `{ message, code, details?, field?, rule?, messageKey?, params?, requestId? }`                                                                                                     | `errorFormat.ts:112-123`                                                               |
| `requestIdHeader`                                                 | `x-request-id`, trusted only from a trusted proxy, when `trustProxy` is set (not `false`/`0`); otherwise always a UUID. A string is read from any client; `false` always generates | `Panel.ts:715-729`, `request.ts:10-32` (accepted pattern `/^[A-Za-z0-9._:-]{1,128}$/`) |
| `accessLog`                                                       | `false` (one `info` line per request)                                                                                                                                              | `Panel.ts:765-774`                                                                     |
| `host` / `requestTimeout` / `headersTimeout` / `keepAliveTimeout` | Node defaults                                                                                                                                                                      | passed as `ctx.server` at `Panel.ts:1722-1727`, applied by `serverOptions.ts:20-28`    |

Default security headers (`securityHeaders.ts:38-56`), exactly:

- `X-Content-Type-Options: nosniff` (always sent unless the option is `false`)
- `X-Frame-Options: SAMEORIGIN`
- `Content-Security-Policy: frame-ancestors 'self'`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `Cross-Origin-Opener-Policy: same-origin`
- `Strict-Transport-Security: max-age=15552000`, only when `NODE_ENV=production` (`hsts: true` forces it, a string sets the value)
- plus anything in `extra`, which overrides the above

Each header except nosniff can be set to `false`.

Other defaults:

- Login limits are `perIdentifier: 10`, `perIp: 100`, window 900 s (`rateLimit.ts:103-111`, used by auth; see `auth.md`).
- `TooManyRequestsError` and `ServiceUnavailableError` turn `retryAfter` into `Retry-After: max(1, ceil(s))` (`HttpError.ts:115-144`).
- In error bodies, the raw message of an unexpected (500) error is exposed only when `NODE_ENV === 'development'` (`errorFormat.ts:99`).

Cookies:

- `maxAge` is given in **ms** and emitted as seconds.
- Attributes are emitted in this order: Max-Age, Expires, Path, Domain, HttpOnly, Secure, SameSite (capitalised) (`cookies.ts:7-34`).
- On parse, the first occurrence of a name wins, quotes are stripped and the value is URI-decoded (`:51-78`).

Static files:

- Hashed `assets/*-<8+ chars>.ext` → `public, max-age=31536000, immutable`; `.html` / the shell → `no-cache` (`staticFiles.ts:79-131`).
- `immutable` mounts, and `untrusted` files named `-<32 hex>`, are also immutable (`:138-145`).
- Precompressed `.br` (preferred) or `.gz` siblings are served with `Vary: Accept-Encoding`, but never from untrusted mounts (`:214-221`).
- Untrusted files:
    - All get `nosniff`.
    - SVG gets `sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:`.
    - Anything except `image/*`, video, audio, PDF and `text/plain` gets `sandbox; default-src 'none'` plus `Content-Disposition: attachment` (`:63-73`).
- `resolveStaticFile` resolves `requestPath` under `rootDir` and returns `undefined` when the resolved path leaves the folder (`:202-204`).

## Gotchas

- **Two route-composition paths.** The panel API uses `composePanelHandler`. `panel.route()` and plugin routes use `composeRoute` in `src/views/pipeline.ts:203`. `composeCustomRouteHandler` (`pipeline.ts:180-199`) has no callers, so it is dead code; don't edit it expecting an effect.
- **The `/readyz` "shutting_down" branch can't be reached.** While stopping, `withRequestLifecycle` answers 503 `service_unavailable` before any handler runs (`lifecycle.ts:27-28`, `Panel.ts:735-739`). So the `{ status: 'shutting_down' }` body at `Panel.ts:1850-1852` is never sent, and no test covers it. Shutdown also skips the `onResponse` hooks.
- **The SPA catch-all swallows unknown API GETs when `panelPath` is `/`** (the default, `Panel.ts:241`). `shouldFallback` returns true for every GET/HEAD path (`adminSpa.ts:189-208`), so `GET /kratosjs/api/nope` gets the HTML shell with 200, not the JSON 404 that `buildNotFoundHandler` would send for API paths (`Panel.ts:1134-1137`).
- **Static vs route precedence differs between adapters.** `InMemoryHttpAdapter` matches routes before static mounts (`InMemoryHttpAdapter.ts:136-145`). Express mounts `useStatic` middleware before `registerRoute` (Panel calls them in that order, `Panel.ts:1730-1735`), so a file that exists in a mount wins over a route on the same path there.
- **`rateLimit()` with no `name` uses `'global'`** (`routeRateLimit.ts:74`). Two unnamed `rateLimit()` middlewares share one counter, so each request counts twice. Route-option limits default their name to `"METHOD path"`, with `#i` appended when there are several rules (`Panel.ts:1240`).
- **`by: 'user'` inside `panel.use()` quietly counts by IP.** `use()` middleware runs before auth, so `req.authUser` is unset and `subjectOf` falls back to `ip:` (`routeRateLimit.ts:23-24`). A missing `req.ip` puts every client in one bucket, `ip:unknown`. On `adminRoute` routes the admin auth step runs _before_ the route's IP limits (`views/pipeline.ts:225-241` vs `Panel.ts:1240-1260`), so failed-auth requests are not counted.
- **Rate-limit outages:**
    - `withMemoryFallback` counts locally while the store is failing. Once the store answers again, it adds the local count to the shared one (`rateLimit.ts:141-153`).
    - `onError` is rate-limited to once a minute.
    - `hitRateLimit` still allows the request if the store throws (`routeRateLimit.ts:41-46`).
    - `decrement` touches only the shared store once it answers, so a hit counted in memory during the outage is not taken back (`rateLimit.ts:168-175`).
- **Bearer detection is inconsistent.** `hasAuthCredentials` matches `Bearer` case-insensitively (`credentials.ts:15`), but `extractToken` requires the exact prefix `'Bearer '` (`src/auth/middleware.ts:15`). The pre-body check only tests presence: any non-empty token passes it, and the token is verified later.
- **CSRF (`crossSite.ts:18-37`)** only matters for cookie tokens (`auth/middleware.ts:20-23`). With `Sec-Fetch-Site`, `same-site` (a sibling subdomain) is refused unless the `Origin` is in the CORS allow-list with `credentials: true` (`Panel.ts:948-954`). A request with neither `Sec-Fetch-Site` nor `Origin` passes.
- **`sendError`/`handleError` without `req`** take the panel from the AsyncLocalStorage request context (`errors.ts:37-41`). Outside that context `formatError` is ignored and the default body is sent.
- **Error classification:**
    - `isHttpError` checks the Symbol brand, which works across module copies. A genuine `HttpError` instance skips the 400–599 range check (`HttpError.ts:147`), so `new HttpError(200, …)` is "answered" with 200.
    - `ValidationError` is detected with `instanceof` only (`errorFormat.ts:72`), so a second module copy produces a 500.
    - The `isHttpError` doc comment sits above `TooManyRequestsError` (`HttpError.ts:110-115`).
- **The admin `index.html` transform** (`adminSpa.ts:250-292`):
    - The title, favicon href, `basePath` and `panelPath` are interpolated without escaping. Only the i18n JSON escapes `<`.
    - The settings are an **inline `<script>` with no nonce**, so a `contentSecurityPolicy` with `script-src` that lacks `'unsafe-inline'` (or a hash) breaks the admin client.
    - The production HTML is built once and cached (`:109-115`).
    - Asset URLs are rewritten only for double-quoted `src="./` / `href="./` (`:128`).
- **`resolveStaticFile` has lexical traversal protection only** (`staticFiles.ts:203-206`). `statSync` follows symlinks out of the root, and dotfiles are served. `requestPath` must already be URL-decoded. `InMemoryHttpAdapter` decodes with `decodeURIComponent` without a try (`InMemoryHttpAdapter.ts:126`), so a malformed `%` becomes an unshaped 500 `{ message }` (`:74-80`).
- **`BodyLimitTable` matching is exact and case-sensitive** (`bodyLimits.ts:11-17, 72-82`). A router that matches more loosely (Express is case-insensitive by default) gives such requests the default limit and no credentials pre-check. Bodyless methods are never recorded (`:38, 58`).
- **Reply edge cases:**
    - A second terminal call throws in development and only warns in production (`reply.ts:18-29`).
    - `json()` always overrides `Content-Type`. `json(undefined)` passes `undefined` to `sendBody` (`reply.ts:76`).
    - `cookie({ maxAge: <1000 })` emits `Max-Age=0`, which deletes the cookie (`cookies.ts:11`).
- **Response schemas** (`routeSchema.ts:99-123`) check only `json()` answers with a 2xx status, and only from the final handler. `send()`/`html()` and responses sent by middleware bypass the check. A 2xx status that isn't declared, or a body that doesn't match, is logged and answered as a 500.
- **OpenAPI:** nested `$defs` are added with `rewriteRefs(def, {})` (`openapi.ts:217`). When a def is renamed (for example `User2`) because of a name clash, refs _inside other defs_ still point to the old name.
- **The logger is a process-wide singleton** (`logger.ts:43-53`). With several panels in one process, the last `panel.logger()` call wins for core's `getLogger()`.
- **Security headers and HSTS are resolved once, at `start()`** (`Panel.ts:1718`), so `NODE_ENV` is read at that moment.
- **Express on a shared app** (`new ExpressAdapter({ app })`) sets CORS, `trust proxy` and global security headers only when it owns the app (`ExpressAdapter.ts:141-157, 212-213`). Mention this when changing `AdapterInitContext`.
- **`createTestClient` ignores the cookie `Path`** and sends every jar cookie on every request (`testClient.ts:107`). It sets `Origin` to its own base URL so cookie writes pass the CSRF check (`:106`). `post`/`put`/`patch` default the body to `{}`.

## Tests

The core HTTP tests run on `InMemoryHttpAdapter`. Run one with `npx vitest run test/<name>.test.ts`.

- **Contract suite:** `httpContract.inMemory.test.ts` runs the full contract suite on the reference adapter. It covers request mapping, cookies, redirects, error mapping, precedence, static files and precompression, untrusted mounts, body limits, `requiresCredentials`, request ids, trustProxy, security headers, CORS and the admin SPA at `/` and `/admin` (`src/http/testing/contractSuite.ts:409-1030`).
- **Adapter packages** run the same suite from `packages/<pkg>/test/contractSuite.test.ts` (express, fastify, hapi, koa; nestjs has `integration.test.ts`). They import `@maxal_studio/kratosjs/testing`, which resolves to `dist/http/testing` (`package.json` exports), so core must be compiled first. Run them with `npm test -w @maxal_studio/kratosjs-express`.
- **Focused tests:**
    - `bodyLimitTable`, `clientIp`, `crossSiteWrites`, `httpErrorBrand`, `httpReply`
    - `panelHttp`, `panelHttpOptions`, `panelNotFound`, `requestLifecycle` (`onResponse`, access log, `requestIdHeader`, `formatError`)
    - `rateLimitStoreOutage`, `routeSchema` (schemas, `rateLimit`, `openapi`), `routeLayer` (auth options, `requireAuth`/`optionalAuth`, `adminRoute`/`registerRoute` parity)
    - `controllerErrors`, `perfStaticCaching`, `mediaSecurity` (untrusted headers), `adminSpaDist`, `adminSpaI18n`, `adminSpaPanelPath`, `startWarnings`, `testClient`, `authRefreshCookie`
- There is no dedicated unit test for `resolveSecurityHeaders`, `withMemoryFallback` (only through `rateLimitStoreOutage`), `stripPrototypeKeys` (only through the contract suite) or `applyServerTimeouts` (only through the contract suite).

Related docs: `panel.md` (route registration, `start`/`stop`), `auth.md` (auth middleware, login limits, refresh cookie), `views.md` (`composeRoute`, view replies, `csrfProtection`), `controllers.md` (panel API handlers), `media.md` (upload routes, private files), `validation.md`, `i18n.md`.
