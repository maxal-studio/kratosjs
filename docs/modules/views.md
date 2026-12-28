# Module: views (`src/views/`)

## Purpose

An Inertia-style SSR layer for public pages that live outside the admin SPA. A `panel.route()` handler calls `reply.view('Component', props)`. A browser navigation gets server-rendered HTML with the page object embedded. A client-router visit (`X-Kratos-View: true`) gets the page object as JSON. Core never imports React: rendering lives in the app's Vite SSR bundle, which imports `@maxal_studio/kratosjs-react/server`. This module also covers `panel.route()`'s own pipeline (`composeRoute`), CSRF, flash, safe redirects and error pages.

## Files

- `src/views/ViewService.ts` — `handleView` decision tree (:177), shared props (:261), cache headers (`setViewCacheHeaders` :65), prod build loading (`initProd` :126), dev SSR through Vite (`renderHtml` :301), placeholder substitution (:321), modulepreload tags from the manifest (:340).
- `src/views/pipeline.ts` — `composeRoute` (:204): the pipeline for every `panel.route()` route; it applies the route's `securityHeaders` option to the reply (:283, `setRouteSecurityHeaders` in `src/http/reply.ts`) runs the session-bound CSRF step on `body: 'form'` routes when `auth()` is configured and `views({ csrf })` is on (:253); `createViewReply` (:55) adds `view/back/intended`; `handleRouteError` (:126); `backTarget` (:32).
- `src/views/middleware.ts` — `viewAuth(panel, { guard, onAuthFailure })`, `csrfProtection(panel, { guard })` (both through `src/auth`; the token model is in `docs/modules/auth.md`). `src/views/csrf.ts` (the 4.x double-submit cookie) is gone.
- `src/views/protocol.ts` — header, cookie and element names; `ViewPage`; `lazyProp`/`resolveProps` (:104); `serializeViewPage` (escapes `<`).
- `src/views/staticPage.ts` — `withoutClientScripts(shell)` (module scripts, `nomodule` scripts and `modulepreload` links leave the HTML shell; comments are skipped) and the "answering an error" marker. `src/http/devCss.ts` — `collectSsrCss(vite, entries)`: the stylesheets of a page in development, from the SSR module graph, static imports only. `src/http/pageErrors.ts` — `refuseRequest()`: a CSRF refusal on a page's route answers through `handleRouteError`, elsewhere as JSON.
- `src/views/flash.ts` — base64url JSON flash encode/decode (not signed).
- `src/views/redirect.ts` — `safeRedirectPath`, `intendedPath`, `withRedirectParam`, `REDIRECT_PARAM='redirect'`.
- `src/views/htmlLang.ts` — `isLanguageTag`, `applyHtmlLang` (rewrites `<html lang dir>`).
- `src/views/errors.ts` — `acceptsHtml`, `describeViewError` (same rule as the API's `describeError`), `fallbackErrorHtml`.
- `src/views/types.ts` — `KratosViewReply`, `ViewsConfig`, `ResolvedViewsConfig`, `RouteOptions`, `RouteOpenApi`, `AdminRouteConfig`, `BufferedRoute`, `ViewErrorInfo`, `ErrorViewHandler`.
- Wiring in `src/Panel.ts`:
    - `route()` :1274-1347, `registerRoute()` (deprecated, adds `adminRoute`) :1355.
    - `notFound()` :1148, `errorView()` :1180, `renderNotFound` :1194, `buildNotFoundHandler` :1202.
    - `views()` :1415, `shouldActivateViews` :1437, `viewShare` :1460, `publicMetadata` :1488.
    - `getResolvedViewsConfig`/`resolveViewsConfig` :1514-1532, `getViewService`, `getViewGuards()` (the guards views read: `views({ guard })`, else the panel guard), `csrfTokenFor(req, reply)`, `verifyCsrf(req, reply, guards)`.
    - Activation in `start()` :1748-1774, dev server binding :1830-1841.
    - `getRouteTable` :2970 (route() routes come before the panel API table; under `viewsOnly()` only the `auth` routes of the panel table are kept, :2994), `viewsOnly()` :3007, `isViewsOnly()` :3013, `printRoutes()` :3024.
- Client: `packages/kratosjs-react/src/views/` (`router.ts` sends the page's `csrfToken` prop as `X-Kratos-CSRF` on writes, `useForm.ts`, `hydrate.tsx`, `protocol.ts`), `packages/kratosjs-react/src/server/index.tsx`, scaffolding in `src/scaffold/viewsClient.ts`.

## Public API (`src/index.ts:104-145`)

- Middleware: `adminRoute(panel, {auth?, abilities?})`, `requireAuth(panel, {guard?})`, `optionalAuth(panel, {guard?})` (from `src/http/routeMiddleware.ts`), `viewAuth(panel, {guard?, onAuthFailure?: 'redirect'|'json'})`, `csrfProtection(panel, {guard?})`. Route options `{ auth, guard, abilities }`.
- `ViewService`, `lazyProp(factory)`, `isLazyProp`, `resolveProps(props, {only, except, partial})`.
- Flash helpers: `encodeFlash`, `decodeFlash` (5.0 removed `mintCsrfToken`/`verifyCsrfToken`).
- Errors and redirects: `describeViewError(err, req?)`, `safeRedirectPath(v)`, `intendedPath(req, fallback='/')`.
- Header constants:
    - `VIEW_HEADER='x-kratos-view'`, `VIEW_VERSION_HEADER`, `VIEW_ONLY_HEADER`, `VIEW_EXCEPT_HEADER`, `VIEW_COMPONENT_HEADER`.
    - `VIEW_RESPONSE_HEADER='X-Kratos-View'`, `VIEW_LOCATION_HEADER='X-Kratos-Location'`, `CSRF_HEADER='x-kratos-csrf'`.
- Cookie and element constants: `FLASH_COOKIE='kratosjs_view_flash'`, `VIEW_PAGE_ELEMENT_ID='__KRATOS_VIEW_PAGE__'`.
- Types: `ViewPage`, `LazyProp`, `KratosViewReply`, `KratosViewHandler`, `KratosRouteFn`, `RouteOptions`, `RouteOpenApi`, `ViewReplyOptions`, `AdminRouteConfig`, `ViewsConfig`, `HtmlLangOption`, `ResolvedViewsConfig`, `ViewShareFn`, `ViewRenderFn`, `ViewRenderResult`, `ViewErrorInfo`, `ErrorViewHandler`.
- Panel methods: `route(method, path, ...[options|middleware]..., handler)`, `views(cfg|false)`, `viewShare(fn)`, `publicMetadata(data|fn)`, `notFound(...h)`, `errorView(view|fn|false)`, `getViewService()`.
- `KratosViewReply` (`types.ts:10-34`):
    - `view(component, props?, {status?, hydrate?, csrf?})`.
    - `back(data?, {fallback?})`: a 303 to a same-site Referer, otherwise to `fallback`.
    - `intended(fallback?)`: a 303 to `intendedPath`.

## `panel.route()` pipeline (`pipeline.ts:204`, `Panel.ts:1274`)

1. An options object may appear anywhere among the handlers. All option objects are merged (:1279-1287). Unknown `body` values throw (:1295-1297).
2. Before the user's handlers, in order: IP rate limits, the auth step, user/custom rate limits, then the schema validation step (:1316-1337).
    - The auth step is `requireAuth`/`optionalAuth` for `{auth}` without `adminRoute`.
    - With `adminRoute`, `{auth}` overrides the marker and `failClosed` is set when auth is `'required'`.
3. `composeRoute` steps, in order:
    1. ORM context, then locale.
    2. `panel.getRouteMiddleware()`, which is `panel.use()` with scope `all`/`routes`.
    3. `req.publicMetadata`, only when it is configured.
    4. The **admin auth step**, only for `adminRoute`:
        - optional → `optionalAuthMiddleware`;
        - required with auth configured → `authMiddleware`;
        - required with no auth and `failClosed` → 401 `auth_not_configured`.
    5. `contextRunnerStep`.
    6. The error catcher.
    7. User middleware, then the handler. When `schema.response` is set, the reply is wrapped to check the response.
4. Path prefixing: admin routes are mounted at `${basePath}${path}`; bare routes stay top-level (`Panel.ts:2889`).
5. **Bare routes have no auth at all** unless they use `{auth}`, `viewAuth`, `requireAuth` or `optionalAuth`.
6. Error handling (`handleRouteError`, :126):
    - A `ValidationError` on a view request gets 422 `{errors:{[field|'_error']: message}, message}`.
    - An admin route, or a request that asks for neither a view nor HTML, gets the JSON `sendError`.
    - Any other 404 renders `notFound()` (when set).
    - Otherwise `errorView` gets `{status, message, code?, requestId?}`. Without one, a browser gets `fallbackErrorHtml` and a view request gets the JSON error.

## `reply.view()` (`ViewService.handleView`, :177)

1. Cache headers (`setViewCacheHeaders`, :65-85). The answer is _personal_ when `req.authUser` is set or `config.csrf` is on (the default) (:188).
    - `Vary: X-Kratos-View`, merged with any existing `Vary`; personal answers also `Vary: Cookie`.
    - `Cache-Control`: `no-store` for JSON and for personal HTML, `private, no-cache` for other HTML (anonymous with `csrf: false`). A `Cache-Control` the route set itself wins.
    - The HTML itself gets the document CSP from `reply.html()` (`src/http/reply.ts`, see `http.md`).
2. **Who and the token, when `config.csrf`:** with `auth()`, a valid session cookie of the view guards sets `req.auth` (no auth step needed); `csrfToken = panel.csrfTokenFor(req, reply)`: the session's token, or (signed out) the flow token, which sets the HttpOnly `kratos_flow` cookie. No readable cookie.
3. Partial reload: only when it is a view request with `only` or `except`, and the `X-Kratos-View-Component` header is missing or equals the component (:207-213).
    - Lazy props resolve only when named in `only`.
    - Function or promise props are awaited concurrently (`protocol.ts:104-135`).
4. Shared props (:261-286):
    - `auth: {user: req.authUser ?? null}` and `locale` (`panel.resolveLocale`).
    - `csrfToken`, when `config.csrf` is on (4.x: `csrf`).
    - `publicMetadata`, when configured.
    - Each `viewShare(req)` result, merged in order; later results win. Page props override shared props.
5. Flash: `kratosjs_view_flash`'s `errors` is merged into `props.errors`, then the cookie is cleared (:223-229).
6. View request: a GET whose client version differs from the server version gets 409 with `X-Kratos-Location: req.url`. Otherwise the page JSON is sent with `X-Kratos-View: true` (:239-248).
7. HTML:
    - **Prod**: `dist/views/client/<template>` plus `dist/views/server/entry-server.{mjs,js}` `render(page)`. The version is sha256(manifest)[:12].
    - **Dev**: `devServer.transformIndexHtml`, then `ssrLoadModule('/src/views/entry-server.tsx')`.
    - Placeholders: `<!--kratos-head-->`, `<!--kratos-app-->`, `<!--kratos-page-->`. The last becomes `<script type="application/json" id="__KRATOS_VIEW_PAGE__">`.

### `{ hydrate: false }`: pages without client JavaScript

- A client-router request is answered **first** (`sendToDocument`): 409 + `X-Kratos-Location`, always `no-store`, before the session, the flow cookie, the props and the flash cookie are touched. GET/HEAD: `req.url`; a write: the Referer's path (development warns). While an error page is rendered (`markAnsweringError`) a write gets nothing from it, so `handleRouteError` sends the JSON error.
- The token: `options.csrf ?? (static ? a session exists : true)`. A static page with a user, a token or a flash cookie is `no-store` even when the route set a public `Cache-Control`.
- `renderStaticHtml`: the shell through `withoutClientScripts` (once in production), `render(page, { static: true })`, stylesheet links only (`pagePreloadTags(component, true)`, cached apart from the hydrated tags); in development `AdminSpaDevServer.collectCss()`, because Vite adds CSS with a script.
- Tests: `test/staticViews.test.ts` (with a real Vite server for the CSS), one case in the adapter contract suite, `views.test.tsx` and `router.test.tsx` in kratosjs-react.

## CSRF (5.0, `src/auth/csrf.ts`, `AuthService.verifyCsrf`)

- **Model**: a synchronizer token bound to the session: `HMAC(deriveKey('auth:csrf'), "session\0<guard>\0<session id>")`; signed out, bound to the HttpOnly `kratos_flow` cookie (`FlowCsrf`; without `auth()` its key is random per process). Plus the Origin / `Sec-Fetch-Site` check: a write with neither header, or from another site, is 403 `cross_site_request`. A wrong or missing token is **419** `csrf_mismatch`.
- **Where the token is read**: the `x-kratos-csrf` header, then `req.body._csrf` (a string). A urlencoded body reaches only `body: 'form'` routes (others answer 415 first).
- **Where it is checked**: the auth step of every cookie-authenticated unsafe request (panel API and routes with `auth`/`guard`); `body: 'form'` routes when `auth()` is configured; `csrfProtection()` routes. `views({ csrf: false })` turns off the form-route step, `csrfProtection` and the shared prop (not the auth step).
- GET, HEAD and OPTIONS skip the check. The token rotates with the session (sign-in, challenge done, `rotateSession`).

## Config (`panel.views({...})`, defaults in `Panel.ts:1521-1532`)

- `template='views.html'` (relative to the app root; in prod looked up in `dist/views/client/`).
- `assetsBase='/views/'`. In prod `${assetsBase}assets` is mounted immutable static (`Panel.ts:1758-1762`).
- `loginPath`: `${panelPath}/login`, or `/login` when `panelPath` is `/`, which is the default (`Panel.ts:266`).
- `csrf=true`.
- `version`: overrides the manifest hash.
- `htmlLang`. Default: set `<html lang>` to the request locale only when the panel has more than one locale. `false` never sets it. A function returns the tag. Invalid tags are ignored (`ViewService.ts:289-299`).
- Activation (`shouldActivateViews`, :1360):
    - `views(false)` turns views off.
    - Otherwise, prod activates when a `dist/views` build exists **or** `views()` was called explicitly. An explicit call with no build fails `start()` through `initProd`.
    - Dev activates when `hasViewsClientEntry(cwd)` or there was an explicit call, and then scaffolds the client (`scaffoldViewsClient`).
    - An inactive views system makes `reply.view()` throw from `getViewService()`, with the reason (:1535-1553).

## What a views-only Panel still registers

`Panel.make().viewsOnly()` (`Panel.ts:3007`) is the public-site mode:

- Only the `auth` routes of `buildPanelRouteTable` are kept (`/auth/*`, when `auth()` is configured; `Panel.ts:2994`): no `/meta`, `/pages`, `/global-search`, `/media/*` or `/:resource/...`.
- No admin client: `serveAdminClient = _serveAdminClient && !_viewsOnly` (`Panel.ts:1830`), so no shell and no catch-all. In development the Vite dev server is still created for views, with the SPA fallback off.
- No bundled branding `/assets` mount (`mountDefaultAssetsIfNeeded`, `Panel.ts:1111`).
- Views, `panel.route()` and plugin routes, static mounts and `panel.notFound()` are unchanged.
- `panel.printRoutes()` (`Panel.ts:3024`) prints the route table, one `METHOD /path (source)` line per route in match order (e.g. `GET / (app)`). Before `start()` it builds the table on the spot, without plugin routes or the OpenAPI route (both are added during `start()`).

Without `viewsOnly()`, a Panel with views and no resources still registers:

- **Everything in `buildPanelRouteTable`** (`src/http/pipeline.ts:207-351`), under `basePath` (default `/kratosjs/api`), even with no resources:
    - `GET /meta`, `GET /meta/badges`.
    - `/auth/*` (only when `auth()` is configured).
    - `GET /pages/:page`, `POST /global-search`.
    - `POST /media/upload|delete`, `GET /media/file/:bucket/:token`.
    - All `/:resource/...` routes (404 for an unknown resource).
- **The admin SPA** is served unless `panel.adminClient(false)` (`Panel.ts:1082`, :1830). With the default `panelPath:'/'` its catch-all covers the whole domain for GETs no route matched. In dev the Vite dev server is created even with the SPA off (:1825-1841).
- **Cookies a views-only site can set**:
    - `kratos_flow` (HttpOnly, lax, 12 h), when a signed-out visitor gets a CSRF token.
    - `kratosjs_view_flash`: httpOnly, lax, path /, 15 s, set by `back({errors})` (`pipeline.ts:95-101`).
    - With `auth()`: `kratos_<guard>_session` and `kratos_<guard>_session_pending` (see `auth.md`).

## Gotchas

- **`csrf` on (the default) makes every views HTML answer `no-store`**, also for anonymous visitors (`ViewService.ts:190`): the page embeds the visitor's token. A public page that should be cached sets its own `Cache-Control` (and must then not rely on the embedded token).
- **Without `auth()`, `body: 'form'` routes skip CSRF** (there is no session to bind to); add `csrfProtection(panel)` to protect an anonymous form with the flow token.
- **`auth.user` in shared props** comes from a valid session cookie of the view guards even on bare routes; a token guard never fills it.
- **`viewAuth` treats cross-site and invalid sessions as "signed out"**: browsers are redirected 302 to `loginPath?redirect=<req.url>`, view requests get 409 plus `X-Kratos-Location`, and `onAuthFailure:'json'` gives 401 `missing_credentials`.
- **`back(data)` flashes only `data.errors`** (`pipeline.ts:95-99`); other keys are dropped. The flash cookie is unsigned, so the client can forge its contents.
    - `errorBag` keeps only the single `field`/message of a `ValidationError` (`pipeline.ts:22-25`).
- **The 409 version check runs only for GET view requests** (`ViewService.ts:242`). Dev has no version (`null`), so it never triggers there.
- **`getResolvedViewsConfig()` is cached.** The cache is cleared only by `views()` (`Panel.ts:1423`). If it is read before `panelPath()` changes, the default `loginPath` keeps the old path.
- **Status precedence**: `reply.status(code)` before `view()` is remembered by the view reply (`pipeline.ts:67-71`). `view(..., {status})` wins over it. `notFound()` presets 404.
- Route handlers registered with `panel.route()` come **before** the panel API table (`Panel.ts:2995`), so a custom route can shadow `/:resource/...` patterns.

## Tests

- `npx vitest run test/<name>.test.ts`:
    - `viewProtocol` (props, partials, lazy, `csrfToken` prop, `csrfProtection`), `viewRoutes`, `viewRedirect` (`safeRedirectPath`/`intended`/`viewAuth`).
    - `viewErrors` (errorView, notFound, 422), `viewHtmlLang`, `viewSubstitute`.
    - `viewsProdBuild`, `viewsStartup` (activation rules), `viteKratosViews`.
    - `routeLayer` (`adminRoute`/`requireAuth`/options/CSRF), `csrfSession` (session-bound CSRF, form routes, login CSRF), `panelHttpSecurity` (`viewsOnly()`, bodies, document CSP), `viewRoutes` (views cache headers).
- Client: `npx vitest run src/views/router.test.tsx src/views/views.test.tsx` in `packages/kratosjs-react`. Shared fixture: `test/viewTestPanel.ts`.
