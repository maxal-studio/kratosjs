# Theme D: HTTP bodies, security headers, viewsOnly, allowIps

### Action needed

- **Panel routes take JSON only.** The panel API, `/auth/*` and every `panel.route()` / app route answer
  `415 unsupported_media_type` (in the panel's error shape, before the body is read) to a body that is not
  `application/json`: forms, multipart, `text/plain`, `application/*+json`, or a body without a `Content-Type`; a
  declared body over the route's limit gets `413` before it is sent. Koa and Hapi used to
  parse urlencoded forms. A route that takes an HTML form opts in with `panel.route(..., { body: 'form' })`.
  Requests without a body (GET, an empty POST) are unaffected, and on a shared app (Express/Fastify `{ app }`,
  NestJS) the app's own routes keep their parsers. (Gamnoid #13)
- **Stricter security headers by default**, on every response the panel's server answers (API, admin
  shell, views, static files, errors, 404s, on every adapter): `X-Frame-Options: DENY` (was `SAMEORIGIN`),
  `Referrer-Policy: same-origin` (was `strict-origin-when-cross-origin`), and a real
  `Content-Security-Policy`: `default-src 'none'; frame-ancestors 'none'` on API answers, files and errors,
  and on HTML documents (admin shell, views, `reply.html()`)
  `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: <media origins>; media-src (the same); connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`
  plus `media-src` with the same sources (the admin shell's `script-src` also has `'unsafe-eval'`, which the
  admin client needs for serialized resource functions; it lets a script the page runs turn strings into
  code, see the security-headers docs for when to remove it). A views page that loads scripts, fonts or images from another origin, or that is
  framed by your own site, needs `panel.http({ securityHeaders: { adminCsp: base => ..., frameOptions: 'SAMEORIGIN' } })`
  or a per-route `securityHeaders` option. `securityHeaders: false` still turns them all off. (Gamnoid #20)
- **JSON answers are `Cache-Control: no-store`** unless the handler set a `Cache-Control` (errors too). Views
  pages that carry `auth.user` or a CSRF token (the default: `views({ csrf })` is on) are `no-store` with
  `Vary: Cookie` (were `private, no-cache`). (Gamnoid #20)
- **The admin shell carries its settings as JSON**: `<script type="application/json" id="kratos-settings">`
  with `{ apiBasePath, panelPath, i18n }` replaces the inline script that set `window.__KRATOS_API_BASE_PATH__`,
  `window.__KRATOS_PANEL_PATH__` and `window.__KRATOS_I18N__`. Update `@maxal_studio/kratosjs-react` together with
  the server: the React client reads only the element (a global could be clobbered by injected HTML). A custom
  client that read those globals, or a custom shell that set them, reads/writes the element instead. (Gamnoid #39)

### Added

- `panel.route(method, path, ...handlers, { body: 'form' })`: the route also reads
  `application/x-www-form-urlencoded` bodies, parsed flat into `{ key: string }` (no nesting: `a[b]=1` is the key
  `'a[b]'`; a repeated key keeps its first value; `__proto__`, `constructor` and `prototype` are dropped), within the
  route's `bodyLimit`. CSRF checks for form routes come with the new auth (theme G); the hook point is marked in
  `src/views/pipeline.ts`. (Gamnoid #13)
- `panel.http({ securityHeaders: { adminCsp: base => string | false } })` changes the HTML documents' policy, and
  `panel.route(..., { securityHeaders: { contentSecurityPolicy, frameOptions, referrerPolicy, extra } })` changes one
  route's (`contentSecurityPolicy` may be a function of the policy the answer would have; `frameOptions` also sets the
  policy's `frame-ancestors`). `frameOptions: false` leaves `frame-ancestors` out too. Media adapters'
  origins are added to `img-src` (`MediaAdapter.getContentOrigins()`: S3's bucket, endpoint and `publicUrl`,
  Local's absolute `publicUrl`). With `NODE_ENV=development` the document policy lets Vite's inline scripts and
  HMR websocket through. Exported: `documentCsp`, `resolveDocumentSecurityHeaders`, `API_CSP`. (Gamnoid #20)
- `panel.http({ allowIps: ['10.0.0.0/8', '203.0.113.7'] })`: every answer (routes, static files, the admin client,
  preflights, 404s) to a client outside the list is `403 ip_not_allowed`, on every adapter. The client is the
  socket's address, or the one `trustProxy` resolves from `X-Forwarded-For`; `panel.http()` refuses `allowIps` with
  `trustProxy: true` or a `/0` range (a client could pick its own address) and asks for a hop count or the proxies' addresses.
  A proxy or VPN in front stays the stronger option. (Gamnoid #19)
- `Panel.make().viewsOnly()`: a public site of views and app routes. The panel API, the admin client, its
  catch-all and the bundled `/assets` are not served; `/auth/*` stays when `auth()` is configured, and so does
  the signed private-media link route (`GET <basePath>/media/file/:bucket/:token`).
  `panel.printRoutes()` lists the routes the panel serves (`GET / (app)`), one per line. (Gamnoid #35)
- `@maxal_studio/kratosjs-nestjs` runs the shared HTTP contract suite on real Nest apps, on Express and on Fastify
  (`@nestjs/platform-fastify` 11.2.14 is a devDependency).
- For adapter authors: `classifyRequestBody`, `parseFormBody`, `readRawBody`, `compileClientFilter`,
  `compileAddressList`; `AdapterInitContext.clientAllowed`; `BodyLimitTable.match()` also returns the route's
  `body` and whether a panel route `matched`; `AdminSpaService.indexHeaders()` (the shell's headers).

### Fixed

- `NestAdapter.close()` (run by `panel.stop()`) no longer closes the server Nest owns: on Fastify it closed
  Nest's whole instance. It closes only the admin client's Vite dev server. `FastifyAdapter.close()` and
  `HapiAdapter.close()` leave a shared instance/server (`{ app }`) open unless their own `listen()` started it.
- The Hapi adapter sends the panel's security headers on its static files and admin client on a shared server too.
- The Koa adapter on a shared app keeps koa-bodyparser's defaults (JSON and forms) for the app's own routes.
- The Hapi adapter answers CORS preflights (`OPTIONS` with `Access-Control-Request-Method`) with 204, like the
  other adapters; it answered 404.
- The admin shell escapes the panel title and favicon path in the HTML, and the settings JSON escapes `<`, `>`, `&`
  and U+2028/2029, so a title or a catalog value cannot break out of the page. (Gamnoid #39)
- The Express adapter answers an unknown path on an app it owns with the panel's JSON 404 when no panel
  handler is installed, instead of Express's HTML page.
- Express and Koa matched a panel route's body rules case-sensitively while their routers do not: `POST /API/AUTH/LOGIN`
  with a form body reached the route without the 415 (Koa parsed the form) or the early 401. The rules now match
  every spelling the router matches.
- The admin shell no longer reads `$'`, `$&` or `` $` `` in the panel title or a translation as replacement patterns
  (they copied parts of the page into it).
- On an app the Koa adapter owns, an error outside the panel's routes (an unreadable static file) answers in the
  panel's error shape with the security headers; Koa's own error answer dropped every header.
- `allowIps` checks the panel's not-found answer on a shared app with the address the adapters check (the socket,
  through the panel's `trustProxy`), not the framework's `req.ip`.
- NestJS on Fastify with the admin client: `app.listen()` threw "Not found handler already set" (the adapter set
  fastify's not-found handler for the admin client's pages, and Nest sets its own). On a shared Fastify instance
  the admin client's pages are now `GET <panelPath>/*` routes; unknown paths stay the app's.
