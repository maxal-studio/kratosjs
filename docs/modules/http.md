# HTTP layer

## Purpose

`src/http/` is the framework-neutral HTTP contract. Core composes every route into one function (`KratosHandler`) and hands adapters a flat, ordered route table. An adapter package (`packages/kratosjs-express`, `-fastify`, `-hapi`, `-koa`, `-nestjs`) only translates native request/response objects into `KratosRequest` and a `ReplyDriver`. It also owns body parsing, CORS, static serving and the admin SPA mount. Auth, ORM context, rate limits, validation, error shaping and lifecycle hooks are all inside the composed handler.

## Files

| Path                            | Role                                                                                                                                                                                 |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/http/KratosHttpAdapter.ts` | Abstract adapter class. Defines the driving order (init → useStatic → registerRoute → serveAdminSpa → listen)                                                                        |
| `src/http/types.ts`             | `KratosRequest`, `KratosReply`, `KratosMiddleware`, `RouteDefinition`, `StaticMount`, `AdapterInitContext`, `ReplyDriver`, `CorsOptions`                                             |
| `src/http/pipeline.ts`          | `composeHandler` (middleware engine), `composePanelHandler`, `buildPanelRouteTable` (the panel's own API routes)                                                                     |
| `src/http/lifecycle.ts`         | `withRequestLifecycle`: X-Request-Id, the reply's security-header set, `allowIps` (again), in-flight tracking, `onResponse`, access log                                              |
| `src/http/context.ts`           | `buildRequestContext`, `withEm` (lazy `context.em`), `continueWithUser`                                                                                                              |
| `src/http/request.ts`           | `buildKratosRequest`, `stripPrototypeKeys`, `parseByteSize`, request-id and forwarded-origin logic                                                                                   |
| `src/http/reply.ts`             | `createReply(driver)`: status, headers, cookies, terminal methods, double-send guard; per-answer security headers, JSON `no-store`                                                   |
| `src/http/cookies.ts`           | `serializeCookie`, `serializeClearCookie`, `parseCookieHeader`                                                                                                                       |
| `src/http/credentials.ts`       | `hasAuthCredentials(headers, spec)`, `CredentialSpec`, `MISSING_CREDENTIALS` (presence check of the route's guards' cookies/bearer, before the body)                                 |
| `src/http/crossSite.ts`         | `isCrossSiteWrite`, `writeOrigin` (`same`/`cross`/`missing`), `isUnsafeMethod`, `trustedOriginsOf` (Origin half of CSRF)                                                             |
| `src/http/securityHeaders.ts`   | `resolveSecurityHeaders` (every answer), `resolveDocumentSecurityHeaders` / `documentCsp` (HTML), `API_CSP`, `SecurityHeaderSet`                                                     |
| `src/http/bodies.ts`            | `classifyRequestBody`, `declaresBodyOver`, `parseFormBody`, `readRawBody`, `requestHasBody`, `mediaTypeOf`, `FORM_CONTENT_TYPE`, `BODY_TOO_LARGE`                                    |
| `src/http/clientIp.ts`          | `compileTrustProxy`, `compileAddressList`, `compileClientFilter` (`allowIps`), `trustsEveryAddress`, `resolveClientIp`, `normalizeAddress`                                           |
| `src/http/bodyLimits.ts`        | `DEFAULT_BODY_LIMIT`, `DEFAULT_UPLOAD_BODY_LIMIT`, `BodyLimitTable`, `compileRoutePath`, `assertPortableRoutePath`                                                                   |
| `src/http/rateLimit.ts`         | `RateLimitStore`, `MemoryRateLimitStore`, `withMemoryFallback`, login-attempt limit defaults                                                                                         |
| `src/http/routeRateLimit.ts`    | `rateLimit()` middleware, `hitRateLimit`, `routeRateLimitStep`, `assertRateLimit`                                                                                                    |
| `src/http/routeMiddleware.ts`   | `adminRoute` marker, `requireAuth`, `optionalAuth`                                                                                                                                   |
| `src/http/HttpError.ts`         | `HttpError` plus 400/401/403/404/409/413/429/503 subclasses, `isHttpError` (Symbol brand)                                                                                            |
| `src/http/errorFormat.ts`       | `describeError`, `defaultErrorBody`, `buildErrorResponse`, `adapterErrors`, `bodyParserError`, `missingCredentialsResponse`                                                          |
| `src/http/errors.ts`            | `sendError`, `handleError`, `answeredError` (a WeakMap of the error each reply answered)                                                                                             |
| `src/http/staticFiles.ts`       | Content types, `untrustedFileHeaders`, cache-control rules, precompressed siblings, `resolveStaticFile`                                                                              |
| `src/http/adminSpa.ts`          | `AdminSpaService` (prod bundle, Vite dev server, `indexHeaders()`), `transformAdminIndexHtml`, `escapeHtml`, `scriptSafeJson`                                                        |
| `src/http/routeSchema.ts`       | `RouteSchema`, `validateRequestStep`, `withResponseSchemas`, `assertRouteSchema`                                                                                                     |
| `src/http/standardSchema.ts`    | The vendored Standard Schema v1 types, `isStandardSchema`, `issuePath`                                                                                                               |
| `src/http/openapi.ts`           | `buildOpenApiDocument` (used by `panel.openapi()`)                                                                                                                                   |
| `src/http/logger.ts`            | `KratosLogger`, `consoleLogger`, `silentLogger`, `childLogger`, global `getLogger`/`setLogger`                                                                                       |
| `src/http/serverOptions.ts`     | `ServerOptions`, `applyServerTimeouts`                                                                                                                                               |
| `src/http/testing/*`            | `InMemoryHttpAdapter` (reference adapter on bare `node:http`; listens on `127.0.0.1` unless `ctx.server.host`), `createTestClient`, `runHttpAdapterContractSuite`, `createStubPanel` |

The panel-side wiring lives in `src/Panel.ts` (`http()` :948, `isClientIpAllowed()` :978, `getSecurityHeaderSet()` :987, `route()` :1274, `start()` :1683, `stop()` :1852, `getRouteTable()` :2970, `viewsOnly()` :3007, `printRoutes()` :3024). Custom route composition is in `src/views/pipeline.ts` (`composeRoute` :204). See `panel.md` and `views.md`.

## Public API

**Package exports** (`package.json` "exports"): only `.` (`src/index.ts`) and `./testing` (→ `dist/http/testing/index.js`) expose HTTP code. There is no `./dist/http` subpath, so the `src/http/index.ts` barrel is reachable only through `src/index.ts`. The root barrel re-exports most of it. These are **not** re-exported at the root: `handleError`, `isHashedBuildAsset`, `isUniqueUploadName`, `acceptedPrecompressed`, `normalizePanelPath`, `ErrorReplyTarget`.

Root exports (`src/index.ts:20-104, 244-255`):

- Contract: `KratosHttpAdapter`, `createReply(driver): KratosReply`, `buildKratosRequest(init): KratosRequest`, `composeHandler(steps, handler): KratosHandler`, and the types (`HttpMethod`, `KratosRequest`, `KratosReply`, `KratosHandler`, `KratosMiddleware`, `KratosRouteHandler`, `KratosRequestInit`, `CookieOptions`, `CorsOptions`, `RouteDefinition`, `StaticMount`, `AdapterInitContext`, `ReplyDriver`, `PublicMetadata`).
- Adapter helpers: `parseByteSize`, `BodyLimitTable`, `compileRoutePath`, `assertPortableRoutePath`, `DEFAULT_BODY_LIMIT`, `DEFAULT_UPLOAD_BODY_LIMIT`, `hasAuthCredentials`, `MISSING_CREDENTIALS`, `contentTypeFor`, `untrustedFileHeaders`, `staticContentType`, `adminFileCacheControl`, `mountCacheControl`, `precompressedSibling`, `resolveStaticFile`, `IMMUTABLE_CACHE_CONTROL`, `NO_CACHE_CONTROL`, `applyServerTimeouts`, `compileTrustProxy`, `compileAddressList`, `compileClientFilter`, `resolveClientIp`, `serializeCookie`, `serializeClearCookie`, `parseCookieHeader`, `AdminSpaService`, `transformAdminIndexHtml`, `escapeHtml`, `scriptSafeJson`, `ADMIN_SETTINGS_ELEMENT_ID`; bodies: `classifyRequestBody`, `declaresBodyOver`, `parseFormBody`, `readRawBody`, `requestHasBody`, `mediaTypeOf`, `FORM_CONTENT_TYPE`, `BODY_TOO_LARGE`. Types `BodyRouteMatch`, `RequestBodyKind`, `RouteBodyType`, `ClientFilter`, `AdminClientSettings`.
- Errors: `HttpError(status, message, { code, details, cause, headers })`, `BadRequestError`, `UnauthorizedError`, `ForbiddenError`, `NotFoundError`, `ConflictError`, `PayloadTooLargeError`, `TooManyRequestsError(msg, { retryAfter })`, `ServiceUnavailableError(msg, { retryAfter })`, `isHttpError`, `sendError(reply, error, req?, { legacyErrorField? })`, `buildErrorResponse`, `describeError`, `defaultErrorBody`, `codeForStatus`, `adapterErrors`, `bodyParserError`, `missingCredentialsResponse`.
- Middleware: `rateLimit(rule)`, `hitRateLimit(req, reply, rule, subject)`, `adminRoute(panel, { auth? })`, `requireAuth(panel)`, `optionalAuth(panel)`.
- Misc: `resolveSecurityHeaders`, `resolveDocumentSecurityHeaders`, `documentCsp`, `API_CSP` (types `SecurityHeadersOptions`, `RouteSecurityHeaders`, `SecurityHeaderSet`), `MemoryRateLimitStore`, `withMemoryFallback`, `buildOpenApiDocument`, `isStandardSchema`, `consoleLogger`, `silentLogger`, `childLogger`, `getLogger`. Types: `RateLimitStore`, `RouteRateLimit`, `RouteSchema`, `SchemaRequest`, `StandardSchemaV1`, `ErrorFormatter`, `ErrorInfo`, `ErrorResponse`, `OnResponseHook`, `ResponseInfo`, `OpenApiOptions`, `ServerOptions`, `KratosLogger`, `TrustProxy`.

`@maxal_studio/kratosjs/testing` (`src/http/testing/index.ts`) exports `InMemoryHttpAdapter`, `runHttpAdapterContractSuite`, `createStubPanel`, `createTestClient` and their types. It must not import vitest (it ships as CJS). The caller passes `{ describe, it, expect, beforeAll, afterAll }` in `config.test` (`contractSuite.ts:22-28`).

### The adapter contract (`KratosHttpAdapter.ts:27-69`)

An adapter must implement `name`, `init(ctx)`, `registerRoute(def)`, `useStatic(mount)`, `serveAdminSpa(spa)`, `listen(port, cb?)`, `getPort()` (the real port after `listen(0)`), `close()` and `getNative()`. Its obligations, from `types.ts`:

- **`init`:** parse JSON with `ctx.bodyLimit`. Apply CORS per `ctx.cors` (`false` means no headers). Send `ctx.securityHeaders` (the API policy) on every response of an app the adapter owns (routes, static files, the admin client, preflights, early errors, 404s), on a shared app only on the panel's own answers; a header the handler sets wins. When `ctx.clientAllowed` is set (`allowIps`), call it first for the same set of requests, before any body is read, and answer `adapterErrors.ipNotAllowed()` (403). Optionally apply `ctx.trustProxy` to the framework. Call `ctx.notFound` last: always when the adapter owns the server, and only when `ctx.customNotFound` on a shared app (NestJS, `new ExpressAdapter({ app })`). Apply `ctx.server` (host plus `applyServerTimeouts`). See `types.ts:301-380`.
- **`registerRoute`:**
    - Keep registration order as match precedence.
    - Honour `route.bodyLimit` with a JSON 413, and never parse an over-limit body.
    - On `requiresCredentials` routes, answer `missingCredentialsResponse(...)` (401) before reading the body when `hasAuthCredentials(headers)` is false (`types.ts:227-270`).
    - Classify the body with `classifyRequestBody(method, headers, route.body)` (`bodies.ts:48-58`): `'unsupported'` (not JSON, or a form on a JSON route, or no `Content-Type`) → `adapterErrors.unsupportedMediaType()` (415) **before** reading; `'form'` (only `body: 'form'` routes) → read the raw body within the limit and `parseFormBody()` it (flat, string values). Never let the framework's own form/multipart parser fill a panel route's body. `BodyLimitTable.match()` returns `{ limit, requiresCredentials, body, matched }` for adapters that parse before routing (`bodyLimits.ts:60-104`).
    - Paths use literal segments and `:name` only.
- **Error shaping:** send errors raised before the handler runs (body too large, invalid JSON, 415, missing credentials, `ip_not_allowed`) as `panel.errorResponse(adapterErrors.x(), kratosRequest)`. This applies the app's `formatError`, adds the `requestId` and `Cache-Control: no-store` (`errorFormat.ts:143-174`).
- **`useStatic`:** for `untrusted` mounts, add `untrustedFileHeaders`. For cache headers use `mountCacheControl` (`types.ts:261-276`).
- **`serveAdminSpa`:**
    - Production: serve `spa.adminDistDir` with `adminFileCacheControl`, plus a GET/HEAD catch-all, gated by `spa.shouldFallback()`, that sends `spa.getIndexHtml()` with `spa.indexHeaders()` (`adminSpa.ts:123-129`: `text/html`, `Cache-Control: no-cache`, the admin document CSP).
    - Development: mount `(await spa.createDevServer()).middlewares`, then a catch-all that serves `renderIndexHtml(originalUrl)`, also with `spa.indexHeaders()`.
- **`close`:** close what the adapter created only (an `{ app }` the user passed in stays open), plus the SPA dev server.
- **Per request:** call `buildKratosRequest({ method, url, protocol, host, ip, remoteAddress, params, query, body, headers, raw, panel })`, then `createReply(driver)`, then `await route.handler(req, reply)`. `ReplyDriver` = `setStatus`, `setHeader`, `appendHeader`, optional `getHeader`, `sendBody`, `raw` (`types.ts:373-387`). `InMemoryHttpAdapter.ts:428-456` (`NodeReplyDriver`) is the minimal template.

## Request pipeline (order of steps)

Startup (`Panel.start`, `Panel.ts:1683-1844`):

1. Plugins register.
2. The OpenAPI route is added (`:1715-1723`).
3. Production warnings: no auth; CORS `origin:true` + credentials.
4. Server i18n is built and the ORM is initialised.
5. Default assets (not under `viewsOnly()`) and the Views assets mount (`immutable`) are added.
6. The security-header set is resolved (`getSecurityHeaderSet()`, `:1795-1796`: `NODE_ENV` and the media adapters' origins are read now). `_routeTable = getRouteTable()` (`:1797`).
7. `adapter.init(ctx)` (`:1799`; `securityHeaders` = the `api` set, `clientAllowed` = `compileClientFilter(allowIps, trustProxyFn)` when set), then `useStatic` for each mount, then `registerRoute` for each route.
8. `AdminSpaService` is created with `documentHeaders` = the `admin` set, unless `viewsOnly()` (only the views dev server then) (it throws in production when there is no `dist/admin-client` or `dist/admin` build, or none in `panel.adminClient({ distDir })`'s folder, `adminSpa.ts` constructor).
9. `serveAdminSpa`, then `listen`.

Route table order (`Panel.ts:2970-2999`): every `panel.route()`/plugin route comes first, so custom routes beat `/:resource` patterns. The panel API from `buildPanelRouteTable` (`pipeline.ts:207-351`) follows (under `viewsOnly()` only its `auth` routes, `:2994`). Every handler is wrapped in `withRequestLifecycle`.

Per request, in reference-adapter order (`InMemoryHttpAdapter.ts:117-195, 292-343`; Express in `packages/kratosjs-express/src/ExpressAdapter.ts:141-225`):

1. Security headers (`ctx.securityHeaders`, the API set) are set on the native response.
2. `ctx.clientAllowed` → 403 `ip_not_allowed` (preflights, files and 404s included).
    - Then `isMalformedAddress(url)` → 400 `bad_address` (5.6, a server the adapter owns), before anything decodes the path.
3. CORS runs. An `OPTIONS` preflight is answered 204.
4. Routes are matched in table order.
5. `requiresCredentials` pre-check → 401 `missing_credentials`.
6. `classifyRequestBody` → 415 `unsupported_media_type` for a body that is not JSON (or not a form, on a `body: 'form'` route), unread.
7. The body is read up to the route limit (413 `payload_too_large`). JSON is parsed (400 `invalid_json`); a form is parsed flat (`parseFormBody`).
8. `buildKratosRequest` (`request.ts:41-97`):
    - Header names are lowercased and `path`/`url` are split.
    - `protocol`/`host` come from `X-Forwarded-Proto`/`-Host` only when the socket is a trusted proxy (`forwardedOrigin`). Both the forwarded and the request's own Host must match `VALID_HOST` (letters, digits, `.`, `-`, `:`, IPv6 brackets); a Host with URL delimiters leaves `req.host` undefined (koa GHSA-hmmp-q352-cg4j, all adapters; `test/requestHost.test.ts`).
    - `ip` is resolved via `trustProxy` (`:154-158`).
    - Prototype keys are stripped from the body (`:136-151`).
    - Cookies are parsed and `id` is set from the trusted request-id header or a UUID (`:10-32`). `log` is created lazily.
9. `withRequestLifecycle` (`lifecycle.ts:26-49`):
    - Sets `X-Request-Id`.
    - Gives the reply the panel's `SecurityHeaderSet` (`setReplySecurityHeaders`): `reply.json()`/`redirect()`/non-HTML `send()` add nothing over the adapter's API set, `reply.html()` and a `text/html` `send()` add the `document` set, and a route's `securityHeaders` option (set by `composeRoute`) changes either. A header the handler set itself wins (`reply.ts:31-46, 62-66`).
    - Checks `panel.isClientIpAllowed(clientAddressForAllowList(req))` again (403 `ip_not_allowed`). `clientAddressForAllowList` (`request.ts`) is the socket address resolved with the panel's own `trustProxy`, the one the adapters check; `req.ip` may be the framework's pick on a shared app whose `trust proxy` is on, so it is not used.
    - `reply.json()` also sets `Cache-Control: no-store` unless the handler set one (`reply.ts:123-130`, the line is `:127`).
    - Calls `panel.trackRequest`. While stopping it answers 503 `Connection: close`, `Retry-After: 5` (`Panel.ts:735-752`).
    - Runs the composed handler.
    - In `finally`: `release()`, then `panel.finishRequest` (the `onResponse` hooks, then the access log, `Panel.ts:757-776`).
10. The composed steps:
    - **Panel API** (`composePanelHandler`, `pipeline.ts:139-172`): `ormContextStep` → `localeContextStep` → `panel.getMiddleware()` (`panel.middleware([...])` plus `use()` with scope `all`/`panel`) → `authMiddleware` (required, only when auth is configured) or `optionalAuthMiddleware` → `resolveResourceStep` (404 `resource_not_found`) → `contextRunnerStep` → controller.
    - **`panel.route()`** (`views/pipeline.ts:203-298` plus `Panel.ts:1200-1270`): `ormContextStep` → `localeContextStep` → `use()` with scope `all`/`routes` → the `publicMetadata` step (if configured) → admin auth (`adminRoute` only; fails closed with 401 `auth_not_configured`) → `contextRunnerStep` → error catcher (`handleRouteError`, view-aware) → the `rateLimit` rules with `by: 'ip'` → `requireAuth`/`optionalAuth` (the `auth` option on non-admin routes) → user/function `rateLimit` rules → `validateRequestStep` → the user's middleware → the handler (wrapped by `withResponseSchemas` when `schema.response` is set).
11. `composeHandler` (`pipeline.ts:43-75`):
    - A step continues by awaiting `next()`. Calling `next()` twice throws.
    - The chain stops once `reply.sent` is true.
    - A thrown error goes to `sendError` unless the reply was already sent; in that case it is only logged.
12. Unmatched requests go to static mounts (GET/HEAD), then the SPA fallback (GET/HEAD under `panelPath`), then `ctx.notFound` (`Panel.buildNotFoundHandler`, `Panel.ts:1202-1212`). That handler uses `panel.notFound()` outside the API base path and otherwise answers a JSON 404 `Cannot <METHOD> <path>`. It is also lifecycle-wrapped.

## Extension points & hooks

- `panel.use(mw, { scope: 'all' | 'panel' | 'routes', after?: 'auth' })` (`Panel.ts`) runs after the ORM and locale steps and **before auth**; with `after: 'auth'` (5.1, Gamnoid E0) it runs after auth instead and sees `req.auth` with its session: panel API → after `contextRunnerStep` (`composePanelHandler`, `getAfterAuthMiddleware('panel')`); `panel.route()` → `afterAuthUseStep()`, which `route()` puts between the route's auth and its `freshAuth`/per-user limits/validation (read at request time, so a later `use()` counts; on `adminRoute` routes the admin auth step already ran in `composeRoute`). A request auth refused (401) never reaches it. Test: `test/useAfterAuth.test.ts`. It reaches the panel API and `panel.route()` answers (and a `panel.notFound()` page) only: not static files, the admin shell, CORS preflights, early adapter errors (413/415/401/403) or the default JSON 404. Headers for everything belong in `panel.http({ securityHeaders: { extra } })`. `panel.middleware([...])` (`:622`) replaces the list of panel-API-only middleware.
- `panel.onResponse((req, reply, { statusCode, durationMs, error? }) => …)` (`:682`) fires after every lifecycle-wrapped route and the not-found handler, after the response is sent. A hook that throws is logged and does not stop the other hooks. `error` is whatever `sendError` recorded on the reply (`errors.ts:24-29, 47-54`).
- `panel.http({ formatError })` takes `(info: ErrorInfo, req?) => body` (`errorFormat.ts:10-42`). It applies to every core error answer, including adapter-level ones. If the formatter throws, or its result can't be serialised, the default body is used (`:146-156`).
- `panel.logger(logger | false)` (`Panel.ts:703`). Every request gets `req.log` (a child with `requestId`).
- `panel.http({ rateLimitStore })` takes a `RateLimitStore` (`increment`, `get`, `reset`, optional `decrement`). It is auto-wrapped with `withMemoryFallback` (`Panel.ts:920-928`).
- Route options: `{ auth, bodyLimit, body, securityHeaders, schema, rateLimit, openapi }` (`src/views/types.ts:165-210`). `body: 'form'` lands in `RouteDefinition.body`; `securityHeaders` (`RouteSecurityHeaders`: `contentSecurityPolicy` string or `base => string`, `frameOptions`, `referrerPolicy`, `extra`) is applied by `composeRoute` (`views/pipeline.ts:283`). `panel.openapi({ info, path, include, toJSONSchema, errorSchema, securitySchemes, version })` (`Panel.ts:653`). The document is built once, on its first request (`Panel.ts:1640-1647`).
- Adapters may read `RouteDefinition.source` (`'panel' | 'auth' | 'plugin' | 'app'`) for debugging.

## Config (`panel.http(options)`, `Panel.ts:158-224, 948-972`)

| Option                                                            | Default                                                                                                                                                                                                                                    | Where the default is set                                                               |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| `bodyLimit`                                                       | `'1mb'`                                                                                                                                                                                                                                    | `bodyLimits.ts:5`, applied at `Panel.ts:1803`                                          |
| `uploadBodyLimit`                                                 | `'50mb'` (the media upload routes)                                                                                                                                                                                                         | `bodyLimits.ts:8`, `Panel.ts:1071`                                                     |
| `cors`                                                            | `false`                                                                                                                                                                                                                                    | `Panel.ts:1804`                                                                        |
| `trustProxy`                                                      | unset (`req.ip` = the connection's address)                                                                                                                                                                                                | compiled eagerly at `Panel.ts:963-965` (throws on a bad CIDR)                          |
| `allowIps`                                                        | unset (every client). IPs, CIDRs, `loopback`/`linklocal`/`uniquelocal`; 403 `ip_not_allowed` otherwise; refused with `trustProxy: true` or a `/0` range (`trustsEveryAddress`) by `http()` (`Panel.ts:952-959`), whichever call sets which | compiled at `Panel.ts:966-969` (`compileAddressList`), filter at `:1806`               |
| `rateLimitStore`                                                  | `new MemoryRateLimitStore()`                                                                                                                                                                                                               | `Panel.ts:257`                                                                         |
| `securityHeaders`                                                 | the headers below; `false` sends none                                                                                                                                                                                                      | `securityHeaders.ts:102-155`, resolved at `Panel.ts:987-998` (start: `:1795`)          |
| `formatError`                                                     | `{ message, code, details?, field?, rule?, messageKey?, params?, requestId? }`                                                                                                                                                             | `errorFormat.ts:112-123`                                                               |
| `requestIdHeader`                                                 | `x-request-id`, trusted only from a trusted proxy, when `trustProxy` is set (not `false`/`0`); otherwise always a UUID. A string is read from any client; `false` always generates                                                         | `Panel.ts:715-729`, `request.ts:10-32` (accepted pattern `/^[A-Za-z0-9._:-]{1,128}$/`) |
| `accessLog`                                                       | `false` (one `info` line per request)                                                                                                                                                                                                      | `Panel.ts:765-774`                                                                     |
| `host` / `requestTimeout` / `headersTimeout` / `keepAliveTimeout` | Node defaults                                                                                                                                                                                                                              | passed as `ctx.server` at `Panel.ts:1810-1815`, applied by `serverOptions.ts:20-28`    |

Default security headers. Every answer (`resolveSecurityHeaders`, `securityHeaders.ts:102-131`), exactly:

- `X-Content-Type-Options: nosniff` (always sent unless the option is `false`)
- `X-Frame-Options: DENY`
- `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'` (`API_CSP`, `:58`; `frame-ancestors 'self'` with `frameOptions: 'SAMEORIGIN'`; `contentSecurityPolicy` replaces it)
- `Referrer-Policy: same-origin`
- `Cross-Origin-Opener-Policy: same-origin`
- `Strict-Transport-Security: max-age=15552000`, only when `NODE_ENV=production` (`hsts: true` forces it, a string sets the value)
- plus anything in `extra`, which overrides the above

Each header except nosniff can be set to `false`. JSON answers and every error answer also get `Cache-Control: no-store` unless one was set (`reply.ts:127`, `errorFormat.ts:172`).

HTML documents (`documentCsp`, `:73-90`; `resolveDocumentSecurityHeaders`, `:138-153`) replace the CSP with `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: <imgOrigins>; media-src (the same); connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`:

- `imgOrigins`: every media adapter's `getContentOrigins()` (`MediaAdapter.ts`: default `[]`; S3: `publicUrl`'s origin plus the endpoint and `https://<bucket>.<host>` unless `forcePathStyle`, or `https://<bucket>.s3.<region>.amazonaws.com`; Local: an absolute `publicUrl`'s origin).
- While the Vite dev server serves the pages: `script-src 'self' 'unsafe-inline'` (the React refresh preamble), `connect-src 'self' ws: wss:` (HMR) and `worker-src 'self' blob:` (Vite's client pings a restarted server from a `SharedWorker` made from a blob: URL). `Panel.start()` sets `_devServer` = admin client served or views active, in `runtimeMode()` 'development' (`src/http/mode.ts`: anything but `NODE_ENV=production`, so `tsx watch` with NODE_ENV unset counts), and passes it as `development`. `AdminSpaService` and `ViewService` default their mode from the same `runtimeMode()`. Before start() (and with no dev server: admin client off, no views) the policy is strict. Called directly, `resolveDocumentSecurityHeaders` defaults `development` to `runtimeMode(env) === 'development'`. Until 5.1.2 it relaxed only on `NODE_ENV=development` exactly, so `npm run dev` apps got the strict policy and an admin entry with its own components rendered blank (`@vitejs/plugin-react can't detect preamble`). Tests: `test/panelHttpSecurity.test.ts` "follows the Vite dev server".
- `frameOptions: 'SAMEORIGIN'` → `frame-ancestors 'self'`.
- The admin shell's set (`admin`) adds `'unsafe-eval'` to `script-src`: the client compiles serialized resource functions with `new Function` (`packages/kratosjs-react/src/runtime/serializedFunctions.ts`). Views and `reply.html()` use the `document` set without it.
- `adminCsp(base)` returns the policy for both sets, or `false` for none.

`Panel.getSecurityHeaderSet()` caches `{ api, document, admin }`; `http({ securityHeaders })` clears it and `start()` rebuilds it.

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
- **Test servers listen on loopback (W7).** `InMemoryHttpAdapter` defaults to `127.0.0.1`, and the contract suite starts every adapter with `server: { host: '127.0.0.1' }` / `panel.http({ host: '127.0.0.1' })`: on macOS a server on the wildcard address shares its port with a later bind on `127.0.0.1`, which then answers the test client's `127.0.0.1` requests (another vitest worker's server: a 404 for `/auth/csrf`). Tests: `test/testServerHost.test.ts`, the auth contract's "listens on 127.0.0.1". Production adapters keep the framework default (every address).
- **Static vs route precedence differs between adapters.** `InMemoryHttpAdapter` matches routes before static mounts (`InMemoryHttpAdapter.ts:136-145`). Express mounts `useStatic` middleware before `registerRoute` (Panel calls them in that order, `Panel.ts:1818-1823`), so a file that exists in a mount wins over a route on the same path there.
- **`rateLimit()` with no `name` uses `'global'`** (`routeRateLimit.ts:74`). Two unnamed `rateLimit()` middlewares share one counter, so each request counts twice. Route-option limits default their name to `"METHOD path"`, with `#i` appended when there are several rules (`Panel.ts:1240`).
- **`by: 'user'`** counts per `(user source, id)` (`req.auth`), so user 1 of two sources are two counters. **Inside `panel.use()` it quietly counts by IP**: `use()` middleware runs before auth, so `req.auth` is unset and `subjectOf` falls back to `ip:` (`routeRateLimit.ts:23-24`); `panel.use(limit, { after: 'auth' })` (5.1) counts per user. A missing `req.ip` puts every client in one bucket, `ip:unknown`. On `adminRoute` routes the admin auth step runs _before_ the route's IP limits (`views/pipeline.ts:225-241` vs `Panel.ts:1240-1260`), so failed-auth requests are not counted.
- **Rate-limit outages:**
    - `withMemoryFallback` counts locally while the store is failing. Once the store answers again, it adds the local count to the shared one (`rateLimit.ts:141-153`).
    - `onError` is rate-limited to once a minute.
    - `hitRateLimit` still allows the request if the store throws (`routeRateLimit.ts:41-46`).
    - `decrement` touches only the shared store once it answers, so a hit counted in memory during the outage is not taken back (`rateLimit.ts:168-175`).
- **The pre-body credential check only tests presence** (`requiresCredentials`: `true` = any `kratos_*_session` cookie or a bearer; a `CredentialSpec` = only the route's guards' cookie names / bearer). The credential is verified later by the auth step.
- **CSRF** (5.0, see `auth.md`): cookie-session writes need the session's `X-Kratos-CSRF` token and a same-site `Origin`/`Sec-Fetch-Site`. `same-site` (a sibling subdomain) is refused unless the `Origin` is in the CORS allow-list with `credentials: true`. A cookie write with neither `Sec-Fetch-Site` nor `Origin` is refused (4.x let it pass). Bearer requests are not affected.
- **`sendError`/`handleError` without `req`** take the panel from the AsyncLocalStorage request context (`errors.ts:37-41`). Outside that context `formatError` is ignored and the default body is sent.
- **Error classification:**
    - `isHttpError` checks the Symbol brand, which works across module copies. A genuine `HttpError` instance skips the 400–599 range check (`HttpError.ts:147`), so `new HttpError(200, …)` is "answered" with 200.
    - `ValidationError` is detected with `instanceof` only (`errorFormat.ts:72`), so a second module copy produces a 500.
    - The `isHttpError` doc comment sits above `TooManyRequestsError` (`HttpError.ts:110-115`).
- **The admin `index.html` transform** (`transformAdminIndexHtml`, `adminSpa.ts:313-353`):
    - The title and favicon href are HTML-escaped (`escapeHtml`, `:273`).
    - The settings `{ apiBasePath, panelPath, title?, i18n }` (`AdminClientSettings`, `:294`) are JSON in `<script type="application/json" id="kratos-settings">`, written with `scriptSafeJson` (`:283`: `<`, `>`, `&`, U+2028/2029 as `\uXXXX`). No inline script runs, so the shell's `script-src 'self' 'unsafe-eval'` holds without `'unsafe-inline'`. The React client reads it with `readAdminSettings()` (`packages/kratosjs-react/src/utils/adminSettings.ts`), never the old `window.__KRATOS_*__` globals. Placeholders are replaced with a function (`replacePlaceholder`), so `$'`, `$&` in a title or catalog value stay text.
    - A custom shell that still sets the globals with an inline `<script>` is blocked by the default policy: widen it with `securityHeaders.adminCsp`.
    - The production HTML is built once and cached (`getIndexHtml`, `:135`).
    - Asset URLs are rewritten only for double-quoted `src="./` / `href="./`.
- **`resolveStaticFile` has lexical traversal protection only** (`staticFiles.ts:203-206`). `statSync` follows symlinks out of the root, and dotfiles are served. `requestPath` must already be URL-decoded. `InMemoryHttpAdapter` decodes with `decodeURIComponent` without a try (`InMemoryHttpAdapter.ts:126`), so a malformed `%` becomes an unshaped 500 `{ message }` (`:74-80`).
- **`BodyLimitTable` matches case-insensitively, trailing slash optional** (`bodyLimits.ts`, `add()`), like Express's and @koa/router's default matching. It used to be case-sensitive: `POST /API/AUTH/LOGIN` reached the route with the defaults (Koa parsed a form body, no 415, no early 401). It must match at least what the router matches; matching more only refuses more. Bodyless methods are never recorded. Tested by the contract suite ("every spelling") and `bodyLimitTable.test.ts`.
- **Reply edge cases:**
    - A second terminal call throws in development and only warns in production (`reply.ts:18-29`).
    - `json()` always overrides `Content-Type`. `json(undefined)` passes `undefined` to `sendBody` (`reply.ts:76`).
    - `cookie({ maxAge: <1000 })` emits `Max-Age=0`, which deletes the cookie (`cookies.ts:11`).
- **Response schemas** (`routeSchema.ts:99-123`) check only `json()` answers with a 2xx status, and only from the final handler. `send()`/`html()` and responses sent by middleware bypass the check. A 2xx status that isn't declared, or a body that doesn't match, is logged and answered as a 500.
- **OpenAPI:** nested `$defs` are added with `rewriteRefs(def, {})` (`openapi.ts:217`). When a def is renamed (for example `User2`) because of a name clash, refs _inside other defs_ still point to the old name.
- **The logger is a process-wide singleton** (`logger.ts:43-53`). With several panels in one process, the last `panel.logger()` call wins for core's `getLogger()`.
- **Security headers and HSTS are resolved once, at `start()`** (`Panel.ts:1795-1796`), so `NODE_ENV` and the media adapters' origins are read at that moment. An `AdminSpaService` built outside `start()` takes `panel.getSecurityHeaderSet().admin` (`adminSpa.ts` constructor).
- **A route's `frameOptions` changes `frame-ancestors` too** (`withFrameAncestors`, `reply.ts:32-50`): browsers follow the CSP over `X-Frame-Options`. A route `contentSecurityPolicy` function gets the policy with the frame-ancestors already changed. The panel-level `frameOptions: false` drops `X-Frame-Options` and the `frame-ancestors` directive from both policies (`frameAncestorsFor`, `securityHeaders.ts`).
- **Route `securityHeaders` cannot remove a header**: only truthy values are applied (`reply.ts:36-44`), and they reach only answers sent through `json`/`send`/`html`/`redirect` (not the adapter's early errors).
- **`adminCsp` applies to views too**: one function builds the `document` and the `admin` sets (`securityHeaders.ts:138-153`).
- **`allowIps` is checked twice**: by the adapter (socket + headers, before the body) and by `withRequestLifecycle` on `clientAddressForAllowList(req)` (`lifecycle.ts`). Both resolve the client from the socket with the panel's `trustProxy` function (never the framework's `trust proxy`). The lifecycle check is the only one on a shared app's panel not-found answer. An address that can't be resolved is refused (`clientIp.ts:80-92`).
- **Shared apps** (`new ExpressAdapter({ app })`, Fastify `{ app }`, NestJS): adapters set CORS, `trust proxy` and the global security-header/`allowIps` gate only when they own the app; on a shared app they gate each panel route, static mount and the admin client themselves (Express `admit()`/`panelGate()`, `ExpressAdapter.ts:250-275`). Mention this when changing `AdapterInitContext`.
- **`createTestClient` ignores the cookie `Path`** and sends every jar cookie on every request (`Secure`/`__Host-` cookies too, over http). It sets `Origin` to its own base URL, sends the CSRF token it learnt (from `/auth/csrf`, `/auth/login`, `/auth/me`) on writes and refetches it once on a 419. `login()` signs in through `/auth/login` (method `password` by default), `actingAs(user, { guard })` creates a session row directly, `withToken(token)` returns a bearer client. `post`/`put`/`patch` default the body to `{}`.

## Tests

The core HTTP tests run on `InMemoryHttpAdapter`. Run one with `npx vitest run test/<name>.test.ts`.

- **Contract suite:** `httpContract.inMemory.test.ts` runs the full contract suite on the reference adapter. It covers request mapping, cookies, redirects, error mapping, precedence, static files and precompression, untrusted mounts, body limits, `requiresCredentials`, request ids, 415 for non-JSON bodies (every path spelling the router matches) and flat form routes, 413 from a declared `Content-Length` before the body (`:876-931`), JSON `no-store` (`:933`), trustProxy, security headers on every kind of answer (HEAD, OPTIONS, 413, early 401, redirects, an unreadable file's error) and the escaped settings JSON (`:1037-1090`), CORS, the admin SPA at `/` and `/admin`, `allowIps` (`:1219-1334`), through a real Panel the document vs API policy, form routes and views `no-store` (`:1335-1418`), and `viewsOnly()` (`:1419`) (`src/http/testing/contractSuite.ts`).
- **Adapter packages** run the same suite from `packages/<pkg>/test/contractSuite.test.ts` (express, fastify, hapi, koa, nestjs: Nest on Express and Nest on Fastify, both real `NestFactory` apps; `ownsServer: false` skips CORS/404/server-settings tests; nestjs also keeps `integration.test.ts`). They import `@maxal_studio/kratosjs/testing`, which resolves to `dist/http/testing` (`package.json` exports), so core must be compiled first. Run them with `npm test -w @maxal_studio/kratosjs-express`.
- **Focused tests:**
    - `bodyLimitTable`, `clientIp`, `crossSiteWrites`, `httpErrorBrand`, `httpReply`, `panelHttpSecurity` (`allowIps`, document CSP, `adminCsp`, bodies, `viewsOnly()`)
    - `panelHttp`, `panelHttpOptions`, `panelNotFound`, `requestLifecycle` (`onResponse`, access log, `requestIdHeader`, `formatError`)
    - `rateLimitStoreOutage`, `routeSchema` (schemas, `rateLimit`, `openapi`), `routeLayer` (auth options, `requireAuth`/`optionalAuth`, `adminRoute`/`registerRoute` parity)
    - `controllerErrors`, `perfStaticCaching`, `mediaSecurity` (untrusted headers), `adminSpaDist`, `adminSpaI18n`, `adminSpaPanelPath`, `startWarnings`, `testClient`, `httpContract.inMemory` (with the auth section, `src/http/testing/authContract.ts`)
- There is no dedicated unit test for `resolveSecurityHeaders` (the document policy is unit-tested in `panelHttpSecurity`), `withMemoryFallback` (only through `rateLimitStoreOutage`), `stripPrototypeKeys` (only through the contract suite) or `applyServerTimeouts` (only through the contract suite).

Related docs: `panel.md` (route registration, `start`/`stop`), `auth.md` (guards, auth step, CSRF, login limits), `views.md` (`composeRoute`, view replies, `csrfProtection`), `controllers.md` (panel API handlers), `media.md` (upload routes, private files), `validation.md`, `i18n.md`.
