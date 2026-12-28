# Plan 1: views without client JavaScript (`hydrate: false`)

Status: reviewed 2026-12-28, findings applied. Ships in 5.4.0. Additive: nothing changes for a page that does not ask for it.

## Goal

Server-rendered HTML and CSS only, for sign-in, consent, legal and landing pages: no inline page payload, no entry
script, no `modulepreload`, no cookie unless the page needs one. It must work under
`default-src 'none'; style-src 'self'; form-action 'self'` (Gamnoid #35).

## API

```ts
panel.route('get', '/terms', (req, reply) => reply.view('Terms', {}, { hydrate: false }));
panel.route('get', '/signin', (req, reply) => reply.view('SignIn', {}, { hydrate: false, csrf: true }));
```

- `ViewReplyOptions.hydrate?: boolean` (default `true`), per page. No site-wide switch: it would silently break plugin
  pages, which need JavaScript.
- `ViewReplyOptions.csrf?: boolean`: put `csrfToken` in the page's props. Default: a hydrated page always (as today); a
  static page when the visitor is signed in (the token then sets no cookie). An anonymous form asks with `csrf: true`.

## Server (`src/views/ViewService.ts`)

1. **Client-router request** (`X-Kratos-View: true`) for such a page: never the page JSON (the props stay on the server;
   that is a documented promise). Answered **first**, before the session, the CSRF cookie, the props and the flash
   cookie (or `back({ errors })` would lose its errors): 409 with `X-Kratos-Location`, always `no-store`. GET and HEAD:
   `req.url`. Another method: the Referer's path, with a warning in development (a hydrated form posting to a route that
   renders a static page should redirect). In `handleRouteError` a client-router request whose `errorView` is static gets
   the JSON error, so a hydrated form can show it.
2. **CSRF**: `csrfTokenFor()` runs only when the page gets a token. `personal = user || token`; a page with a user, a
   token or flash errors is `no-store` even when the route set a public `Cache-Control`.
3. **Refused forms**: a browser that posts a plain form with an expired token gets the app's error page with 419 (403 for
   another site), not JSON: on routes outside the admin API, for requests that accept HTML and are not client-router ones.
4. **Shell**: every `<script type="module">` and `<link rel="modulepreload">` leaves the HTML shell, in production (once)
   and in development (after `transformIndexHtml`). Other scripts of the app's `views.html` stay. `<!--kratos-page-->`
   becomes empty.
5. **CSS in production**: the shell's stylesheets stay; the page's own from the manifest, without `modulepreload`s (the
   tags are cached per component and kind).
6. **CSS in development**: new optional `AdminSpaDevServer.collectCss(entries)`, walking `vite.environments.ssr`'s module
   graph from the client entry and the page, following static imports only (`transformResult.deps`, not `dynamicDeps`, or
   every page's CSS would come along), `isCSSRequest`, without `?inline|url|raw`, prefixed with Vite's base.
7. **Rendering**: `render(page, { static: true })`; `createServerRenderer` uses `renderToStaticMarkup` then.
8. **Development help**: an anonymous page with `<form method="post">` and no `csrf: true` logs one warning.

## Client (`packages/kratosjs-react`)

- `createServerRenderer`'s second argument. The router keeps the `#anchor` when a 409 sends it to the URL it asked for.

## Limits to document

No click handlers, state or effects; forms are plain posts to `{ body: 'form' }` routes with a hidden `_csrf`, errors
come back with `reply.back({ errors })` (errors only, not the typed values: re-render with a 422 to keep those); the
props are server-only but the page's code is not (every page is a public client chunk); `<form action={fn}>` makes React
add an inline script; `<Link method="post">` is a plain link; module scripts of the app's own `views.html` go too; a strict `style-src 'self'` also blocks `style={{…}}`
attributes; after a change in development, reload by hand.

## Tests

Production and development shells; no payload/script/preload/cookie; token only with `csrf: true`; props never sent as
JSON (GET and POST, `notFound`, `errorView`); global default and override; caching headers; a form round trip with
errors on every adapter (contract suite); CSS collection against a real Vite server; `examples/app` in a real browser
under the strict CSP, built and in development, and a hydrated page linking to a static one.

## Docs

`docs/backend/views.md` (section "Pages without JavaScript"), `docs/modules/views.md`, the skill's views reference,
CHANGELOG. CLI: nothing (checked: the scaffolded entries need no change).
