# Views — SSR public pages (v3)

Views are a **public-site layer**, independent of the admin SPA: server-rendered,
SEO-ready React pages (landing pages, marketing sites, CMS front-ends) at top-level
paths. First visit → SSR HTML; client navigation → JSON page object (no reload).

## Register (views are on by default)

Views are **enabled by default** — no `.views()` call needed. The machinery activates
when the app has the views client present (dev: `views.html` + `src/views/*`; prod:
`dist/views` build), so API-only apps pay nothing. Call `panel.views(config)` only to
configure (`loginPath`/`assetsBase`/`csrf`/`guard`/`version`/`htmlLang`) or force dev scaffolding; `<html lang>`/`dir` follow the request locale automatically when `panel.i18n({ locales })` has more than one locale and the client router updates them on navigation (`htmlLang: false` keeps the template's `lang`, `true` sets it even with one locale, a function `(req, locale) => tag | undefined` chooses; invalid tags are ignored, `dir` comes from the locale);
`panel.views(false)` disables it.

```typescript
import { adminRoute, viewAuth, csrfProtection } from '@maxal_studio/kratosjs';

// A route handler returns reply.view(component, props).
panel.route('get', '/', (req, reply) => reply.view('Home', { title: 'Welcome' }));
panel.route('get', '/posts/:slug', async (req, reply) => {
	const post = await panel.getEm().findOne(Post, { slug: req.params.slug });
	if (!post) throw new NotFoundError('No such post'); // → panel.notFound() (else errorView / plain 404 page)
	return reply.view('blog/Show', { post });
});
```

**Status:** `reply.view()` keeps a status set earlier with `reply.status(code)` (handler or route middleware; chaining `reply.status(404).view(...)` works); `{ status }` in the 3rd argument wins; default 200. Applies to HTML and JSON answers; the client router renders a page whatever its status (a 422 _page_ is rendered, a 422 _error bag_ `{ errors }` goes to `useForm`).

## `panel.route()` — the ONE route primitive (replaces `registerRoute`)

`panel.route(method, path, ...handlers)` registers a **bare, top-level, public** route.
No base-path prefix, no auth. Every handler gets a view-capable reply
(`reply.view` / `reply.json` / `reply.html` / `reply.back`). All-but-last handlers are
middleware. Opt into cross-cutting concerns with exported middleware:

- **Route options** (an object before the handler): `{ auth: 'required' | 'optional', guard, abilities, bodyLimit: '10mb', body: 'form', securityHeaders }` (also `schema`, `rateLimit`, `openapi`) — `panel.route('get', '/me/export', { auth: 'required' }, handler)`. Custom routes are public until you add `auth` (or `adminRoute`/`viewAuth`); `'required'` answers 401 (also when the panel has no `auth()`).
- **Bodies are JSON only**: any other body (urlencoded, multipart, `text/plain`, no `Content-Type`) answers `415 unsupported_media_type` before it is read. A no-JS HTML `<form method="post">` needs `{ body: 'form' }`: `req.body` is flat strings (`a[b]` stays a key, first value of a repeated key, `__proto__`/`constructor`/`prototype` dropped); JSON still works there. Post a hidden `<input name="_csrf">` with the shared `csrfToken` prop: with `panel.auth()` configured, a form route checks it (and the Origin) itself; without auth add `csrfProtection(panel)`. The client router posts JSON, so `useForm` pages need nothing.
- `adminRoute(panel)` — makes it an admin/API route: prefixes `basePath` + requires a signed-in user (fails closed: `401` without `panel.auth()`; `{ auth: 'optional' }` for anonymous access).
- The request context (`getRequestContext().user`, forms, hooks) sees the user that `adminRoute`, `{ auth }`, `requireAuth` or `optionalAuth` attached.
- `requireAuth(panel)` / `optionalAuth(panel)` — auth without prefixing (same as the `auth` option; resolved per request, fail closed).
- `viewAuth(panel)` — protected page: browser → 302 to `loginPath?redirect=<url>` (`&redirect=` if `loginPath` has a query), view-XHR → 409. Your own login POST sends the user back with `reply.intended('/account')` (303) or `intendedPath(req, fallback)` — reads `redirect` from query or body, same-site paths only (`safeRedirectPath(value)` = the rule: single leading `/`, no `//`, `\`, control chars). Post the login form to `page.url` (keeps the query) or include `redirect` in the body. The admin login follows `?redirect=` itself.
- `csrfProtection(panel, { guard? })` — CSRF check on non-GET: the Origin check (403 `cross_site_request`; a write with neither `Origin` nor `Sec-Fetch-Site` is refused) and the session-bound token (the views guard's session, or before sign-in one bound to the HttpOnly `kratos_flow` cookie) in the `X-Kratos-CSRF` header (the Views client router sends it) or a `_csrf` body field, else `419 csrf_mismatch`. Pages get the token as the shared `csrfToken` prop; no cookie the page can read holds it (4.x's `kratosjs_csrf` cookie and `csrf` prop are gone). Don't mint your own tokens.
- `reply.back({ errors }, { fallback })` — redirects to the Referer only when it is on this site, else the fallback ('/').

`registerRoute(...)` is **deprecated** = `route(m, p, adminRoute(panel), ...h)`.

**404 page:** `panel.notFound((req, reply) => reply.view('errors/NotFound', { path: req.path }))` answers every unmatched path (after routes, static files and the admin SPA) with status 404; the API base path keeps the JSON 404 (`{ message: 'Cannot GET /x' }`, the default on every adapter). Ignored on NestJS.

**Error pages:** a `panel.route()` route (handler or middleware) that throws answers a _page_ when the request wants one (browser `Accept: text/html`, or a client-router visit): a 404 `HttpError` → `panel.notFound()` handler; anything else → `panel.errorView('errors/Error')` (props `{ status, message, code? }`) or `panel.errorView((req, reply, { status, message, code, error }) => reply.view(...))`; neither → a plain HTML page (browser) / the JSON error (router, which then hard-loads). Status kept. Message rule = the API's: `HttpError`/`ValidationError` message, else `'Internal server error'` (raw only with `NODE_ENV=development`). JSON stays for API clients, `adminRoute` routes and the router's 422 `{ errors }` bag. So: `throw new NotFoundError()` in view routes instead of `reply.status(404).html(...)`.

**Caching:** every views answer has `Vary: X-Kratos-View` (merged with a `Vary` the route set). HTML that carries a CSRF token (the default, `views({ csrf })` is on) or a signed-in `auth.user` is `no-store` + `Vary: Cookie`; other HTML `private, no-cache`; router JSON `no-store`. A `Cache-Control` set before `reply.view()` wins — only for pages with nothing personal.

**Security headers:** views pages (and `reply.html()`) get the document CSP `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: <media origins>; media-src (the same); connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'` plus `X-Frame-Options: DENY` — no inline scripts, no third-party scripts/fonts/APIs, no framing (development, any `NODE_ENV` but `production`, adds `'unsafe-inline'`, `ws: wss:` and `worker-src 'self' blob:` for Vite). Widen it for every HTML document with `panel.http({ securityHeaders: { adminCsp: base => base.replace("script-src 'self'", "script-src 'self' https://cdn.example.com") } })`, or for one route with `{ securityHeaders: { contentSecurityPolicy: base => …, frameOptions, referrerPolicy, extra } }`. To be framed by your own site set `frameOptions: 'SAMEORIGIN'` **and** `frame-ancestors 'self'` (per route via `contentSecurityPolicy`; at panel level `frameOptions: 'SAMEORIGIN'` does both). Route overrides can't remove a header.

**Public site only:** `Panel.make('web').viewsOnly()` serves views, app and plugin routes (+ `/auth/*` when `auth()` is set) — no resource API, no admin client, no catch-all, no bundled `/assets`. `console.log(panel.printRoutes())` after `start()` prints `GET /hello (app)` lines.

**Pages without JavaScript:** `reply.view('Terms', props, { hydrate: false })` answers plain HTML + stylesheets: no page data, module script or preload, so `contentSecurityPolicy: "default-src 'none'; style-src 'self'; form-action 'self'"` works. Forms are plain `<form method="post">` to a `{ body: 'form' }` route with `<input type="hidden" name="_csrf" value={csrfToken}>`; an anonymous form needs `{ hydrate: false, csrf: true }` (a signed-in page has the token anyway). Errors: `reply.back({ errors })`, or re-render with a 422 to keep the typed values; after success `reply.redirect(url, 303)`. No handlers, state, effects, `useForm` or `<Link method="post">` in such a page; no `style={{}}` under a strict `style-src`. Link to it with `<a href>`. Props never leave the server, the page's code does.

## Client (kratosjs-react `/views` + `/server`)

App owns `views.html` (shell with `<!--kratos-head-->`, `<!--kratos-app-->`,
`<!--kratos-page-->`), `src/views/entry-client.tsx` (`hydrateViewsApp`),
`entry-server.tsx` (`createServerRenderer`), and `src/views/pages/**/*.tsx` (auto-keyed
by path, e.g. `blog/Show`). In dev these auto-scaffold. Page components use:

```tsx
import { Head, Link, usePage, useForm } from '@maxal_studio/kratosjs-react/views';
export default function Show() {
	const { props } = usePage<{ post: Post }>();
	return (
		<article>
			<Head>
				<title>{props.post.title}</title>
			</Head>
			{/* ... */}
		</article>
	);
}
```

- `usePage()` / `useViewProps()` — current page/props.
- `<Link href method data only>` — client-side navigation (no reload); other origins and same-page `#anchors` are left to the browser; the router keeps `#hash` and never rewrites the address on hydration.
- `router.visit/get/post/reload({ only })` — programmatic; `reload({ only: ['x'] })` refetches named props only (partial reload).
- `useForm(initial)` — `data/setData/errors/processing/post(url)`; server 422 errors land in `errors`.
- `<Head>` — title/meta/link, SSR-serialized + client-synced; the client adopts the server's tags (`data-kratos-head`) by identity (meta name/property/http-equiv/charset/itemprop, link rel[+href]) — never duplicates; `views.html` defaults are overridden then restored.
- `/views` and `/server` load in plain Node (Vitest `renderToString` works, no `vi.mock`).
- Shared props (every page): `{ auth: { user }, locale, csrfToken }` (`auth.user` is the views guard's session user: `views({ guard })`, default the panel guard) — add more with `panel.viewShare(fn)`. `viewShare` fns, public metadata and function props of `reply.view()` resolve **concurrently** (`Promise.all`; later `viewShare` wins on a clash) — no ordering between them, keep them reads.
- `lazyProp(fn)` (core) — a prop evaluated only when named in a partial reload.

## Public metadata (SEO)

`panel.publicMetadata(data)` sets site-wide public info. The common SEO fields (`title`, `description`, `keywords`) are first-class (typed `PublicMetadata`, extra fields allowed); `data` is an object or `(req) => object`. **`title` defaults to the panel title** (`.title(...)`) when omitted. When configured, it's **auto-populated on `req.publicMetadata`** for every `panel.route()` handler (no middleware), resolvable anywhere via `await panel.resolvePublicMetadata(req)`, and auto-injected as the `publicMetadata` shared view prop.

```typescript
panel.publicMetadata({ description: '…', keywords: 'a,b' }); // title falls back to panel.title()
panel.route('get', '/posts', (req, reply) =>
	reply.view('blog/Index', { posts, title: `${req.publicMetadata?.title} — Blog` }),
);
```

## Layouts (shared top menu / footer)

A layout wraps every page. Define a component taking `{ children }` and pass it as
`layout` to BOTH entry files (must match or hydration breaks):

```tsx
// entry-server.tsx / entry-client.tsx
import Layout from './Layout';
createServerRenderer({ pages, plugins: pluginViews, layout: Layout }); // server
hydrateViewsApp({ pages, plugins: pluginViews, layout: Layout }); // client
```

Pages then render as `<Layout><Page/></Layout>`. The layout instance PERSISTS across
client-side navigation (menu/scroll state survive — only the page swaps). A page's
static `layout` property overrides the global one: `Login.layout = AuthLayout`.
Resolution: page static `layout` → entry-file `layout` → unwrapped.

## Plugins

A plugin registers view routes in `register()` and ships page components in a
**views manifest** `pages` (namespaced `pluginName::Key` at render), declared as
`"kratosjs": { "client": "<pkg>/client", "views": "<pkg>/views" }` in its package.json.
The app's views entries import `pluginViews` from **`virtual:kratos-views`** (only
`kratosjs.views` manifests — no plugin admin code in the public bundle);
`virtual:kratos-client` / `pluginClients` is for the admin entry only. Pages-only client
manifest → `views` may point at the same entry. A plugin with pages but no `views` field:
its pages are missing from `pluginViews` ("Unknown view component ns::Key").

```typescript
// client: import definePluginClient from '@maxal_studio/kratosjs-react/plugin' (NOT the
//         main index — that pulls the admin bundle into the views build). Pages import
//         from '@maxal_studio/kratosjs-react/views'.
//   definePluginClient({ name: 'blog', pages: { 'Post/Show': PostShow } })
// server: panel.route('get', '/posts/:slug', (req, reply) => reply.view('blog::Post/Show', { post }))
```

A plugin that ships views pages declares them in its `package.json`:
`"kratosjs": { "views": "<pkg>/<entry>" }` (the entry exports its `pages`), so the app's
`virtual:kratos-views` picks them up without the plugin's admin code.

## Build & deploy

`vite.views.config.mts` → `defineConfig(kratosViewsVite())`. Build script:

```
"build:views": "vite build -c vite.views.config.mts && vite build -c vite.views.config.mts --ssr src/views/entry-server.tsx"
```

Outputs `dist/views/client` (browser bundle + `views.html` + manifest) and
`dist/views/server/entry-server.js` (SSR). Prod (`NODE_ENV=production`) needs both. `start()` checks it: with `panel.views()` a missing build fails `start()` (before listening); without it, views source present + no build → a startup warning and views stay off (`reply.view()` throws "run build:views"). API-only app with leftover views files → `panel.views(false)`.
Assets served at `/views/assets` (configurable via `views({ assetsBase })`). Prod HTML preloads the page's own chunks + CSS from `.vite/manifest.json` (`modulepreload`); keep `kratosViewsVite({ base })` = `views({ assetsBase })`.

## Gotchas

- `--ssr` alone does NOT set Vite's `isSsrBuild`; pass the entry: `--ssr src/views/entry-server.tsx`.
- App `pages` come from `import.meta.glob('./pages/**/*.tsx')` (loaders); plugin `pages`
  are directly-imported components.
- Render from props only (avoid `Date.now()`/locale drift) to prevent hydration mismatch.
- The core package never imports React — SSR runs inside the app's Vite-built bundle.
