# Module: views (`src/views/`)

## Purpose

An Inertia-style SSR layer for public pages that live outside the admin SPA. A `panel.route()` handler calls `reply.view('Component', props)`. A browser navigation gets server-rendered HTML with the page object embedded. A client-router visit (`X-Kratos-View: true`) gets the page object as JSON. Core never imports React: rendering lives in the app's Vite SSR bundle, which imports `@maxal_studio/kratosjs-react/server`. This module also covers `panel.route()`'s own pipeline (`composeRoute`), CSRF, flash, safe redirects and error pages.

## Files

- `src/views/ViewService.ts` — `handleView` decision tree (:167), shared props (:249), cache headers (`setViewCacheHeaders` :64), prod build loading (`initProd` :116), dev SSR through Vite (`renderHtml` :289), placeholder substitution (:309), modulepreload tags from the manifest (:335).
- `src/views/pipeline.ts` — `composeRoute` (:203): the pipeline for every `panel.route()` route; `createViewReply` (:55) adds `view/back/intended`; `handleRouteError` (:126); `backTarget` (:32).
- `src/views/middleware.ts` — `viewAuth` (:28), `csrfProtection` (:68).
- `src/views/csrf.ts` — `mintCsrfToken`, `isCsrfTokenSigned`, `verifyCsrfToken` (signed double-submit).
- `src/views/protocol.ts` — header, cookie and element names; `ViewPage`; `lazyProp`/`resolveProps` (:104); `serializeViewPage` (escapes `<`).
- `src/views/flash.ts` — base64url JSON flash encode/decode (not signed).
- `src/views/redirect.ts` — `safeRedirectPath`, `intendedPath`, `withRedirectParam`, `REDIRECT_PARAM='redirect'`.
- `src/views/htmlLang.ts` — `isLanguageTag`, `applyHtmlLang` (rewrites `<html lang dir>`).
- `src/views/errors.ts` — `acceptsHtml`, `describeViewError` (same rule as the API's `describeError`), `fallbackErrorHtml`.
- `src/views/types.ts` — `KratosViewReply`, `ViewsConfig`, `ResolvedViewsConfig`, `RouteOptions`, `RouteOpenApi`, `AdminRouteConfig`, `BufferedRoute`, `ViewErrorInfo`, `ErrorViewHandler`.
- Wiring in `src/Panel.ts`:
    - `route()` :1200-1270, `registerRoute()` (deprecated, adds `adminRoute`) :1278.
    - `notFound()` :1074, `errorView()` :1106, `renderNotFound` :1120, `buildNotFoundHandler` :1128.
    - `views()` :1338, `shouldActivateViews` :1360, `viewShare` :1383, `publicMetadata` :1411.
    - `getResolvedViewsConfig`/`resolveViewsConfig` :1437-1455, `getViewService` :1471, `getCsrfSecret` :974.
    - Activation in `start()` :1671-1697, dev server binding :1740-1747.
    - `getRouteTable` :2876 (route() routes come before the panel API table).
- Client: `packages/kratosjs-react/src/views/` (`router.ts` sends the CSRF header at :190-194, `useForm.ts`, `hydrate.tsx`, `protocol.ts`), `packages/kratosjs-react/src/server/index.tsx`, scaffolding in `src/scaffold/viewsClient.ts`.

## Public API (`src/index.ts:104-145`)

- Middleware: `adminRoute(panel, {auth?})`, `requireAuth(panel)`, `optionalAuth(panel)` (from `src/http/routeMiddleware.ts`), `viewAuth(panel, {onAuthFailure?: 'redirect'|'json'})`, `csrfProtection(panel)`.
- `ViewService`, `lazyProp(factory)`, `isLazyProp`, `resolveProps(props, {only, except, partial})`.
- CSRF and flash helpers: `mintCsrfToken(secret?)`, `verifyCsrfToken(cookie, submitted, secret?)`, `encodeFlash`, `decodeFlash`.
- Errors and redirects: `describeViewError(err, req?)`, `safeRedirectPath(v)`, `intendedPath(req, fallback='/')`.
- Header constants:
    - `VIEW_HEADER='x-kratos-view'`, `VIEW_VERSION_HEADER`, `VIEW_ONLY_HEADER`, `VIEW_EXCEPT_HEADER`, `VIEW_COMPONENT_HEADER`.
    - `VIEW_RESPONSE_HEADER='X-Kratos-View'`, `VIEW_LOCATION_HEADER='X-Kratos-Location'`, `CSRF_HEADER='x-kratos-csrf'`.
- Cookie and element constants: `CSRF_COOKIE='kratosjs_csrf'`, `CSRF_COOKIE_SECURE='__Host-kratosjs_csrf'`, `csrfCookieName()`, `FLASH_COOKIE='kratosjs_view_flash'`, `VIEW_PAGE_ELEMENT_ID='__KRATOS_VIEW_PAGE__'`.
- Types: `ViewPage`, `LazyProp`, `KratosViewReply`, `KratosViewHandler`, `KratosRouteFn`, `RouteOptions`, `RouteOpenApi`, `ViewReplyOptions`, `AdminRouteConfig`, `ViewsConfig`, `HtmlLangOption`, `ResolvedViewsConfig`, `ViewShareFn`, `ViewRenderFn`, `ViewRenderResult`, `ViewErrorInfo`, `ErrorViewHandler`.
- Panel methods: `route(method, path, ...[options|middleware]..., handler)`, `views(cfg|false)`, `viewShare(fn)`, `publicMetadata(data|fn)`, `notFound(...h)`, `errorView(view|fn|false)`, `getViewService()`.
- `KratosViewReply` (`types.ts:10-34`):
    - `view(component, props?, {status?})`.
    - `back(data?, {fallback?})`: a 303 to a same-site Referer, otherwise to `fallback`.
    - `intended(fallback?)`: a 303 to `intendedPath`.

## `panel.route()` pipeline (`pipeline.ts:203`, `Panel.ts:1200`)

1. An options object may appear anywhere among the handlers. All option objects are merged (:1206-1213).
2. Before the user's handlers, in order: IP rate limits, the auth step, user/custom rate limits, then the schema validation step (:1239-1260).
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

## `reply.view()` (`ViewService.handleView`, :167)

1. Set `Vary: X-Kratos-View`, merged with any existing `Vary`. Set `Cache-Control`: `no-store` for JSON, `private, no-cache` for HTML. A `Cache-Control` the route set itself wins (:64-75).
2. **CSRF mint, on full HTML loads only, when `config.csrf`:**
    - It runs when the cookie is missing or not signed with `panel.getCsrfSecret()`.
    - Cookie `csrfCookieName()` with `{path:'/', sameSite:'lax', secure: NODE_ENV==='production'}`: **not httpOnly** (the client reads it) and no maxAge, so it is a session cookie (:183-192).
3. Partial reload: only when it is a view request with `only` or `except`, and the `X-Kratos-View-Component` header is missing or equals the component (:195-201).
    - Lazy props resolve only when named in `only`.
    - Function or promise props are awaited concurrently (`protocol.ts:104-135`).
4. Shared props (:249-274):
    - `auth: {user: req.authUser ?? null}` and `locale` (`panel.resolveLocale`).
    - `csrf`, when `config.csrf` is on.
    - `publicMetadata`, when configured.
    - Each `viewShare(req)` result, merged in order; later results win. Page props override shared props.
5. Flash: `kratosjs_view_flash`'s `errors` is merged into `props.errors`, then the cookie is cleared (:211-217).
6. View request: a GET whose client version differs from the server version gets 409 with `X-Kratos-Location: req.url`. Otherwise the page JSON is sent with `X-Kratos-View: true` (:227-236).
7. HTML:
    - **Prod**: `dist/views/client/<template>` plus `dist/views/server/entry-server.{mjs,js}` `render(page)`. The version is sha256(manifest)[:12].
    - **Dev**: `devServer.transformIndexHtml`, then `ssrLoadModule('/src/views/entry-server.tsx')`.
    - Placeholders: `<!--kratos-head-->`, `<!--kratos-app-->`, `<!--kratos-page-->`. The last becomes `<script type="application/json" id="__KRATOS_VIEW_PAGE__">`.

## CSRF (`middleware.ts:68`, `csrf.ts`)

- **Model**: a double-submit cookie.
    - Token = `<64-hex nonce>.<HMAC-SHA256(secret, "kratosjs:csrf:"+nonce) base64url>`.
    - Verification needs the cookie and the submitted value to be equal (timing-safe), and the cookie's signature to be valid. Failure is **419** `csrf_mismatch`.
- **Where the token is read**:
    - The `x-kratos-csrf` header comes first.
    - Then `req.body._csrf`, when it is a string (:75-76).
    - Whether a **urlencoded** `_csrf` field works depends on the adapter's body parser. The Express adapter installs only `express.json` (`packages/kratosjs-express/src/ExpressAdapter.ts:177`), so a no-JS `application/x-www-form-urlencoded` post there has no `req.body._csrf` and gets 419. Only the header (sent by the client router, which posts JSON) is reliable.
- GET, HEAD and OPTIONS skip the check.
- **Secret** (`Panel.ts:974-980`): `HMAC(jwtSecret, 'kratosjs:csrf')` when `auth()` is configured, otherwise **32 random bytes per process**. `auth()` resets it (`Panel.ts:2203`).
- **Cookie name**: `__Host-kratosjs_csrf` when `NODE_ENV==='production'`, else `kratosjs_csrf` (`protocol.ts:39`). The client reads both (`router.ts:192`).

## Config (`panel.views({...})`, defaults in `Panel.ts:1444-1455`)

- `template='views.html'` (relative to the app root; in prod looked up in `dist/views/client/`).
- `assetsBase='/views/'`. In prod `${assetsBase}assets` is mounted immutable static (`Panel.ts:1681-1685`).
- `loginPath`: `${panelPath}/login`, or `/login` when `panelPath` is `/`, which is the default (`Panel.ts:241`).
- `csrf=true`.
- `version`: overrides the manifest hash.
- `htmlLang`. Default: set `<html lang>` to the request locale only when the panel has more than one locale. `false` never sets it. A function returns the tag. Invalid tags are ignored (`ViewService.ts:277-287`).
- Activation (`shouldActivateViews`, :1360):
    - `views(false)` turns views off.
    - Otherwise, prod activates when a `dist/views` build exists **or** `views()` was called explicitly. An explicit call with no build fails `start()` through `initProd`.
    - Dev activates when `hasViewsClientEntry(cwd)` or there was an explicit call, and then scaffolds the client (`scaffoldViewsClient`).
    - An inactive views system makes `reply.view()` throw from `getViewService()`, with the reason (:1458-1475).

## What a views-only Panel still registers

- **Everything in `buildPanelRouteTable`** (`src/http/pipeline.ts:207-350`), under `basePath` (default `/kratosjs/api`), even with no resources:
    - `GET /meta`, `GET /meta/badges`.
    - `/auth/*` (only when `auth()` is configured).
    - `GET /pages/:page`, `POST /global-search`.
    - `POST /media/upload|delete`, `GET /media/file/:bucket/:token`.
    - All `/:resource/...` routes (404 for an unknown resource).
- **The admin SPA** is served unless `panel.adminClient(false)` (`Panel.ts:1014`, :1741). With the default `panelPath:'/'` its catch-all covers the whole domain for GETs no route matched. In dev the Vite dev server is created even with the SPA off (:1740-1747).
- **Cookies a views-only site can set**:
    - The CSRF cookie, on every full-HTML `reply.view()`.
    - `kratosjs_view_flash`: httpOnly, lax, path /, 15 s, set by `back({errors})` (`pipeline.ts:95-101`).
    - With `auth()`: `kratosjs_access_token`/`kratosjs_refresh_token` and `oauth_*` (see `auth.md`).

## Gotchas

- **`views({csrf:false})` does not turn off `csrfProtection`.** The middleware never reads `config.csrf` (`middleware.ts:68-83`), but with `csrf:false` no cookie is ever minted (`ViewService.ts:184`), so every protected write gets 419.
- **The CSRF cookie is minted only by a full-HTML `reply.view()`.** A client that never loaded a view page (an API caller, or a site of JSON routes only) has no cookie, so `csrfProtection` always answers 419.
- **Without `auth()` the CSRF secret is random per process.** After a restart, or across several instances, existing cookies fail verification (419) until the next full page load re-mints them (`ViewService.ts:184`).
- **`auth.user` in shared props is `null` on bare routes** even for a signed-in browser, because no auth step ran. Add `{auth:'optional'}` or `viewAuth`. When it is set, the full access-token payload is embedded in the HTML (`ViewService.ts:254`).
- **`viewAuth` swallows cross-site and invalid tokens as "signed out".** It uses `optionalAuthMiddleware` (`middleware.ts:33`): browsers are redirected 302 to `loginPath?redirect=<req.url>`, view requests get 409 plus `X-Kratos-Location`, and `onAuthFailure:'json'` gives 401 `missing_credentials`.
- **`back(data)` flashes only `data.errors`** (`pipeline.ts:95-99`); other keys are dropped. The flash cookie is unsigned, so the client can forge its contents.
    - `errorBag` keeps only the single `field`/message of a `ValidationError` (`pipeline.ts:22-25`).
- **The 409 version check runs only for GET view requests** (`ViewService.ts:230`). Dev has no version (`null`), so it never triggers there.
- **`getResolvedViewsConfig()` is cached.** The cache is cleared only by `views()` (`Panel.ts:1346`). If it is read before `panelPath()` changes, the default `loginPath` keeps the old path.
- **Status precedence**: `reply.status(code)` before `view()` is remembered by the view reply (`pipeline.ts:67-71`). `view(..., {status})` wins over it. `notFound()` presets 404.
- Route handlers registered with `panel.route()` come **before** the panel API table (`Panel.ts:2897`), so a custom route can shadow `/:resource/...` patterns.

## Tests

- `npx vitest run test/<name>.test.ts`:
    - `viewProtocol` (props, partials, lazy, CSRF mint), `viewRoutes`, `viewRedirect` (`safeRedirectPath`/`intended`/`viewAuth`).
    - `viewErrors` (errorView, notFound, 422), `viewHtmlLang`, `viewSubstitute`.
    - `viewsProdBuild`, `viewsStartup` (activation rules), `viteKratosViews`.
    - `routeLayer` (`adminRoute`/`requireAuth`/options/CSRF).
- Client: `npx vitest run src/views/router.test.tsx src/views/views.test.tsx` in `packages/kratosjs-react`. Shared fixture: `test/viewTestPanel.ts`.
