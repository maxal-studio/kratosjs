---
title: Views (SSR)
---

# Views — server-rendered public pages

Views are KratosJs's **public-site layer**: server-rendered, SEO-ready React pages
served straight from your backend, independent of the admin panel. The first browser visit gets full SSR HTML; subsequent navigations
fetch just the page's props as JSON and swap the component client-side, with no full
reload. **Data flows from your route handlers, not a separate REST API.**

## Register a view

Views are **enabled by default** — you don't call anything to turn them on. Just
register a route whose handler returns `reply.view(component, props)`. The SSR machinery
activates automatically once the app has the views client present (the `views.html` +
`src/views/*` files in development, or a `dist/views` build in production), so an
API-only app that never renders a view pays nothing.

```typescript
import { Panel, NotFoundError } from '@maxal_studio/kratosjs';

const panel = Panel.make('admin').httpAdapter(new ExpressAdapter()).panelPath('/admin'); // move the admin UI off '/', freeing it for your front end

// A handler returns reply.view(component, props).
panel.route('get', '/', (_req, reply) => reply.view('Home', { title: 'Welcome' }));

panel.route('get', '/posts/:slug', async (req, reply) => {
	const post = await panel.getEm().findOne(Post, { slug: req.params.slug });
	if (!post) throw new NotFoundError('No such post'); // → your 404 page (see "Error pages")
	return reply.view('blog/Show', { post });
});
```

### Status codes

`reply.view()` answers `200` unless the route chose another status: set it with
`reply.status(code)` (in the handler or a route middleware) or pass `{ status }`:

```typescript
reply.status(422).view('contact/Form', { errors });
reply.view('errors/Gone', {}, { status: 410 }); // the option wins over reply.status()
```

The status applies to the first load (HTML) and to client-router visits (JSON) alike. The
router renders a page whatever its status, so an error page or a form re-rendered with
`422` shows up like any other page.

Call `panel.views(config)` only to **configure** it (`loginPath`, `assetsBase`, `csrf`,
`version`, `htmlLang`) or to **force** activation (auto-scaffolding the client files in development).
Disable it entirely with `panel.views(false)`.

## `panel.route()` — one route primitive

`panel.route(method, path, ...handlers)` replaces `registerRoute` (still available,
deprecated). It registers a **bare, public, top-level** route whose reply can render a
view.

::: warning Custom routes are public
No auth runs on a `panel.route()` route unless you ask for it — even when `panel.auth()`
is configured and even when the path is under the API base path. Pick one:

```typescript
// Route options: auth without importing anything
panel.route('get', '/api/me/export', { auth: 'required' }, (req, reply) => reply.json({ id: req.authUser!.id }));
panel.route('get', '/feed', { auth: 'optional' }, (req, reply) => reply.json({ personal: !!req.authUser }));

// Admin API route at `${basePath}/reindex` (prefix + auth)
panel.route('post', '/reindex', adminRoute(panel), (req, reply) => reply.json({ ok: true }));
```

`{ auth: 'required' }` answers `401` without a valid session (and when the panel has no
`panel.auth()` at all) and sets `req.authUser`; `{ auth: 'optional' }` sets it when one is sent
and never blocks. Both accept the panel guard; `{ guard: 'web' }` names another session guard,
and `{ guard: 'api', abilities: ['orders:read'] }` a [token guard](/authentication/overview#api-tokens).
A write that a session cookie authenticates needs its CSRF token (see
[CSRF](#redirecting-back-and-csrf)). Route options combine: `{ auth: 'required', bodyLimit: '10mb' }`.
:::

The other route options: `bodyLimit`, `schema`, `rateLimit`, `openapi`, `body` and
`securityHeaders`. Routes read JSON bodies only (anything else gets `415`); `body: 'form'` also
reads plain HTML form posts, parsed flat into string values (see
[Request bodies](/backend/http-adapters#request-bodies-json-or-forms-on-opt-in-routes)).
`securityHeaders` changes this route's Content-Security-Policy, framing or referrer policy (see
[Security headers](#security-headers)).

Opt into cross-cutting concerns with exported middleware:

| Middleware              | Effect                                                                                                                                                                            |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `adminRoute(panel)`     | Prefix the API base path + require a signed-in user (401 without `panel.auth()`); `{ auth: 'optional' }` lets anonymous requests through.                                         |
| `requireAuth(panel)`    | Require auth (JSON 401), no path prefix. Same as `{ auth: 'required' }`.                                                                                                          |
| `optionalAuth(panel)`   | Attach the user when signed in; never block.                                                                                                                                      |
| `viewAuth(panel)`       | Protected page: browser → redirect to login (`?redirect=`), XHR → 409.                                                                                                            |
| `csrfProtection(panel)` | CSRF check on non-GET: the Origin check, then the page's `csrfToken` in the `X-Kratos-CSRF` header (the client router sends it) or a `_csrf` field in the body (`419` otherwise). |

```typescript
import { viewAuth } from '@maxal_studio/kratosjs';
panel.route('get', '/account', viewAuth(panel), (req, reply) => reply.view('Account', { user: req.authUser }));
```

### Back to the page after signing in

`viewAuth` sends a visitor to `loginPath` with the page they asked for:
`/login?redirect=%2Faccount`. The admin login page follows it. With your own login view,
send the user back with `reply.intended(fallback)` (a `303` redirect) or build the URL with
`intendedPath(req, fallback)`. Both read `redirect` from the query or from a posted
`redirect` field and accept only a path on this site (no other origin, `//host`, backslashes
or control characters); anything else goes to `fallback` (default `'/'`).

```typescript
import { intendedPath } from '@maxal_studio/kratosjs';

panel.views({ loginPath: '/login' });
panel.route('get', '/login', (req, reply) => reply.view('auth/Login', { redirect: intendedPath(req, '/account') }));
```

The page signs in through the panel's sign-in route, with its `csrfToken` prop (before
sign-in it is bound to the browser, which is what `/auth/login` checks), then goes on to the
page it was sent from:

```tsx
import { router, useViewProps } from '@maxal_studio/kratosjs-react/views';

export default function Login({ redirect }: { redirect: string }) {
	const { csrfToken } = useViewProps<{ csrfToken: string }>();
	async function signIn(email: string, password: string) {
		const res = await fetch('/kratosjs/api/auth/login', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', 'X-Kratos-CSRF': csrfToken },
			body: JSON.stringify({ provider: 'password', guard: 'web', email, password }),
		});
		if (res.ok) router.visit(redirect); // the next page gets the session's csrfToken
	}
	// ...a form that calls signIn...
}
```

`guard` names the views' session guard (`views({ guard: 'web' })`; leave it out to sign into
the panel guard). The answer may be `{ status: 'challenge' }` when two-factor is on; see
[Extending the Login Flow](/authentication/extending-login). `safeRedirectPath(value)` checks
any "return to" value by the same rule as `intendedPath`.

A plain HTML `<form method="post">` (no client router) sends a urlencoded body: give the
route `{ body: 'form' }`, or it answers `415`, and post the page's `csrfToken` prop as a hidden
`<input name="_csrf">`. With `panel.auth()` configured, a `{ body: 'form' }` route checks it
itself (against the views guard's session, or before sign-in the browser's token); add
`csrfProtection(panel)` on a panel without auth:

```typescript
panel.route('post', '/contact', { body: 'form' }, async (req, reply) => {
	// req.body: { email: '…', message: '…', _csrf: '…' } — every value a string
	reply.redirect('/thanks');
});
```

## Error pages

```typescript
panel.notFound((req, reply) => reply.view('errors/NotFound', { path: req.path }));
panel.errorView('errors/Error'); // props: { status, message, code? }
```

- **`panel.notFound(handler)`** answers requests that match no route, static file or admin
  path with status `404` (the API base path keeps its JSON 404). See
  [HTTP Adapters → Unknown paths](/backend/http-adapters#unknown-paths-panel-notfound). A
  `NotFoundError` (or any `404` `HttpError`) thrown by a view route renders it too.
- **`panel.errorView(component | handler)`** renders every other error thrown by a
  `panel.route()` route — its middleware included — with the error's status. A component
  gets the props `{ status, message, code? }`; a handler gets
  `(req, reply, { status, message, code, error })` with the status already set, and renders
  what it likes (`error` is the thrown value, for logging only).

They apply when the request wants a page: a browser navigation (`Accept: text/html`) or a
client-router visit. The message follows the API's rule: an `HttpError`'s (or
`ValidationError`'s, `400`) own message; any other error is a `500` showing
`Internal server error` (the raw message only with `NODE_ENV=development`) and is logged.
Headers of the error (`Retry-After`) are kept.

Without them, a browser gets a plain HTML error page with the status, and the client router
gets the JSON error (and then loads the URL as a full page, which shows that page). JSON stays
the answer for API clients (no `text/html` in `Accept`), `adminRoute(panel)` routes, and a
`ValidationError` on a client-router request (the `422` `{ errors }` bag `useForm` shows).
If the error page itself throws, the plain page is sent.

## Page components

Pages live in `src/views/pages/**/*.tsx`, keyed by path (`blog/Show`). They use the
`@maxal_studio/kratosjs-react/views` runtime:

```tsx
import { Head, Link, usePage, useForm } from '@maxal_studio/kratosjs-react/views';

export default function Show() {
	const { props } = usePage<{ post: Post }>();
	return (
		<article>
			<Head>
				<title>{props.post.title}</title>
				<meta name="description" content={props.post.excerpt} />
			</Head>
			<h1>{props.post.title}</h1>
			<Link href="/">← Home</Link>
		</article>
	);
}
```

- `usePage()` / `useViewProps()` — the current page and its props.
- `<Link href method data only>` — client-side navigation (no reload). Links to another
  site and `#anchors` on the current page are left to the browser; `href="/docs#install"`
  navigates and then scrolls to `#install`.
- `router.visit / post / reload({ only: ['x'] })` — programmatic navigation and
  **partial reloads** (refetch only named props). A visit to another origin is a normal page
  load (GET) or refused (other methods): the router never sends this app's cookies or CSRF
  token to another site.
- `useForm(initial)` — form state + submit; the server's validation errors land in
  `form.errors`.
- `<Head>` — title/meta/link, serialized during SSR and synced on the client. Each tag
  exists once: the client adopts the server-rendered tag with the same identity (meta by
  `name` / `property` / `http-equiv` / `charset` / `itemprop`; `canonical`, `icon` and
  `manifest` links by `rel`; other links by `rel` + `href`), and a tag of the same identity
  in `views.html` is overridden while the page is shown, then restored.
- **Shared props** on every page: `{ auth: { user }, locale, csrfToken }`. Add more with
  `panel.viewShare(fn)`. Mark a prop as fetch-on-demand with `lazyProp(fn)`.
- Props are resolved **concurrently**: the `panel.viewShare()` functions, the public
  metadata and every function prop of `reply.view(component, props)` start together (a
  later `viewShare()` still wins on a clashing key). Don't make one prop depend on another
  running first, and keep them to reads.

## Pages without JavaScript

A sign-in form, a consent screen or your terms need no client code. With `{ hydrate: false }`
a page is plain HTML and CSS:

```typescript
panel.route('get', '/terms', (_req, reply) => reply.view('Terms', {}, { hydrate: false }));

const strict = {
	securityHeaders: {
		contentSecurityPolicy:
			"default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
	},
};
panel.route('get', '/contact', strict, (_req, reply) => reply.view('Contact', {}, { hydrate: false, csrf: true }));
panel.route('post', '/contact', { body: 'form', ...strict }, async (req, reply) => {
	if (!req.body.email) return reply.back({ errors: { email: 'Enter your email' } });
	await sendMessage(req.body);
	reply.redirect('/thanks', 303);
});
```

```tsx
import { useViewProps } from '@maxal_studio/kratosjs-react/views';
import '../../styles/contact.css';

export default function Contact() {
	const { csrfToken, errors } = useViewProps<{ csrfToken: string; errors?: Record<string, string> }>();
	return (
		<form method="post" action="/contact">
			<input type="hidden" name="_csrf" value={csrfToken} />
			<input name="email" />
			{errors?.email && <p>{errors.email}</p>}
			<button>Send</button>
		</form>
	);
}
```

The answer has the page's HTML, its `<Head>` tags and its stylesheets. It has no page data, no
module script and no `modulepreload`, so it works under the strict policy above. Other scripts
of your own `views.html` stay.

- **The token.** A form posts the `csrfToken` prop as a hidden `_csrf` field. A signed-in
  visitor's page always has it. For an anonymous one ask with `csrf: true`, which sets an
  HttpOnly cookie; without it the page sets no cookie, and your route may let it be cached
  (`Cache-Control: public`). In development a form without a token is warned about.
- **Errors.** `reply.back({ errors })` shows the form again with the errors, but not what was
  typed: to keep that, answer the post with the page itself
  (`reply.status(422).view('Contact', { values, errors }, { hydrate: false, csrf: true })`). A post
  with an expired token gets your error page with `419`.
- **The check needs `panel.auth()`.** A `body: 'form'` route checks the token itself then. On a panel
  without auth, add `csrfProtection(panel)` to the route.
- **Props stay on the server.** They are never sent as data, also not to the client router: it
  loads the page as a document. Link to such a page with a plain `<a href>` to save that extra
  request. The page's _code_ is not secret: every page is part of the public bundle.
- **What does not work:** click handlers, state, effects, `useForm`, and `<Link method="post">`.
  The `style` prop needs `style-src 'unsafe-inline'`, and `<form action={fn}>` makes React add an
  inline script. In development, reload the page yourself after a change.
- An error page can be one too: `panel.errorView((_req, reply, error) => reply.view('Failed',
{ message: error.message }, { hydrate: false }))`.

## Layouts (shared top menu, footer, chrome)

A layout is a component that wraps every page — the place for your top navigation and
footer. Pass it as `layout` to **both** entry files (they must match, or hydration will
mismatch):

```tsx
// src/views/Layout.tsx
import type { ReactNode } from 'react';
import { Link, usePage } from '@maxal_studio/kratosjs-react/views';

export default function Layout({ children }: { children: ReactNode }) {
	const { props } = usePage<{ auth: { user: { name: string } | null } }>();
	return (
		<div>
			<header>
				<nav>
					<Link href="/">Home</Link>
					<Link href="/blog">Blog</Link>
					{props.auth.user ? <span>{props.auth.user.name}</span> : <Link href="/login">Sign in</Link>}
				</nav>
			</header>
			<main>{children}</main>
			<footer>
				<Link href="/privacy">Privacy</Link>
				<span>© {new Date().getFullYear()} Your Company</span>
			</footer>
		</div>
	);
}
```

```tsx
// entry-server.tsx
import Layout from './Layout';
export const render = createServerRenderer({ pages, plugins: pluginViews, layout: Layout });

// entry-client.tsx
import Layout from './Layout';
hydrateViewsApp({ pages, plugins: pluginViews, layout: Layout });
```

Every page now renders as `<Layout><Page /></Layout>` — no per-page wiring.

- **Persistent layout.** On client-side navigation the router swaps only the page inside
  the same `Layout` instance, so the header/footer never remount — menu state, scroll
  position, and open dropdowns survive between pages.
- **Per-page override.** A page's static `layout` property wins over the global one
  (e.g. a bare screen for `/login`):

    ```tsx
    import AuthLayout from '../AuthLayout';
    export default function Login() {
    	/* ... */
    }
    Login.layout = AuthLayout;
    ```

    Resolution order: the page's static `layout` → the entry-file `layout` → unwrapped.

## Public metadata (SEO)

Declare site-wide public info once with `panel.publicMetadata(...)`, then build per-page
SEO from it. The common SEO fields — `title`, `description`, `keywords` — are first-class
(typed as `PublicMetadata`; extra fields allowed). **`title` defaults to the panel title
(`.title(...)`)** when omitted. Pass an object, or a function of the request for
per-locale / per-tenant values:

```typescript
panel
	.title('Acme') // used as the default publicMetadata.title
	.publicMetadata({
		description: 'We make things',
		keywords: 'acme, widgets',
		// title omitted → falls back to 'Acme'
	});
```

Once configured, the resolved metadata is **auto-populated on `req.publicMetadata`** for
every `panel.route(...)` handler — no middleware to attach — so you can compose per-page
titles/descriptions right in the handler:

```typescript
panel.route('get', '/posts', (req, reply) =>
	reply.view('blog/Index', {
		posts,
		title: `${req.publicMetadata?.title} — Blog`,
		description: req.publicMetadata?.description,
	}),
);
```

Outside a route (or from anywhere with the panel), resolve it directly with
`await panel.resolvePublicMetadata(req)`. It is **also a shared prop** on every view, so
page components (or your `Layout`'s `<Head>`) can read it without the handler passing it:

```tsx
const { publicMetadata } = usePage<{ publicMetadata: { title: string } }>().props;
```

## Build and deploy

Your app owns a `vite.views.config.mts`:

```typescript
import { defineConfig } from 'vite';
import { kratosViewsVite } from '@maxal_studio/kratosjs/vite';
export default defineConfig(kratosViewsVite());
```

and a build script:

```json
"build:views": "vite build -c vite.views.config.mts && vite build -c vite.views.config.mts --ssr src/views/entry-server.tsx"
```

This emits `dist/views/client` (browser bundle, HTML shell, manifest) and
`dist/views/server` (the SSR entry). In development the server auto-scaffolds the
client files and renders through Vite; in production (`NODE_ENV=production`) both build
outputs must exist. Built assets are served at `/views/assets` (configurable via
`views({ assetsBase })`).

In production the HTML of a page links its own chunks from the Vite manifest
(`<link rel="modulepreload">`, plus `<link rel="stylesheet">` for its CSS), so the browser
fetches them with the HTML instead of after the entry script ran, and the page's CSS is
there before it paints. Keep `kratosViewsVite({ base })` and `views({ assetsBase })` equal
(both `/views/` by default).

`start()` checks the build in production: after `panel.views()` a missing (or broken) build
fails `start()` before the server listens; without that call, an app that has the views
source (`views.html`, `src/views/entry-server.tsx`) but no build starts with a warning
(views stay off, so `reply.view()` fails with the same advice). Build the views in your
deploy step, or call `panel.views(false)` if the app renders none.

## Plugins

A plugin registers view routes in `register()` and ships its page components in a
**views manifest** (namespaced `pluginName::Key`), declared in its `package.json` next to the
admin `client` entry:

```json
{ "kratosjs": { "client": "kratosjs-plugin-blog/client", "views": "kratosjs-plugin-blog/views" } }
```

```typescript
// views entry: export default definePluginClient({ name: 'blog', pages: { 'Post/Show': PostShow } })
// server register():  panel.route('get', '/posts/:slug', (req, reply) =>
//                       reply.view('blog::Post/Show', { post }))
```

The app's views entries import `pluginViews` from `virtual:kratos-views`, which bundles only
the `views` manifests; `virtual:kratos-client` (`pluginClients`, every plugin's admin
manifest) is for the admin entry. So a plugin's admin fields, widgets and slots never reach
the public site's bundle. A plugin whose client manifest holds only pages can point `views`
at the same entry. To name entries yourself, pass `client: { viewsEntries: ['pkg/views'] }` to
both `kratosViewsVite()` and `kratosAdminVite()` (development renders views through the admin
Vite config).

## Caching

One URL answers HTML (a page load) or JSON (a client-router visit), so every views answer
carries `Vary: X-Kratos-View`: a cache, or the browser's back button, never serves one for
the other. The defaults:

| Answer                                                          | `Cache-Control`     | Why                                                             |
| --------------------------------------------------------------- | ------------------- | --------------------------------------------------------------- |
| HTML with a CSRF token (the default) or a signed-in `auth.user` | `no-store`          | it is the visitor's own: no cache keeps it; also `Vary: Cookie` |
| HTML without either (`{ hydrate: false }`, `csrf: false`)       | `private, no-cache` | no shared caches; the browser revalidates                       |
| JSON (client-router visit)                                      | `no-store`          | it never replaces the cached HTML that history navigation shows |

A `Cache-Control` the route sets before `reply.view()` wins, and a `Vary` it sets is merged:

```typescript
panel.route('get', '/pricing', (_req, reply) =>
	reply.header('Cache-Control', 'public, max-age=300').header('Vary', 'Accept-Language').view('Pricing'),
);
```

Only do that for pages that show nothing personal: the HTML embeds the shared props
(`auth.user`, `csrfToken`). A [page without JavaScript](#pages-without-javascript) ignores a public
`Cache-Control` when the visitor is signed in, has a token or sees flashed errors.

## Security headers

Views pages get the panel's [security headers](/backend/http-adapters#security-headers) with
the document Content-Security-Policy:

```text
default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
img-src 'self' data: blob: <media origins>; media-src (the same); connect-src 'self'; frame-ancestors 'none';
base-uri 'none'; form-action 'self'
```

So in production a page runs only scripts from this origin (no inline `<script>`; the page
data travels as JSON, which is not run), loads images from here and from your media
adapters, calls only this origin's API, posts forms only here, and no site may frame it
(`X-Frame-Options: DENY`). In development (any `NODE_ENV` but `production`) Vite's inline
scripts, HMR websocket and reconnect worker are let through. A page that needs more (a CDN, web fonts, an analytics script, an embed) widens the
policy for every page, or for one route:

```typescript
panel.http({
	securityHeaders: {
		adminCsp: base => base.replace("script-src 'self'", "script-src 'self' https://plausible.io"),
	},
});

panel.route(
	'get',
	'/widget',
	{
		securityHeaders: {
			frameOptions: 'SAMEORIGIN', // also sets the CSP's frame-ancestors 'self'
		},
	},
	(_req, reply) => reply.view('Widget'),
);
```

`adminCsp` applies to every HTML document, the admin client's included. A route's
`securityHeaders` change or add headers; they cannot remove one.

## Document language (`<html lang>`)

When the panel has more than one locale (`panel.i18n({ locales: ['en', 'sq'] })`), each page is
rendered with `<html lang="…" dir="…">` for the request's locale (the same one as the `locale`
shared prop: `?lang=`, then `Accept-Language`, then the default), and the client router updates
both on navigation. A single-locale site keeps the `lang` of its `views.html`.

```ts
panel.views({ htmlLang: false }); // never change the template's lang
panel.views({ htmlLang: (req, locale) => (req.path.startsWith('/sq') ? 'sq' : 'en') });
```

The value must be a language tag (`en`, `sq-AL`); anything else keeps the template's. The
direction comes from `i18n({ directions })` (or the language itself, e.g. `ar` is `rtl`).

## Redirecting back and CSRF

- `reply.back({ errors })` goes to the `Referer` only when it is a page of this site; a
  Referer on another origin (or none) goes to `'/'`, or `reply.back(data, { fallback: '/contact' })`.
- Every page gets a `csrfToken` prop (unless `views({ csrf: false })`). For a signed-in visitor
  it is bound to their session (an HMAC of the session id with a key derived from the app
  secret); before sign-in, to a random HttpOnly `kratos_flow` cookie (`__Host-kratos_flow` in
  production). No cookie the page can read holds a token, so a script on a sibling subdomain
  can neither read nor plant one.
- Writes send it as `X-Kratos-CSRF` (the client router and `useForm` do) or as a `_csrf` form
  field. A missing or wrong token answers `419 { code: 'csrf_mismatch' }`; a write from another
  site, or one with neither `Origin` nor `Sec-Fetch-Site`, `403 { code: 'cross_site_request' }`.
- The token changes when the visitor signs in, out, or the session gets a new id: the next
  page visit brings the new one. Serve production over HTTPS (behind a TLS proxy is fine), or
  the browser drops the `Secure` cookies and every view form answers `419`.
- 4.x's `csrf` prop and its readable `kratosjs_csrf` cookie are gone: read `csrfToken`.

## Notes

- The core package never imports React — SSR runs inside your app's Vite-built bundle
  (which imports `@maxal_studio/kratosjs-react/server`).
- Render from props only (avoid `Date.now()` / locale drift in markup) to keep
  hydration stable.
- The address bar is the visitor's: hydration never rewrites it (a deep link keeps its
  `#hash`, and a page rendered by `panel.notFound()` keeps the requested path).
- `@maxal_studio/kratosjs-react/views` and `/server` load in plain Node, so a test can
  render a page component with `renderToString` (or `createServerRenderer`) without
  mocking the package.
- `vite build --ssr` needs the entry: pass `--ssr src/views/entry-server.tsx`.
