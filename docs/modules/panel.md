# Panel

## Purpose

`Panel` (`src/Panel.ts`) is the builder and orchestrator: it collects configuration (paths, ORM, HTTP adapter, auth, views, resources, pages, plugins, hooks, routes), then `start()` registers plugins, boots the ORM, builds one flat route table of fully composed handlers and hands it to the HTTP adapter. Helpers under `src/panel/` hold the ORM lifecycle, hook registry, metadata/badges, and global builder configuration. `RequestContext` is the AsyncLocalStorage-backed per-request bag that `getRequestContext()` returns.

## Files

- `src/Panel.ts` → the `Panel` class (builder, lifecycle, route table, auth wiring, media facade, hook registration).
- `src/panel/OrmManager.ts` → MikroORM config/instance, plugin entities + migrations, core schema contributions (`registerSchema`, the auth store: [auth-store](./auth-store.md)), `relinkStaleRelations` (Gamnoid #48), `initialize()`, lazy per-request EM fork (`contextStep`).
- `src/panel/PanelHooks.ts` → hook type definitions + `PanelHooks` registry (single-slot permission/filter hooks); `MediaHooks`/`MediaHookContext` types.
- `src/panel/applyGlobalConfiguration.ts` → applies `configureUsing` callbacks (FormBuilder/Field/TableBuilder/Column/Action) to a resource's builders.
- `src/panel/metadata.ts` → `buildPanelMetadata` (`GET {base}/meta`: resources and pages the user may open, pages refused by the `pageAccessCheck` hook left out; `navigation.collapsedGroups` from `panel.navigation()`, only groups in this user's answer; `navigation.badgesEvery`, 30 s at least) and `buildPanelBadges` (`GET {base}/meta/badges`; `BadgeSelection` `resources`/`pages`/`changed`; a badge that throws is `null` and logged).
- `src/panel/BadgeCache.ts` → TTL cache for navigation badges (`navigationBadgeTtl`), keyed by user id + locale.
- `src/panel/types.ts` → `RegisteredResource`, `PanelMetadata`, `ActionHandler`, `AdapterClass`, `NavigationBadge`, …
- `src/RequestContext.ts` → the `RequestContext` interface (`user`, `em`, `activeLocale`, `query`, `body`, `headers`, `databaseAdapter`, `listParams`, …).
- `src/RequestContextStorage.ts` → `requestContextStorage` (AsyncLocalStorage) + `getRequestContext()`.
- Collaborators (documented elsewhere): `src/http/pipeline.ts` (panel route table, `composePanelHandler`) → `http.md`/`controllers.md`; `src/views/pipeline.ts` (`composeRoute`) → `views.md`; `src/http/lifecycle.ts`, `src/http/routeMiddleware.ts`, `src/http/context.ts`; auth → `auth.md`; media → `media.md`; i18n → `i18n.md`.

## Public API (from `src/index.ts`)

- `Panel`, `DEFAULT_PANEL_FAVICON` (`'/assets/icon.png'`, Panel.ts:130), type `PanelHttpOptions` (index.ts:3-4).
- Types `DriverKind`, `OrmOptions` (index.ts:6); `ActionHandler`, `ActionHandlerData`, `AdapterClass`, `PanelConfig`, `RegisteredResource`, `PanelMetadata`, `ResourceMetadata`, `ActionRequest`, `ActionResponse`, `NavigationBadge` (index.ts:213-224).
- `RequestContext` (type), `getRequestContext()` (index.ts:397-398).
- Hook types from `PanelHooks.ts` (index.ts:418-432) — see `plugins-api.md`.
- `adminRoute`, `requireAuth`, `optionalAuth` (index.ts:104).
- Not exported: `MiddlewareScope` (Panel.ts:202), `ClientI18nConfig` (Panel.ts:94), `OrmManager`, `PanelHooks` class, `BadgeCache`.

### Builder methods (all return `this` unless noted)

- Identity/branding: `Panel.make(id)` :334, `title` :346, `icon` :364, `favicon` :380, `path(basePath)` :396, `panelPath(uiPath)` :427, `searchableFields` :572.
- i18n: `i18n(config)` :455, `registerTranslations([ns], resources)` :479; getters `getLocales` :531, `getDefaultLocale` :536, `resolveLocale` :541, `getClientI18nConfig` :554, `getServerI18n` :526.
- Middleware/observability: `middleware([...])` :589 (replaces), `use(mw, { scope })` :618, `onResponse(hook)` :682, `logger(logger|false)` :703, `openapi(options)` :653 / `openApiDocument()` :665, `health(options)` :1816, `enableShutdownHooks(options)` :1786.
- Database: `orm(config|MikroORM, { migrate, updateSchema })` :821, `databaseAdapter(AdapterClass)` :786, `registerEntities` :857, `registerMigrations` :870; `getOrm` :829, `getEm` :837 (context-aware), `getDriverKind` :846.
- HTTP: `httpAdapter(adapter)` :925, `http(options)` :948 (compiles `trustProxy` and `allowIps` at once, so a bad address throws here; see `http.md`), `adminClient(enabled | { enabled?, distDir? })` :1082 (`distDir`: folder of the production bundle, 5.0), `viewsOnly(enabled = true)` :3007 / `isViewsOnly()` :3013 (a public site: no resource API, no admin client, no bundled `/assets`; `/auth/*` kept when `auth()` is set), `getServer<T>()` :1125 (`getApp` deprecated :1132), `useStatic(path, dir, { untrusted, immutable })` :1382, `notFound(...handlers)` :1148, `errorView(view|false)` :1180, `deriveKey(purpose)` :1026, `errorResponse(error, req)` :1051. Internal, read by core and adapters: `isClientIpAllowed(ip)` :978, `getSecurityHeaderSet()` :987 (`{ api, document, admin }`, resolved at `start()`).
- Routes: `route(method, path, [options], ...middleware, handler)` :1274 (options `auth`, `bodyLimit`, `body: 'json'|'form'`, `securityHeaders`, `schema`, `rateLimit`, `openapi`; another `body` value throws :1295); `registerRoute(...)` :1355 (deprecated = `route(..., adminRoute(panel), ...)`); `getRouteTable()` :2970; `printRoutes()` :3024 (`METHOD /path (source)` per line, the started table or one built on the spot); `getRegisteredRoutes()` :1558.
- Views: `views(config|false)` :1338, `viewShare(fn)` :1383, `publicMetadata(obj|fn)` :1411, `getViewService()` :1471.
- Auth: `auth(config)` :2129, `registerAuthHook` :2369, `registerAuthChallenge` :2384, `revokeSessions(userId)` :2276, `getAuthMiddleware` :2337, `getOptionalAuthMiddleware` :2348 (details: `auth.md`).
- Resources/pages: `resources([...])` :2408, `pages([...])` :2419, `registerResource` :2432, `registerPage` :2441, `registerResourceHooks` :2577, `getResource(slug)` :2596, `resourceForm/resourceTable/buildResourceWidgets(registered)` :2530/:2543/:2512, `createResourceInstance` :2621.
- Media: `mediaAdapters([...])` :2012, `media` getter :2004, `uploadMedia` :2812, `deleteMediaFiles` :2816, `registerMediaHooks` :2760 (details: `media.md`).
- Plugin-facing registries: `plugins([...])` :1596, `register*Hook` :2653-2747, `registerCustom{Block,Field,Column,Widget}` :1495-1522, `registerValidationRule` :1538, `registerExporter` :1547 (see `plugins-api.md`).
- Metadata: `getMetadata(user)` :2844, `getBadges(user, selection)` :2852, `invalidateNavigationBadges(slug?)` :2867.
- Lifecycle: `start(port, cb?)` :1683, `stop({ timeoutMs, closeDatabase })` :1852.

## `start()` sequence (Panel.ts:1683-1844)

1. `requireHttpAdapter()` — throws with install hint if none (:1093).
2. Plugins: `_registeringPlugins = true`; each plugin (class → `new`) pushed to `_pluginInstances` and `register(this)` awaited **serially in array order**; a throw aborts `start()` with `Plugin "<name>" failed to register`, and every later `start()`/`work()` with the same error (`registerPlugins()` keeps the promise of its one run).
3. OpenAPI route `GET /openapi.json` added if `openapi()` was called (:1639-1647).
4. Production warning when no `auth()` but resources exist (:1651).
5. `buildServerI18n()` — core → plugin → app catalogs, registers global server `t()` (:1660, :495-523).
6. `initializeOrm()` (:1875): no ORM configured → throws if resources / plugin entities / plugin migrations / `auth({ userEntity })` need one (:1878-1884), else warns and skips plugin `boot()`; otherwise `OrmManager.initialize(resourceEntities)` → create a `DataAdapter` per resource (:1907) → each plugin's `boot(em.fork(), panel)` (errors logged, not thrown :1914-1921).
7. `mountDefaultAssetsIfNeeded()` — bundled `/assets` unless app mounted one or `viewsOnly()` (:1109-1116).
8. Views: activate if enabled and the client exists (or `views()` explicit) (:1360); prod → `initProd()` + immutable static `/views/assets`; dev → `scaffoldViewsClient` (:1673-1697).
9. CORS `origin: true + credentials` production warning (:1699).
10. `assertMediaBucketsExist()` — walks every resource's static `form()`/`table()` for `disk`/`bucket` names with no adapter; throws (:1785, :2023).
11. `configureLocalPrivateFiles()` (:1786, :2146).
12. `allowIps` is compiled into the adapter's client filter (`http()` already refused it with `trustProxy: true`, :952-959: a client could pick its address with `X-Forwarded-For`; the message asks for a hop count or the proxies' CIDRs).
13. Security headers resolved (`getSecurityHeaderSet()`, :1795-1796): `api` (`resolveSecurityHeaders`), `document` and `admin` (`resolveDocumentSecurityHeaders`, with every media adapter's `getContentOrigins()` in `img-src`; `admin` adds `'unsafe-eval'`; both relaxed for Vite when `_devServer`, set just before: admin client served or views active, in `runtimeMode()` 'development'). `NODE_ENV` is read here. Then `_routeTable = getRouteTable()` (:1797).
14. Adapter, in this fixed order (contract: `src/http/KratosHttpAdapter.ts:11-20`): `init({ basePath, panelPath, bodyLimit, cors, securityHeaders: set.api, clientAllowed?, trustProxy, notFound, customNotFound, server })` (:1799; `clientAllowed = compileClientFilter(allowIps, trustProxyFn)` only when `allowIps` is set) → `useStatic` per mount in registration order (:1818) → `registerRoute` per table entry in order (:1821) → `serveAdminSpa(AdminSpaService)` with `documentHeaders: set.admin` if the admin client is on and not `viewsOnly()`, or dev views need Vite (:1825-1841) → `listen(port, cb)` (:1843).

## `stop()` sequence (Panel.ts:1852-1874)

Sets `_shuttingDown` (new requests → 503 + `Connection: close` via `trackRequest` :735); waits for in-flight requests up to `timeoutMs` (default 10 000 ms, :1761); closes ViewService, AdminSpa (Vite), adapter; with `closeDatabase` closes the ORM. `enableShutdownHooks` = `stop({ closeDatabase: true })` then `process.exit` on `SIGTERM`/`SIGINT` (:1786-1803).

## Request pipeline

Route table order (`getRouteTable`, Panel.ts:2970-2999): **all `route()` routes first, in registration order** (app routes registered before `start()`, then plugin routes, then the OpenAPI route), **then panel routes** from `buildPanelRouteTable` (`src/http/pipeline.ts:207-351`: `/meta`, `/meta/badges`, `/auth/*`, `/pages/:page`, `/global-search`, `/media/*`, then `/:resource/...`). Under `viewsOnly()` only the `auth`-source panel routes are kept (:2994). Every entry is wrapped by `withRequestLifecycle` (:2995-2998). The admin SPA catch-all is mounted after all routes by `serveAdminSpa`; the `notFound` handler is the adapter's last resort (:1202-1212).

Per request, outermost first:

- **Lifecycle** (`src/http/lifecycle.ts:23-39`): `X-Request-Id` header → `trackRequest` (503 while stopping) → handler → `onResponse` hooks + access log (`finishRequest` Panel.ts:757).
- **Panel routes** (`composePanelHandler`, `src/http/pipeline.ts:139-172`): ORM context (`OrmManager.contextStep`, lazy fork) → locale-only RequestContext (`localeContextStep` :86) → `panel.middleware([...])` + `use()` scope `all|panel` (`getMiddleware` Panel.ts:597) → **auth** (`authMiddleware` when `auth: 'required'` _and_ auth configured; `optionalAuthMiddleware` for `optional`) :156-161 → resolve `:resource` (404 `resource_not_found`) :111 → full RequestContext with `user` (`contextRunnerStep` :103) → controller.
- **`route()` routes** (`composeRoute`, `src/views/pipeline.ts:203-282`): ORM context → locale context → `use()` scope `all|routes` (:214) → `req.publicMetadata` if configured (:218) → admin auth if `adminRoute` marker (:225-241) → full RequestContext (:243) → route error catcher (view-aware, :248) → route-option steps prepended in `Panel.route` (:1239-1260): IP rate limits → `{ auth }` step (`requireAuth`/`optionalAuth`, which re-enter a context with the user via `continueWithUser`, `src/http/context.ts:45`) → user-keyed rate limits → `schema` validation → user middleware → handler (response schemas checked, :264-271). Every step receives the same view-capable reply (:275-281).
- **Where auth is resolved**: panel routes in `composePanelHandler` (pipeline.ts:156); `adminRoute` routes in `composeRoute` (views/pipeline.ts:225); `{ auth }` option / `requireAuth` / `optionalAuth` / `viewAuth` as route steps (`src/http/routeMiddleware.ts:60-81`). Every auth step is `authStep()` (`src/auth/middleware.ts`), which reads the AuthService per request.

## Extension points & hooks (consumed by Panel itself)

- `use()` middleware runs after ORM + locale context, **before auth** (Panel.ts:601-618).
- `onResponse(req, reply, { statusCode, durationMs, error })` after every wrapped route; errors logged (:757-764).
- `viewShare(fn)` props for every view; `publicMetadata` → `req.publicMetadata`.
- `notFound()` / `errorView()` for unmatched paths / view-route errors (:1074, :1106).
- Resource builds: `resourceForm`/`resourceTable` call `applyFormConfiguration`/`applyTableConfiguration` (:2534, :2547) — the `configureUsing` application point. Builds cached once per RequestContext object (`requestBuilds` :2553, WeakMap :248).
- Plugin hook registries: see `plugins-api.md`.

## Config defaults (where set)

| Option                          | Default                                                                    | Where                                        |
| ------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------- |
| `path()` base path              | `/kratosjs/api` (trailing slash stripped)                                  | Panel.ts:240, :397                           |
| `panelPath()`                   | `/` (normalised, `normalizePanelPath` adminSpa.ts:299)                     | Panel.ts:241, :428                           |
| favicon                         | `/assets/icon.png`                                                         | Panel.ts:130, :389                           |
| `use()` scope                   | `'all'`                                                                    | Panel.ts:619                                 |
| admin SPA                       | served (not with `viewsOnly()`)                                            | Panel.ts:315, :1830                          |
| `bodyLimit` / `uploadBodyLimit` | `'1mb'` / `'50mb'`                                                         | http/bodyLimits.ts:5,8; Panel.ts:1803, :1071 |
| route `body`                    | `'json'` (any other body → 415)                                            | http/bodies.ts:48-58                         |
| `cors`                          | `false`                                                                    | Panel.ts:1804                                |
| `allowIps`                      | unset (every client)                                                       | Panel.ts:966-969, :1806                      |
| `securityHeaders`               | on (see `http.md`)                                                         | http/securityHeaders.ts; Panel.ts:987-998    |
| `viewsOnly()`                   | off                                                                        | Panel.ts:313                                 |
| rate-limit store                | `MemoryRateLimitStore` (custom store wrapped in memory fallback)           | Panel.ts:257, :920-929                       |
| request id header               | `x-request-id` only when `trustProxy` set                                  | Panel.ts:715-721                             |
| `orm()` options                 | `migrate` on when migrations detected; `updateSchema` off                  | OrmManager.ts:380-399                        |
| data adapter                    | `MikroOrmAdapter`                                                          | Panel.ts:1986                                |
| searchable fields               | resource's, else `searchableFields()`                                      | Panel.ts:1989-1992                           |
| i18n                            | `defaultLocale 'en'`, fallback = default, locales discovered from catalogs | Panel.ts:510-518                             |
| views                           | `views.html`, `/views/`, `loginPath {panelPath}/login`, `csrf: true`       | Panel.ts:1444-1455                           |
| `openapi.path`                  | `/openapi.json`                                                            | Panel.ts:1642                                |
| `health()`                      | `/healthz`, `/readyz`, check timeout 2000 ms                               | Panel.ts:1824, :1844, :1848                  |
| `stop()` timeout                | 10 000 ms                                                                  | Panel.ts:1761                                |
| shutdown signals                | `SIGTERM`, `SIGINT`                                                        | Panel.ts:1787                                |
| badge cache                     | 500 entries per slug                                                       | BadgeCache.ts:13                             |

## Gotchas

- `registerResourceHooks` after registration merges only that call's hooks onto `registered.hooks` (5.0: each set runs once, `test/hookMergeOnce.test.ts`).
- **Duplicate resource slugs silently overwrite** (`_resources.set`, Panel.ts:2498), while duplicate page slugs throw (:2456). A plugin resource with an app slug replaces the app's. The JSDoc at :2428-2430 claims "without overriding existing ones" — it does override.
- **Panel routes are open without `auth()`** (development only: production `start()` refuses unless `auth(false)`). In contrast `adminRoute()`/`{ auth: 'required' }`/`requireAuth` fail closed with 401 `auth_not_configured` (views/pipeline.ts:231-238, routeMiddleware.ts:64-67).
- **`panel.middleware()` and `use()` run before auth** — `req.authUser` is not set there (pipeline.ts:153 vs :156). `middleware()` replaces previous calls and does **not** apply to `route()` routes (only `use()` scope `all|routes` does, Panel.ts:628).
- **Custom routes win over panel routes**: a `route()` or `adminRoute` path like `/meta` or `/:x/list` under the base path shadows the framework endpoint (Panel.ts:2974).
- **`orm(existingMikroORM)` breaks plugins**: `configure()` sets `_orm` immediately (OrmManager.ts:152-154), so `registerEntities`/`registerMigrations` throw "after the ORM has been initialized" (:226, :238), and plugin migrations can never be merged (merge only in `if (!this._orm && this._config)`, :315). Core schema contributions (`registerSchema`) still register: the auth store then checks the ORM's metadata has `authEntities()` and fails with what to add.
- **Core's migrations run first**: contribution migrations (the auth store's, only when `@mikro-orm/migrations` resolves and `migrate !== false`) are merged before plugin migrations (:347). Contributions' `beforeInitialize` runs before `MikroORM.init` (it may refuse the setup without connecting), `afterInitialize` after migrations and `updateSchema`.
- **Two panels in one process** (Gamnoid #48): `initialize()` re-points relations of long-lived EntitySchemas (an app's `User`) that still target a schema a plugin built for an earlier panel to this panel's schema of that name (`relinkStaleRelations`), else MikroORM discovers both and throws "Duplicate table names are not allowed". Test: `test/secondPanelEntities.test.ts`.
- **Migrations**: auto-run requires `migrationsList` or plugin/core migrations (OrmManager.ts:381) — a path/glob-only migrations config is not run by `start()`. When the app lists its own `migrationsList`, core and plugin migrations are merged into it by name (:351-375). When the app keeps its migrations in a folder (`migrations.path`/`pathTs`, no list), core and plugin migrations run through a list set only for the start's `migrator.up()` (:370, :384-397): MikroORM ignores the folder while a list is set (node_modules/@mikro-orm/core/utils/AbstractMigrator.js:410), so the list is taken off again and the app's own `orm.migrator` still sees its folder. With neither a list nor a folder the list stays set. Calling `orm()` again resets options (`this._options = options || {}`, :169). Test: `test/authStoreRegistration.test.ts` ("…keeps its own in a folder…").
- **Global side effects**: `logger()` calls the process-wide `setLogger` (Panel.ts:705); `buildServerI18n` registers the global `t()` (:522); `registerValidationRule` writes the static `ValidationEngine` (:1539); `ResourceClass.setPanel(this)` is static, so a class in two panels points to the last (:2478).
- **`start()` is not re-entrant**: plugins are re-instantiated and pushed again (:1615-1618), the OpenAPI route is appended again (:1642), and entity/migration registration throws once the ORM exists.
- **Plugin `boot()` failures don't stop start()** — logged only (Panel.ts:1916-1920), unlike `register()` which fails closed.
- **Without `auth()`, signing keys are random per process**: the flow CSRF token, media receipts and private-file URLs are invalidated on restart and differ across instances. `auth()` resets them. In production `start()` refuses a panel without `auth()` unless `auth(false)` (views-only panels excepted).
- **`auth(config)` replaces the AuthService**: auth hooks/challenges registered before a second `auth()` call are lost; `registerAuthHook`/`registerAuthChallenge` throw before `auth()`; `auth()` throws after `start()`. `panel.auth()` with no argument returns the AuthService (throws without auth).
- **Static files and the SPA bypass `withRequestLifecycle`**: no `X-Request-Id`, no in-flight tracking, no `onResponse`, and they are still served while `stop()` drains (only route-table entries and the notFound handler are wrapped, :2995-2998, :1206). The adapter still gives them the security headers and the `allowIps` check.
- **Badges**: `invalidateNavigationBadges(slug)` drops the entries of the resource and of the page with that slug (BadgeCache.ts). With auth configured, `/meta` before sign-in returns only branding and skips `metadataFilter` (metadata.ts:14-25).
- **Per-request builds are keyed by the RequestContext object** (Panel.ts:2554-2559); `requireAuth`/`optionalAuth` create a new context via `continueWithUser` when the user changed (http/context.ts:45-48), so builds made by route middleware before that step are rebuilt after it.
- `assertMediaBucketsExist` calls each resource's `form()`/`table()` at startup outside a request; builders that throw without request data are skipped silently (Panel.ts:1950-1955).
- **`viewsOnly()` drops every panel route but `/auth/*` and `GET /media/file/:bucket/:token`** (signed private-file links, `Panel.ts:2995-3000`): the media upload/delete routes and `/meta` are gone, so a views-only site cannot upload through the panel API.
- Dead/stale code: `composeCustomRouteHandler` (src/http/pipeline.ts:180) is unused; the class JSDoc still mentions `routes.ts` (Panel.ts:222), which no longer exists.

## Tests

Run one with `npx vitest run test/<name>.test.ts`.

- `panelHttp.test.ts` — /meta before sign-in, custom routes vs `/:resource`, route-table order, panelPath.
- `requestLifecycle.test.ts` — request ids, logger, `use()` scopes, `onResponse`, `stop()`, `health()`.
- `routeLayer.test.ts`, `routeSchema.test.ts` — `route()` auth option, `requireAuth`/`optionalAuth`, schemas, rate limits.
- `panelHttpOptions.test.ts`, `bodyLimitTable.test.ts` — `http()` options, body limits.
- `panelHttpSecurity.test.ts` — `allowIps` (refused with `trustProxy: true`), document CSP, bodies, `viewsOnly()`.
- `panelWithoutOrm.test.ts`, `startWarnings.test.ts`, `pluginRegisterFailure.test.ts`, `pluginMigrationsMerge.test.ts` — start() branches.
- `secondPanelEntities.test.ts` — two panels in one process (Gamnoid #48); `authStoreRegistration.test.ts` — core schema contributions.
- `perfLazyEntityManager.test.ts` (lazy EM fork), `perfResourceBuilds.test.ts` (per-request builds), `perfNavigationBadges.test.ts` (BadgeCache), `globalConfiguration.test.ts` (`configureUsing`).
- `panelNotFound.test.ts`, `viewsStartup.test.ts`, `adminSpaPanelPath.test.ts`, `serverI18n.test.ts`, `deriveKey.test.ts`, `httpContract.inMemory.test.ts`.
