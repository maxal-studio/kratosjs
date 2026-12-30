# HTTP adapter packages (express · fastify · hapi · koa · nestjs)

## Purpose

Each package turns one HTTP framework into a KratosJs server. An adapter only translates.
Core hands it a flat, ordered route table of fully composed handlers (auth, ORM context and
error handling are already inside them). The adapter maps native request/response objects to
`KratosRequest`/`KratosReply` and serves static mounts and the admin SPA. Express is the
default: core's "no adapter" error names it (`src/Panel.ts:1093-1102`), and so does the CLI
(`packages/kratosjs-cli/src/adapters.ts:21`).

## The contract (core, read first)

| Path                                    | Role                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/http/KratosHttpAdapter.ts:27`      | Abstract class: `init`, `registerRoute`, `useStatic`, `serveAdminSpa`, `listen`, `getPort`, `close`, `getNative`. Lifecycle is documented at lines 11-25.                                                                                                                                                            |
| `src/http/types.ts:227`                 | `RouteDefinition`: `method`, `path` (`:name` segments only, no wildcards), `handler`, `source`, `bodyLimit?`, `requiresCredentials?`, `body?` (`'json'` default, `'form'`)                                                                                                                                           |
| `src/http/types.ts:301`                 | `AdapterInitContext`: `panel`, `basePath`, `panelPath`, `bodyLimit`, `cors`, `securityHeaders?` (the API set), `clientAllowed?` (`allowIps`, `ClientFilter` `:375`), `trustProxy?`, `notFound?`, `customNotFound?`, `server?`                                                                                        |
| `src/Panel.ts:1799-1843`                | The mount sequence: `init` → `useStatic` (each mount) → `registerRoute` (table order = precedence) → `serveAdminSpa` (only if the admin client is on and not `viewsOnly()`, or dev views are on) → `listen`                                                                                                          |
| `src/http/request.ts:41`                | `buildKratosRequest()`. Core derives the path, cookies, `ip` (trustProxy), forwarded proto/host and the request id, and strips prototype keys from the body.                                                                                                                                                         |
| `src/http/bodies.ts:48,69,85`           | `classifyRequestBody(method, headers, route.body)` → `'none' \| 'json' \| 'form' \| 'unsupported'`; `parseFormBody` (flat, first value wins, no prototype keys); `readRawBody(stream, limit)` (413 at once from a declared `Content-Length` over the limit, else drains past it); `declaresBodyOver(headers, limit)` |
| `src/http/errorFormat.ts:182,195`       | `adapterErrors` (`payloadTooLarge`, `invalidJson`, `unsupportedMediaType` 415, `ipNotAllowed` 403, `missingCredentials`); `bodyParserError()` maps a framework body error by status (413/415/400/422) to the panel shape                                                                                             |
| `src/http/credentials.ts:9`             | `hasAuthCredentials()`, used for the early 401 on `requiresCredentials` routes                                                                                                                                                                                                                                       |
| `src/http/adminSpa.ts:123,219,233,244`  | `indexHeaders()` (shell: HTML type, `no-cache`, the admin document CSP), `shouldFallback` (GET/HEAD under the panel path), `isUnderPanelPath`, `assetRelativePath`. `createDevServer()` (line 166) is memoized.                                                                                                      |
| `src/http/bodyLimits.ts:5,8,60`         | `DEFAULT_BODY_LIMIT='1mb'`, `DEFAULT_UPLOAD_BODY_LIMIT='50mb'`, `BodyLimitTable` (per-request lookup, used by express and koa; `match()` returns `{ limit, requiresCredentials, body, matched }`)                                                                                                                    |
| `src/http/testing/contractSuite.ts:107` | `runHttpAdapterContractSuite()`, shipped as `@maxal_studio/kratosjs/testing`. Every adapter must pass it. `InMemoryHttpAdapter` (`src/http/testing/InMemoryHttpAdapter.ts:35`) is the reference.                                                                                                                     |

Defaults set in core (`src/Panel.ts:1803-1806`): `bodyLimit = httpOptions.bodyLimit ?? '1mb'`, `cors = httpOptions.cors ?? false`, `securityHeaders` = `getSecurityHeaderSet().api`, `clientAllowed` only when `allowIps` is set.

## Common layout per package

`packages/kratosjs-<fw>/src/index.ts` (exports plus a `get<Fw>App(panel)` escape hatch over `panel.getServer()`), `src/<Fw>Adapter.ts`, `src/driver.ts` (the `ReplyDriver` plus `toKratosRequest`), `test/contractSuite.test.ts`, and a `vitest.config.ts` with `include: test/**/*.test.ts` and `testTimeout 30s`/`hookTimeout 120s`. Every package has the peer dependency `@maxal_studio/kratosjs ^4.0.0`.

Each adapter takes an `app` option to mount onto an existing instance ("shared app"). Shared-app rules are the same everywhere:

- Owned app: the security headers and the `allowIps` check run first, for every request (routes, static files, the admin client, preflights, 404s).
- Shared app: only on the panel's own answers (its routes, before the body is read; its static mounts; the admin client). The app's own routes keep their own headers and body parsers.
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

Panel routes take **JSON only** on every adapter: each one calls `classifyRequestBody(method, headers, route.body)` before reading, and answers `'unsupported'` (urlencoded, multipart, `text/plain`, a body without `Content-Type`) with `panel.errorResponse(adapterErrors.unsupportedMediaType(), req)` (415) without reading it. A `body: 'form'` route also reads `application/x-www-form-urlencoded`, parsed flat by core's `parseFormBody` within the route's limit. Over the limit: a JSON 413, answered from a declared `Content-Length` before the body is read (`declaresBodyOver`: Express's body-parser and Hapi would wait for the whole body). Requests with no body pass. Express and Koa look the route up in `BodyLimitTable`, which matches case-insensitively like their routers. On an app Koa owns, the first middleware catches errors and answers in the panel's shape with the security headers (Koa's own error answer removes every header). The views client always posts JSON (`packages/kratosjs-react/src/views/router.ts`).

| Adapter | Where the 415 / form read happen                                                                                                                                                      |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| express | the global body middleware (`ExpressAdapter.ts:171-210`): 415 `:191-199`; forms through `express.text({ type: FORM_CONTENT_TYPE, limit })` then `parseFormBody` (`:204-209, 237-244`) |
| fastify | the route's `onRequest` hook (`FastifyAdapter.ts:212-221`); form routes are registered in a scope whose urlencoded parser is `parseFormBody` (`:244-260`)                             |
| hapi    | the route's `onPreAuth` extension (`HapiAdapter.ts:246-252`); form routes use `payload: { parse: false, output: 'data' }` and `parseRawBody` (`:227, 259, 277-287`)                   |
| koa     | `bodyMiddleware` (`KoaAdapter.ts:255-263`); forms read with `readRawBody` (`:268-280`); JSON through `bodyParser({ enableTypes: ['json'] })` (`:281-286`)                             |

On a shared app a request no panel route matches (`BodyLimitTable.match().matched === false`) is left to the app (Express still runs its JSON parser for it, Koa its JSON-only parser, see Gotchas).

---

## Fastify (`packages/kratosjs-fastify`) — most detail

Dependencies: `fastify ^5`, `@fastify/cors`, `@fastify/static`, `@fastify/middie`.

**Constructor** (`FastifyAdapter.ts:102-110`) creates the instance at once, so `getFastifyApp(panel)` works before `start()`. `fastify({ bodyLimit })` is passed only when the deprecated option is set.

**init** (`:114-175`):

- `notFound` = `ctx.notFound` if the adapter owns the app, or if `customNotFound` (`:118`).
- The deprecated `bodyLimit` option logs a warning and overrides `ctx.bodyLimit` (`:120-126`).
- Security headers and `allowIps` (`admit()`, `:181-189`): an `onRequest` hook on owned apps (`:136-137`). On a shared app an `onRoute` hook adds the gate to the panel's static-mount and admin-bundle routes (`staticPrefixes`, `:138-150`); routes gate themselves in `registerRoute`.
- On owned apps it replaces the `application/json` parser for Express parity: an empty body becomes `undefined`, invalid JSON sets `statusCode = 400` (`:152-166`).
- CORS goes through `@fastify/cors` with `{ origin, credentials }` on owned apps when `cors !== false` (`:168-173`).

**registerRoute** (`:195-261`):

- Per-route `bodyLimit` comes from `route.bodyLimit` or the default (`:199`).
- One `onRequest` hook, before fastify reads the body (`:203-222`): the shared-app gate, the `requiresCredentials` 401, then the 415 for a body the route doesn't take.
- A per-route `errorHandler` maps body errors (413/415/400) through `bodyParserError` into `panel.errorResponse` (`:225-231`).
- After the handler: if nothing was sent, it sends `''` (empty 200) so fastify's async contract does not hang (`:239-241`).
- `body: 'form'` routes are collected and registered in one encapsulated scope that replaces the urlencoded parser with `parseFormBody` (`:244-260`), whatever parser the app or Nest installed.

**useStatic** (`:263-287`) uses `@fastify/static` with `index:false`. `decorateReply` is set only for the first registration (`:270`). `preCompressed` is on unless the mount is untrusted. In `setHeaders`, untrusted mounts get `untrustedFileHeaders`, and `Cache-Control` comes from `mountCacheControl` on the path without `.br/.gz` (`servedRelativePath`).

**serveAdminSpa** (`:289-323`):

- Production: `@fastify/static` under `panelPath` with `wildcard:false`, so there is one exact route per built file. Exact routes outrank `useStatic` `/prefix/*` wildcards (comment `:293-297`).
- Development: `middie` plus Vite `dev.middlewares` (`:317-319`).

**Not-found handler** (`installNotFoundHandler`): fastify has a single `setNotFoundHandler`. On an instance the adapter owns it does, in order:

1. SPA shell for `shouldFallback` GET/HEAD, with `spa.indexHeaders()` (shared app: gated first) (`:337-345`).
2. The panel `notFound` (an empty 404 if it never responds).
3. A JSON `NotFoundError` in the panel shape.

It is installed once, from `serveAdminSpa` or `listen`. It is skipped when there is neither an SPA nor a `notFound`. On a **shared** instance (`{ app }`, NestJS) the SPA shell is served by `GET <panelPath>/*` and `GET <panelPath>` routes (`/*` at root) whose other requests go to the owner's 404 (`callNotFound()`), and `setNotFoundHandler` is called only for a panel `notFound` (`customNotFound`): Nest sets its own at `app.init()`, and a second one made `app.listen()` throw ("Not found handler already set"), found by the real Nest-on-Fastify contract run.

**listen** (`:361-366`) calls `applyServerTimeouts(app.server)` and listens on host `serverOptions.host ?? '0.0.0.0'`. **close** (`:368-372`) closes the instance only when the adapter created it.

**driver.ts**: `appendHeader` relies on fastify appending repeated `set-cookie` itself. `sendBody` passes the string/Buffer through without serialization. `toKratosRequest` takes the protocol from `socket.encrypted` and passes `request.ip` plus `remoteAddress`; core applies trustProxy.

Route precedence: find-my-way ranks static segments above `:param` segments, so custom `/greet` beats `/:resource` (class doc `:69-71`).

## Express (`packages/kratosjs-express`)

- Dependencies: `express ^5`, `cors`.
- `init` (`ExpressAdapter.ts:141-225`):
    - Security headers + `allowIps` (`admit()`, `:250-262`) as the first middleware on owned apps (`:153-157`).
    - `app.set('trust proxy', ctx.trustProxy)` on owned apps only (`:160-162`).
    - CORS on owned apps (`:164-166`).
    - **Always** (owned or shared) a global body middleware (`:171-210`). It looks up the route in `BodyLimitTable`; for a matched panel route on a shared app it runs `admit()` first; it answers the early 401 for `requiresCredentials`; unmatched requests get `express.json({limit})` as before; matched ones are classified (415, JSON, or `express.text` + `parseFormBody` for forms). One parser per limit is cached.
    - An error middleware maps `entity.too.large`/`entity.parse.failed` to panel errors (`:212-224`).
- `registerRoute` (`:287-298`): `app[method](path, ...)` in table order; on a shared app it runs `admit()` unless the body middleware already did (`admitted` WeakSet).
- `useStatic`/SPA: `staticFiles()` adds a precompressed-sibling middleware before `express.static` (skipped for untrusted mounts); on a shared app `panelGate()` (`:268-275`) goes first.
    - Production SPA: `express.static` under `panelPath` with `redirect:false`, plus a fallback middleware that sends `spa.indexHeaders()` (`:314-336`).
    - Development: Vite middlewares, then a fallback scoped on `req.originalUrl`, because Vite strips the base (`:340-356`).
- `listen` (`:359-387`) appends the panel `notFound` last (only once); with none on an owned app, a JSON 404 in the panel shape instead of Express's HTML page (`:366-376`). Then `app.listen(port[, host])` and `applyServerTimeouts`.

## Hapi (`packages/kratosjs-hapi`)

- Dependencies: `@hapi/hapi ^21`, `@hapi/inert`.
- Hapi handlers return their response. `HapiReplyDriver` records status, headers and body, and `toResponse()` replays them, writing one `set-cookie` per value (`driver.ts:15-73`). `toKratosRequest(request, panel, body?)` takes the body the adapter parsed itself (form routes); a Hapi `null` payload becomes `undefined` (`driver.ts:79-100`).
- `toHapiPath` rewrites `:name` to `{name}` (`HapiAdapter.ts:68-70`).
- Owned server: one `onRequest` extension (`:162-181`) runs `allowIps` (`refuse()`, `:191-197`) and answers CORS preflights (`OPTIONS` with `Access-Control-Request-Method`) with 204 when CORS is on.
- Routes are tagged `app: { kratos: true }` and `cors:false`. GET routes get no payload options; form routes get `parse: false, output: 'data'` (`:221-229`). One `onPreAuth` extension, before the payload is read (`:234-255`): the shared-server `refuse()`, the `requiresCredentials` 401, then the 415.
- `useStatic` registers a `GET {urlPath}/{param*}` route and serves through `resolveStaticFile` and inert (`:289-314`).
- Development SPA: Vite middlewares run in `onRequest` against the raw req/res and return `h.abandon` when Vite answers. The original pathname is saved first (`:326-333`).
- Everything else happens in one `onPreResponse` (`:341-386`), in this order:
    1. SPA/asset fallback on a 404 (shell with `spa.indexHeaders()`, `shellResponse` `:414-421`).
    2. Boom body errors on kratos routes are mapped to the panel shape.
    3. Panel `notFound` on a Boom 404.
    4. CORS plus security headers (`applySecurityHeaders`, `:429-436`: every response of an owned server; on a shared one only `kratos` routes).
- CORS is hand-rolled to reflect the origin, set `Vary: Origin` and add credentials (`:438-468`).
- `listen` sets `server.settings.port/host`, then `applyServerTimeouts(server.listener)` and `server.start()` (`:470-476`).

## Koa (`packages/kratosjs-koa`)

- Dependencies: `koa ^3`, `@koa/router`, `@koa/bodyparser`.
- Routes and static mounts are buffered. The whole stack is built in `listen()` → `assembleMiddleware()` (`KoaAdapter.ts:204-236`), in this order:
    1. Security headers + `allowIps` (`admit()`, `:156-165`; owned apps).
    2. Body middleware.
    3. CORS.
    4. `router.routes()`.
    5. Static mounts.
    6. Vite dev middleware or production assets.
    7. SPA fallback (`spa.indexHeaders()`, `:393-408`).
    8. Panel `notFound`.
- The body middleware (`:243-301`) uses `BodyLimitTable`, the shared-app gate, the early 401, the 415, `readRawBody` + `parseFormBody` for form routes, and one `bodyParser({ jsonLimit, encoding, enableTypes: ['json'] })` per limit. Body errors go through `bodyParserError`.
- CORS is hand-rolled and also answers preflight `OPTIONS` with `Access-Control-Request-Method` as a 204 (`:310-323`).
- Static files go through `serveFileFrom()` with `resolveStaticFile` (`:67-90`); on a shared app static, asset and shell answers run `admit()` first.
- `getKoaApp(panel)`: raw middleware must be added before `start()`, and it runs ahead of the panel stack (`src/index.ts`).

## NestJS (`packages/kratosjs-nestjs`)

- Peer dependencies: core `^4.0.0`, `@nestjs/common`/`@nestjs/core` `^10 || ^11`, and optionally `kratosjs-express` / `kratosjs-fastify`.
- `mountKratos(app, panel)` (`src/mount.ts:38-49`):
    - Detects the platform from `httpAdapter.getType()`, falling back to "has `.inject()`" (`:57-58`).
    - Dynamically imports the matching inner adapter with `{ app: instance }` (`:60-82`), so every shared-app rule applies.
    - Sets `panel.httpAdapter(new NestAdapter(app, inner))`, then calls `panel.start(0)`.
- Call it after `NestFactory.create(..., { bodyParser: false })` and before `app.listen()` (doc example `:22-28`).
- `NestAdapter` (`src/NestAdapter.ts`) delegates every phase. `listen()` is a no-op (`:78-80`). `init` drops `notFound`/`customNotFound` and warns if `panel.notFound()` was configured (`:46-56`). `close()` closes only the admin client's Vite dev server, never the inner adapter: the server (on Fastify the whole instance) is Nest's (`:87-90`). `getPort()` reads `app.getHttpServer().address()` (`:96-102`).
- Tests: `test/contractSuite.test.ts` runs the shared contract suite with `ownsServer: false` (CORS, 404s and server settings are Nest's): Nest on Express is a real `NestFactory` app; Nest on Fastify is a real `NestFactory` app on `@nestjs/platform-fastify` (devDependency, exact 11.2.14, Nest's default body parsers on; it brings its own fastify 5.12.8 under `packages/kratosjs-nestjs/node_modules`). The `NestAdapter.close()` tests still use a bare fastify instance (`standInNestApp`). `test/integration.test.ts` stays; its comment "own JSON parser (50mb)" (`:56`) is stale: the default is 1mb (`src/http/bodyLimits.ts:5`).

## Gotchas

- **Fastify shared app keeps fastify's own JSON parser.** The empty-body JSON replacement runs only when the adapter owns the app (`FastifyAdapter.ts:152`). So on Nest-Fastify or `new FastifyAdapter({ app })`, a `Content-Type: application/json` request with an empty body gets a 400.
- **Nest on Fastify: the SPA is routes, not the not-found handler** (see the fastify section). With the admin client at `/` the route is `GET /*`; an app with its own `/*` route gets fastify's duplicate-route error and should mount the panel under a path.
- **Express and Koa parse JSON for the host app's own routes too.** The body middleware is registered even for `new ExpressAdapter({ app })` / `new KoaAdapter({ app })`; a request no panel route matches still gets the panel's JSON parser and the panel default limit (`ExpressAdapter.ts:186-189`, `KoaAdapter.ts:255`). Under Nest, keep `bodyParser:false`. Host middleware installed before the panel's (Koa) runs first.
- **Hapi applies CORS on shared servers.** `applyCors` runs for every response, with no ownership check (`HapiAdapter.ts:383`), though the option doc says CORS is the host's responsibility (`:47-53`). Its preflight 204, on the other hand, is only installed on an owned server (`:162-181`).
- **Hapi on a shared server: static files and the shell get no API security headers.** `applySecurityHeaders` skips responses whose route is not `kratos`-tagged (`:430`), which includes `useStatic` routes and the SPA fallback (a 404 route). `refuse()` (`allowIps`) still runs for them, and the shell still gets the document CSP from `indexHeaders()`.
- **`close()` stops only what the adapter owns or started**: Express/Koa close the server their `listen()` created; Fastify closes an owned instance, or a shared one its `listen()` bound; Hapi stops an owned server, or a shared one its `listen()` started (`HapiAdapter.ts:483-488`). NestAdapter never calls the inner `listen()`, so Nest's server stays up.
- **Hapi on a shared server needs inert.** Inert is registered only when the adapter owns the server (`HapiAdapter.ts:205-210`). On a shared server the host must register `@hapi/inert`, or `h.file` in static/SPA serving fails.
- **A handler that never responds behaves differently per adapter.** Fastify sends an empty 200 (`FastifyAdapter.ts:239-241`) and so does Hapi (`driver.ts`). Express does nothing, so the request hangs (`ExpressAdapter.ts:290-297`). Koa falls back to its default 404.
- **Koa specifics.** It reads static files fully and synchronously (`fs.readFileSync`, `KoaAdapter.ts:88`), which costs memory on large uploads. CORS and the body middleware are installed on shared Koa apps too (`:212-213`). `router.allowedMethods()` is not used, so a wrong method gets a 404, not a 405.
- **Fastify answers 414 to a path parameter over 100 characters by default.** The adapter's own instance takes 2000 (`MAX_PARAM_LENGTH`, 5.6); a shared `app` sets `routerOptions.maxParamLength` itself. The contract suite checks a long key.
- **Malformed addresses (`%zz`, 5.6).** Each framework had its own answer (Fastify before every hook, so without headers and `allowIps`; Express an HTML page; Hapi its own shape; Koa handed the raw text to the route). On an owned server all answer 400 `bad_address` through `isMalformedAddress` + `adapterErrors.badAddress()`, after headers and `allowIps`; Fastify does it in `frameworkErrors` (`answerFrameworkError`), also 414 `address_too_long`. A shared server is the host's. Tests: contract suite (allowIps part), `packages/kratosjs-fastify/test/longAddress.test.ts`.
- **Fastify default host.** The default host is `'0.0.0.0'` (IPv4 only, `FastifyAdapter.ts:364`). Express and Koa use Node's default, all interfaces.
- **Raw routes must be registered before `start()`.** Fastify and Hapi forbid adding routes after listen (`kratosjs-fastify/src/index.ts`, `kratosjs-hapi/src/index.ts`).
- **Adapter tests use the built core.** `@maxal_studio/kratosjs` resolves through the workspace symlink to the repo root's `dist/` (root `package.json` `main: dist/index.js`, and `./testing` → `dist/http/testing`). Run a core build (`npm run build` at the root, which builds every package) before an adapter test can see a core change in `src/`.

## Build / test

From the repo root: `npm run build:express|build:fastify|build:hapi|build:koa|build:nestjs` (the root `package.json`, which wraps `npm run build -w <pkg>`).

Per package, the scripts are: `build` = `npm run clean && tsc -p tsconfig.json`, `clean` = `rm -rf dist`, `lint` = `eslint ./src`, `test` = `vitest run`.

Run one test file:

```bash
cd packages/kratosjs-fastify && npx vitest run test/contractSuite.test.ts
cd packages/kratosjs-nestjs && npx vitest run test/contractSuite.test.ts
```

A new adapter needs only `runHttpAdapterContractSuite({ name, createAdapter, test: { describe, it, expect, beforeAll, afterAll } })` (see `packages/kratosjs-fastify/test/contractSuite.test.ts`).
