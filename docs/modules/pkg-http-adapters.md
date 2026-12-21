# HTTP adapter packages (express · fastify · hapi · koa · nestjs)

## Purpose

Each package turns one HTTP framework into a KratosJs server. An adapter only translates.
Core hands it a flat, ordered route table of fully composed handlers (auth, ORM context and
error handling are already inside them). The adapter maps native request/response objects to
`KratosRequest`/`KratosReply` and serves static mounts and the admin SPA. Express is the
default: core's "no adapter" error names it (`src/Panel.ts:1023-1027`), and so does the CLI
(`packages/kratosjs-cli/src/adapters.ts:21`).

## The contract (core, read first)

| Path                                   | Role                                                                                                                                                                                             |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/http/KratosHttpAdapter.ts:27`     | Abstract class: `init`, `registerRoute`, `useStatic`, `serveAdminSpa`, `listen`, `getPort`, `close`, `getNative`. Lifecycle is documented at lines 11-25.                                        |
| `src/http/types.ts:225`                | `RouteDefinition`: `method`, `path` (`:name` segments only, no wildcards), `handler`, `source`, `bodyLimit?`, `requiresCredentials?`                                                             |
| `src/http/types.ts:287`                | `AdapterInitContext`: `panel`, `basePath`, `panelPath`, `bodyLimit`, `cors`, `securityHeaders?`, `trustProxy?`, `notFound?`, `customNotFound?`, `server?`                                        |
| `src/Panel.ts:1712-1749`               | The mount sequence: `init` → `useStatic` (each mount) → `registerRoute` (table order = precedence) → `serveAdminSpa` (only if the admin client or dev views are on) → `listen`                   |
| `src/http/request.ts:41`               | `buildKratosRequest()`. Core derives the path, cookies, `ip` (trustProxy), forwarded proto/host and the request id, and strips prototype keys from the body.                                     |
| `src/http/errorFormat.ts:184`          | `bodyParserError()` maps a framework body error by status (413/415/400/422) to the panel error shape                                                                                             |
| `src/http/credentials.ts:9`            | `hasAuthCredentials()`, used for the early 401 on `requiresCredentials` routes                                                                                                                   |
| `src/http/adminSpa.ts:189,203,214`     | `shouldFallback` (GET/HEAD under the panel path), `isUnderPanelPath`, `assetRelativePath`. `createDevServer()` (line 136) is memoized.                                                           |
| `src/http/bodyLimits.ts:5,8,47`        | `DEFAULT_BODY_LIMIT='1mb'`, `DEFAULT_UPLOAD_BODY_LIMIT='50mb'`, `BodyLimitTable` (per-request limit lookup, used by express and koa)                                                             |
| `src/http/testing/contractSuite.ts:90` | `runHttpAdapterContractSuite()`, shipped as `@maxal_studio/kratosjs/testing`. Every adapter must pass it. `InMemoryHttpAdapter` (`src/http/testing/InMemoryHttpAdapter.ts:40`) is the reference. |

Defaults set in core (`src/Panel.ts:1716-1717`): `bodyLimit = httpOptions.bodyLimit ?? '1mb'`, `cors = httpOptions.cors ?? false`.

## Common layout per package

`packages/kratosjs-<fw>/src/index.ts` (exports plus a `get<Fw>App(panel)` escape hatch over `panel.getServer()`), `src/<Fw>Adapter.ts`, `src/driver.ts` (the `ReplyDriver` plus `toKratosRequest`), `test/contractSuite.test.ts`, and a `vitest.config.ts` with `include: test/**/*.test.ts` and `testTimeout 30s`/`hookTimeout 120s`. Every package has the peer dependency `@maxal_studio/kratosjs ^4.0.0`.

Each adapter takes an `app` option to mount onto an existing instance ("shared app"). Shared-app rules are the same everywhere:

- Security headers go only on panel routes.
- The panel `notFound` handler is installed only when `ctx.customNotFound`.

## Public API

| Package | Exports                                                                                                                                                                 |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| express | `ExpressAdapter`, `ExpressAdapterOptions { app? }`, `ExpressReplyDriver`, `toKratosRequest`, `getExpressApp`, type `Express` (`packages/kratosjs-express/src/index.ts`) |
| fastify | `FastifyAdapter`, `FastifyAdapterOptions { app?, bodyLimit? (deprecated) }`, `FastifyReplyDriver`, `toKratosRequest`, `getFastifyApp`, type `FastifyInstance`           |
| hapi    | `HapiAdapter`, `HapiAdapterOptions { app?, bodyLimit? (deprecated) }`, `HapiReplyDriver`, `toKratosRequest`, `getHapiApp`, type `HapiServer`                            |
| koa     | `KoaAdapter`, `KoaAdapterOptions { app? }`, `KoaReplyDriver`, `toKratosRequest`, `getKoaApp`, type `Koa`                                                                |
| nestjs  | `mountKratos(app, panel)`, `NestAdapter` (`packages/kratosjs-nestjs/src/index.ts`)                                                                                      |

## Body parsing at a glance

Every adapter parses JSON with the per-route limit and answers an over-limit body with a JSON 413. **No adapter configures an `application/x-www-form-urlencoded` or multipart parser.** `grep urlencoded` finds nothing in `src/` or `packages/*/src`. The views client always posts JSON (`packages/kratosjs-react/src/views/router.ts:190-191`). A no-JS HTML `<form>` post behaves differently per framework:

| Adapter | urlencoded body                                                                                                                                                                                       | Source                                        |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| express | not parsed, so `body` is `undefined` (only `express.json`)                                                                                                                                            | `ExpressAdapter.ts:175-180`                   |
| fastify | **415** (fastify has no form parser)                                                                                                                                                                  | `FastifyAdapter.ts:131-145`                   |
| hapi    | parsed (Hapi's built-in payload parsing)                                                                                                                                                              | `HapiAdapter.ts:177-179` sets `maxBytes` only |
| koa     | parsed (`@koa/bodyparser` defaults to `enableTypes ["json","form"]`, see `node_modules/@koa/bodyparser/dist/index.js:111`). Only `jsonLimit` is set, so form bodies use the library's own form limit. | `KoaAdapter.ts:232`                           |

---

## Fastify (`packages/kratosjs-fastify`) — most detail

Dependencies: `fastify ^5`, `@fastify/cors`, `@fastify/static`, `@fastify/middie`.

**Constructor** (`FastifyAdapter.ts:94-102`) creates the instance at once, so `getFastifyApp(panel)` works before `start()`. `fastify({ bodyLimit })` is passed only when the deprecated option is set.

**init** (`:106-154`):

- `notFound` = `ctx.notFound` if the adapter owns the app, or if `customNotFound` (`:110`).
- The deprecated `bodyLimit` option logs a warning and overrides `ctx.bodyLimit` (`:112-118`).
- Security headers: an `onRequest` hook on owned apps only (`:123-129`). **There are no `onSend` hooks anywhere in the package.** On a shared app the handler sets the headers (`:187`).
- On owned apps it replaces the `application/json` parser for Express parity: an empty body becomes `undefined`, invalid JSON sets `statusCode = 400` (`:131-145`). No other content-type parser is registered, so fastify's built-ins apply (JSON plus `text/plain`).
- CORS goes through `@fastify/cors` with `{ origin, credentials }` on owned apps when `cors !== false` (`:147-152`).

**registerRoute** (`:156-197`):

- Per-route `bodyLimit` comes from `route.bodyLimit` or the default (`:160`).
- `requiresCredentials` routes get an `onRequest` hook that sends the 401 before fastify reads the body (`:163-175`).
- A per-route `errorHandler` maps body errors (413/415/400) through `bodyParserError` into `panel.errorResponse` (`:178-184`).
- After the handler: if nothing was sent, it sends `''` (empty 200) so fastify's async contract does not hang (`:192-194`).

**useStatic** (`:199-222`) uses `@fastify/static` with `index:false`. `decorateReply` is set only for the first registration (`:205`). `preCompressed` is on unless the mount is untrusted. In `setHeaders`, untrusted mounts get `untrustedFileHeaders`, and `Cache-Control` comes from `mountCacheControl` on the path without `.br/.gz` (`servedRelativePath`, `:34-39`).

**serveAdminSpa** (`:224-257`):

- Production: `@fastify/static` under `panelPath` with `wildcard:false`, so there is one exact route per built file. Exact routes outrank `useStatic` `/prefix/*` wildcards (comment `:228-232`).
- Development: `middie` plus Vite `dev.middlewares` (`:251-253`).

**Not-found handler** (`:263-296`): fastify has a single `setNotFoundHandler`. In order:

1. SPA shell for `shouldFallback` GET/HEAD, with `Cache-Control: NO_CACHE_CONTROL`.
2. The panel `notFound` (an empty 404 if it never responds).
3. A JSON `NotFoundError` in the panel shape.

It is installed once, from `serveAdminSpa` or `listen`. It is skipped when there is neither an SPA nor a `notFound` (`:265`).

**listen** (`:298-303`) calls `applyServerTimeouts(app.server)` and listens on host `serverOptions.host ?? '0.0.0.0'`.

**driver.ts**: `appendHeader` relies on fastify appending repeated `set-cookie` itself (`driver.ts:33-36`). `sendBody` passes the string/Buffer through without serialization (`:47-51`). `toKratosRequest` takes the protocol from `socket.encrypted` and passes `request.ip` plus `remoteAddress`; core applies trustProxy (`:57-76`).

Route precedence: find-my-way ranks static segments above `:param` segments, so custom `/greet` beats `/:resource` (class doc `:66-68`).

## Express (`packages/kratosjs-express`)

- Dependencies: `express ^5`, `cors`.
- `init` (`ExpressAdapter.ts:133-196`):
    - Security-header middleware on owned apps only (`:143-149`).
    - `app.set('trust proxy', ctx.trustProxy)` on owned apps only (`:152-154`).
    - CORS on owned apps (`:156-158`).
    - **Always** (owned or shared) a global JSON middleware. It looks up the limit per request in `BodyLimitTable`, answers the early 401 for `requiresCredentials`, and caches one `express.json({limit})` per limit (`:160-181`).
    - An error middleware maps `entity.too.large`/`entity.parse.failed` to panel errors (`:183-195`).
- `registerRoute` (`:207-217`): `app[method](path, ...)` in table order.
- `useStatic`/SPA: `staticFiles()` (`:34-85`) adds a precompressed-sibling middleware before `express.static` (skipped for untrusted mounts).
    - Production SPA: `express.static` under `panelPath` with `redirect:false`, plus a fallback middleware (`:232-252`).
    - Development: Vite middlewares, then a fallback scoped on `req.originalUrl`, because Vite strips the base (`:255-271`).
- `listen` (`:274-291`) appends the panel `notFound` last (only once), then `app.listen(port[, host])` and `applyServerTimeouts`.

## Hapi (`packages/kratosjs-hapi`)

- Dependencies: `@hapi/hapi ^21`, `@hapi/inert`.
- Hapi handlers return their response. `HapiReplyDriver` records status, headers and body, and `toResponse()` replays them, writing one `set-cookie` per value (`driver.ts:15-73`). A Hapi `null` payload becomes `undefined` (`driver.ts:94`).
- `toHapiPath` rewrites `:name` to `{name}` (`HapiAdapter.ts:63-65`).
- Routes are tagged `app: { kratos: true }` and `cors:false`. GET routes get no payload options. `requiresCredentials` uses an `onPreAuth` extension, which runs before the payload is read (`:166-209`).
- `useStatic` registers a `GET {urlPath}/{param*}` route and serves through `resolveStaticFile` and inert (`:211-232`).
- Development SPA: Vite middlewares run in `onRequest` against the raw req/res and return `h.abandon` when Vite answers. The original pathname is saved first (`:237-252`).
- Everything else happens in one `onPreResponse` (`:259-304`), in this order:
    1. SPA/asset fallback on a 404.
    2. Boom body errors on kratos routes are mapped to the panel shape.
    3. Panel `notFound` on a Boom 404.
    4. CORS plus security headers.
- CORS is hand-rolled to reflect the origin, set `Vary: Origin` and add credentials (`:351-381`).
- `listen` sets `server.settings.port/host`, then `applyServerTimeouts(server.listener)` and `server.start()` (`:383-389`).

## Koa (`packages/kratosjs-koa`)

- Dependencies: `koa ^3`, `@koa/router`, `@koa/bodyparser`.
- Routes and static mounts are buffered. The whole stack is built in `listen()` → `assembleMiddleware()` (`KoaAdapter.ts:183-217`), in this order:
    1. Security headers (owned apps).
    2. Body parser.
    3. CORS.
    4. `router.routes()`.
    5. Static mounts.
    6. Vite dev middleware or production assets.
    7. SPA fallback.
    8. Panel `notFound`.
- The body middleware uses `BodyLimitTable`, the early 401, and one `bodyParser({ jsonLimit, encoding })` per limit. Body errors go through `bodyParserError` (`:220-249`).
- CORS is hand-rolled and also answers preflight `OPTIONS` with `Access-Control-Request-Method` as a 204 (`:258-271`).
- Static files go through `serveFileFrom()` with `resolveStaticFile` (`:63-86`).
- `getKoaApp(panel)`: raw middleware must be added before `start()`, and it runs ahead of the panel stack (`src/index.ts:9-29`).

## NestJS (`packages/kratosjs-nestjs`)

- Peer dependencies: core `^4.0.0`, `@nestjs/common`/`@nestjs/core` `^10 || ^11`, and optionally `kratosjs-express` / `kratosjs-fastify`.
- `mountKratos(app, panel)` (`src/mount.ts:38-49`):
    - Detects the platform from `httpAdapter.getType()`, falling back to "has `.inject()`" (`:56-58`).
    - Dynamically imports the matching inner adapter with `{ app: instance }` (`:60-82`).
    - Sets `panel.httpAdapter(new NestAdapter(app, inner))`, then calls `panel.start(0)`.
- Call it after `NestFactory.create(..., { bodyParser: false })` and before `app.listen()` (doc example `:22-28`).
- `NestAdapter` (`src/NestAdapter.ts`) delegates every phase. `listen()` is a no-op (`:74-76`). `init` drops `notFound`/`customNotFound` and warns if `panel.notFound()` was configured (`:46-56`). `getPort()` reads `app.getHttpServer().address()` (`:89-95`).

## Gotchas

- **Fastify shared app keeps fastify's own JSON parser.** The empty-body JSON replacement runs only when the adapter owns the app (`FastifyAdapter.ts:131`). So on Nest-Fastify or `new FastifyAdapter({ app })`, a `Content-Type: application/json` request with an empty body gets a 400.
- **NestAdapter.close() closes the Nest-owned Fastify instance.** `NestAdapter.close()` calls `inner.close()` (`NestAdapter.ts:78-83`), whose comment says it never closes the host app. But `FastifyAdapter.close()` always calls `this.app.close()` (`FastifyAdapter.ts:305-308`), even when `ownsApp` is false. The Express inner adapter only closes a server it started (`ExpressAdapter.ts:293-301`). This looks like a bug.
- **Nest on Fastify: SPA not-found collision.** The SPA still installs `setNotFoundHandler` on a shared app whenever an SPA exists (`FastifyAdapter.ts:265`), which can collide with Nest's handler. This is acknowledged in `mount.ts:32-36`. The Nest integration test covers Express only (`packages/kratosjs-nestjs/test/integration.test.ts:77`), and its comment "own JSON parser (50mb)" (`:56`) is stale: the default is 1mb (`src/http/bodyLimits.ts:5`).
- **Express installs its JSON parser on shared apps too.** The global JSON middleware is registered even for `new ExpressAdapter({ app })` (`ExpressAdapter.ts:163`), so the host app's own routes get KratosJs JSON parsing and the panel default limit. Under Nest, keep `bodyParser:false`.
- **Hapi applies CORS on shared servers.** `applyCors` runs for every response, with no ownership check (`HapiAdapter.ts:301,351-353`). But the option doc says CORS is the host's responsibility (`:46-50`).
- **Hapi has no preflight handling.** No `OPTIONS` route or answer exists in the Hapi adapter. Koa answers preflights (`KoaAdapter.ts:260-269`) and the express/fastify CORS libraries do too. The contract suite only checks a simple GET with `Origin` (`src/http/testing/contractSuite.ts:809-815`), so cross-origin non-simple requests to a Hapi panel are not covered.
- **Hapi on a shared server needs inert.** Inert is registered only when the adapter owns the server (`HapiAdapter.ts:159-164`). On a shared server the host must register `@hapi/inert`, or `h.file` in static/SPA serving fails.
- **A handler that never responds behaves differently per adapter.** Fastify sends an empty 200 (`FastifyAdapter.ts:192-194`) and so does Hapi (`driver.ts:16-18,50`). Express does nothing, so the request hangs (`ExpressAdapter.ts:210-216`). Koa falls back to its default 404 (`KoaAdapter.ts:150-154`).
- **Early answers on shared apps skip security headers.** On shared apps, the early 401 and body-error answers go out before the handler, which is where security headers are set. So they carry no security headers: Fastify `:170,183` vs `:187`, Express `:167,191` vs `:212`.
- **Koa specifics.** It reads static files fully and synchronously (`fs.readFileSync`, `KoaAdapter.ts:84`), which costs memory on large uploads. CORS and the body parser are installed on shared Koa apps too (`:193-194`). `router.allowedMethods()` is not used, so a wrong method gets a 404, not a 405.
- **Fastify default host.** The default host is `'0.0.0.0'` (IPv4 only, `FastifyAdapter.ts:301`). Express and Koa use Node's default, all interfaces (`ExpressAdapter.ts:288`, `KoaAdapter.ts:177`).
- **Raw routes must be registered before `start()`.** Fastify and Hapi forbid adding routes after listen (`kratosjs-fastify/src/index.ts:14-15`, `kratosjs-hapi/src/index.ts:14-15`).
- **Adapter tests use the built core.** `@maxal_studio/kratosjs` resolves through the workspace symlink to the repo root's `dist/` (root `package.json` `main: dist/index.js`, and `./testing` → `dist/http/testing`). Run a core build (`npm run build` at the root, which builds every package) before an adapter test can see a core change in `src/`.

## Build / test

From the repo root: `npm run build:express|build:fastify|build:hapi|build:koa|build:nestjs` (the root `package.json`, which wraps `npm run build -w <pkg>`).

Per package, the scripts are: `build` = `npm run clean && tsc -p tsconfig.json`, `clean` = `rm -rf dist`, `lint` = `eslint ./src`, `test` = `vitest run`.

Run one test file:

```bash
cd packages/kratosjs-fastify && npx vitest run test/contractSuite.test.ts
cd packages/kratosjs-nestjs && npx vitest run test/integration.test.ts
```

A new adapter needs only `runHttpAdapterContractSuite({ name, createAdapter, test: { describe, it, expect, beforeAll, afterAll } })` (see `packages/kratosjs-fastify/test/contractSuite.test.ts`).
