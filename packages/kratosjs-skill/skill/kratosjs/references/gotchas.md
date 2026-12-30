# Gotchas

Non-obvious pitfalls. Read this first when a relation, deeplink, total, or projection misbehaves.

## Upgrading to 5.0 (checklist for a 4.x app)

The full guide is the docs site's "Migrating to v5" (every "Action needed" line of the 5.0.0 CHANGELOG has a row there). The changes agents trip on:

- [ ] Bump every `@maxal_studio/kratosjs*` package and the official plugins to `^5`; Node `>=22.17.0`; re-install this skill (`npx @maxal_studio/kratosjs-skill@latest --force`).
- [ ] Sign-in is session and token guards, no JWTs: configure `auth({ secret, users, guards: { admin: sessionGuard(...), api: tokenGuard(...) } })` (the 4.x `jwt` config is shimmed with a warning); every user signs in again once. `references/auth.md`.
- [ ] Auth state lives in the app's database (`kratos_*` tables, gotcha #19); production refuses `MemoryAuthStore`, a panel without `auth()` and a secret under 32 characters.
- [ ] Custom clients send the session's CSRF token (`X-Kratos-CSRF`, else `419`); only `Authorization: Bearer` selects token guards.
- [ ] Exports name their export action and row/bulk actions send `recordIds` (gotcha #21); `exportable(false)` is refused by core.
- [ ] Filters fail closed and one `scope` hook covers every read; custom `DataAdapter`s apply `options.scope` / `params.scope`; hooks and `dataFilter` see stored rows (mark secret columns `hidden: true`).
- [ ] A challenge `verify` that answers an object is judged by `.passed`; plugins that check a factor call `factors.reserve()` before and `succeeded()` after (`references/plugins.md`).
- [ ] S3 users install `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner`; `await adapter.getClient()`.
- [ ] Tests: `InMemoryHttpAdapter` listens on `127.0.0.1`; use `createTestClient(panel)`; a session from `actingAs()` never counts as a recent confirmation, so tests of fresh-auth routes sign in with `client.login()`.

## Upgrading to 4.0 (checklist for a 3.x app)

The full guide is the docs site's "Migrating to v4". The changes agents trip on:

- [ ] Bump every `@maxal_studio/kratosjs*` package and the official plugins to `^4`, MikroORM to `>=7.2.14`, vite to `>=7.3.8`; re-install this skill (`npx @maxal_studio/kratosjs-skill@latest --force`), an installed copy does not update itself.
- [ ] Create/update answers are `{ data: record, … }`: replace `body.data.data` with `body.data` (clients and tests).
- [ ] Validation runs before `beforeCreate`/`beforeUpdate`: move hooks that fill required fields to `beforeValidate`.
- [ ] A client on another origin needs `panel.http({ cors: { origin: [...], credentials: true } })`; bodies over 1mb need `{ bodyLimit }`; behind a proxy set `trustProxy`.
- [ ] `throw new Error('… not found')` is now a 500 "Internal server error": throw `NotFoundError`/`ForbiddenError`/`ConflictError`/`BadRequestError`.
- [ ] Error bodies are `{ message, code, requestId, details? }`: compare with `toMatchObject`, not `toEqual`.
- [ ] `adminRoute(panel)` without `panel.auth()` answers 401 (use `{ auth: 'optional' }` for anonymous access).
- [ ] Production needs a JWT secret of 32+ characters; users sign in again once after the upgrade. (5.0: the secret is `auth({ secret })`, see `references/auth.md`.)
- [ ] File fields posted by your own client need `{ key, receipt }` from the upload answer; deletes need the receipt.
- [ ] `disabled()`/`readOnly()`/`hidden()` fields are not saved: add `.dehydrated()` or set the value in a hook.
- [ ] Lists filter and sort only by declared `filters()` / `sortable()` columns, populated relations send only safe fields (`select` them), page size ≤ 100.
- [ ] The admin bundle builds to `dist/admin-client` (Dockerfiles and deploy scripts).
- [ ] `POST /:slug/list` no longer returns `widgets`: custom clients call `POST /:slug/widgets`.
- [ ] Hooks read `ctx.request` / `ctx.ip` / `ctx.em` (`ctx.http` is gone).
- [ ] Hand-made `KratosRequest`/`KratosReply` mocks add `id`/`log` and `statusCode`/`getHeader()` (or use `buildKratosRequest()`/`createReply()`).
- [ ] `new FastifyAdapter({ bodyLimit })` / `new HapiAdapter({ bodyLimit })` → `panel.http({ bodyLimit })` (adapter option deprecated).
- [ ] Views entries import `pluginViews` from `virtual:kratos-views` (not `virtual:kratos-client`); plugins with Views pages add `"kratosjs": { "views": "…" }`; view routes `throw new NotFoundError()` instead of `reply.status(404).html(...)`.
- [ ] Update `@maxal_studio/kratosjs-react` with the server: the admin shell's settings are JSON in `<script type="application/json" id="kratos-settings">` (`{ apiBasePath, panelPath, i18n }`); the server no longer sets `window.__KRATOS_*__` globals and the React client no longer reads them. A custom client or shell reads/writes the element; rename `<!-- VALAJS_* -->` placeholders in `index.html` to `<!-- KRATOS_* -->`.
- [ ] Panel routes take JSON only: a urlencoded/multipart/`text/plain` body (or one without `Content-Type`) gets `415 unsupported_media_type`. A no-JS HTML form route adds `{ body: 'form' }` (flat string values).
- [ ] Stricter security headers: `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`, a real CSP (no inline or third-party scripts on HTML, no framing). A page that loads a CDN script/font/image or is framed by your site needs `securityHeaders.adminCsp` / `frameOptions: 'SAMEORIGIN'` or a per-route `securityHeaders` (see #13b).
- [ ] JSON answers are `Cache-Control: no-store`; views pages with the CSRF token (the default) or a user are `no-store` + `Vary: Cookie` (were `private, no-cache`).
- [ ] `panel.route()` paths with `*`, `?`, `(…)`, `{…}`, `+` throw: use `:name` and `panel.notFound()`.
- [ ] No seeded `admin@example.com` / `password`: seed from `ADMIN_SEED_EMAIL` / `ADMIN_SEED_PASSWORD` (see getting-started).
- [ ] `recordTitleAttribute` functions that returned HTML now show the tags (titles render as text); identity HTML belongs in `stripHtml(false)` columns.
- [ ] Table cells that show a media variant other than `thumbnail` resolve it on the server (`references/media.md`).
- [ ] Several instances behind a load balancer: give the panel a shared `panel.http({ rateLimitStore })` (Redis). Sign-in, two-factor and route limits all count there; with the memory default each instance allows the full limit. A Redis store must count and set the expiry in one Lua script (`INCR`, then `PEXPIRE` when `PTTL` < 0), decrement only above 0, and let Redis errors throw (the docs' HTTP adapters page has it): a count without an expiry blocks that key for good, and an error read as 0 turns the limit off.

## 0. v2: HTTP adapter is required; handlers are framework-neutral

Since v2 the core has no HTTP framework built in. Every panel needs an adapter or `start()` throws — Express (default), Fastify, Hapi, or Koa, same neutral handler API:

```ts
import { ExpressAdapter } from '@maxal_studio/kratosjs-express';
Panel.make('admin').httpAdapter(new ExpressAdapter());
// or FastifyAdapter / HapiAdapter / KoaAdapter from @maxal_studio/kratosjs-fastify / -hapi / -koa
```

Since v4 every adapter honours `panel.http({ bodyLimit, uploadBodyLimit, cors })`. Defaults: `bodyLimit: '1mb'` (a bigger body gets a JSON 413), `uploadBodyLimit: '50mb'` (media upload routes), `cors: false` (no CORS headers). Raise one route's limit with `panel.route('post', '/imports', adminRoute(panel), { bodyLimit: '20mb' }, handler)`. A client on another origin needs an allow-list: `cors: { origin: ['https://app.example.com'], credentials: true }`.

Custom routes get `(req: KratosRequest, reply: KratosReply)` — NOT Express `req`/`res`. Use `reply.json/send/html/redirect/redirectTo`, `reply.header(k, v)` (not `res.setHeader`), `req.header('x')` / `req.host` (not `req.get(...)`). New in v2: `getRequestContext()` and server `t()` work inside custom routes. For raw framework access use `getExpressApp(panel)` and register raw routes **before** `start()`: at `start()` the adapter mounts the panel's 404 handler, so later routes never match (see #12b). Prefer `panel.route()`, which works before or after. `panel.middleware([...])` takes `(req, reply, next)` where `next()` returns a promise.

## 0b. Relocating the admin UI: `.panelPath()` (backend-only)

By default the admin SPA is served at the domain root `/` (API is separate, at `.path()`, default `/kratosjs/api`); the 4.0 CLI scaffold sets `.panelPath('/admin')`. To move the UI to e.g. `/admin` and free `/`, set ONLY `panel.panelPath('/admin')` on the backend — **no vite.config change**. `kratosAdminVite()` builds with a relative asset base and the server drives the Vite base from `panelPath` (dev server base + rewriting the built index.html). The React client auto-picks the router basename from the shell's `#kratos-settings` JSON. Outside the panel path everything 404s (own `/` via the raw framework instance before `start()`). Default `'/'` = root, no config needed.

## 1. `extraFields` before `populate`

On `TableBuilder`, `.extraFields([...])` **replaces** the projected-field list, while `.populate([...])` **appends** relation paths to it. If you call them in the wrong order, `extraFields` wipes the populated relations off each row.

```ts
.extraFields(['image'])                                 // ✅ first
.populate([{ path: 'brand' }, { path: 'category' }])    // ✅ then
```

## 2. Name a formatted relation column differently from the field

A column's `formatStateUsing` result is written back to `row[columnName]`. If the column is named `brand` and returns HTML, it **overwrites the raw `row.brand` object** that your deeplink `id: (_, row) => row.brand?.id` needs → the id is `undefined` → the deeplink falls back to the resource **list** instead of the record.

Fix: name the virtual column `brandCard` (not `brand`) and read `row.brand` inside the formatter/deeplink.

## 3. Locked fields are not saved; the server sets a relation's FK

The server saves only what the form lets the user edit: a `disabled()`, `readOnly()` or `hidden()` field (conditions evaluated per operation, also inside a hidden section/tab) and any field the permissions plugin hides or makes read-only are dropped from create/update. A condition on a field the user's form lacks reads the stored value, never the one a client sends (5.5). To save a hidden or locked value anyway, add `.dehydrated()`; to show a field but never save it, `.dehydrated(false)`; values set in `before*` hooks are always saved.

Relation create needs no FK field in the child form (v4): the server sets `foreignKey` to the parent's `localKey` value after validation. Text fields must be strings (number inputs — `.type('number')`/`.numeric()` — also accept a JSON number; a plain `TextInput` sent `42` is a 400), hidden inputs plain values (never an object), select/radio values one of their fixed options.

## 4. Deeplink id must be a non-empty string

`deeplink({ resource, id })` routes to the list when `id` resolves to a falsy value. Use `idField: 'brand.id'` (5.6+: an empty one is plain text), or coerce and guard: `id: (_, row) => String(row.brand?.id ?? '')`. A falsy id is the usual cause of "clicking the cell goes to the list, not the record."

## 5. After-delete hooks only get ids

In `afterDelete`, `ctx.output.records` holds only ids — the rows are already gone. Capture anything you need (e.g. affected parent ids to recompute a total) in `beforeDelete` and stash it on `ctx` (`(ctx as any).__ids`). See `references/hooks.md`.

## 6. Media resolves from `key`, not just `url`

Local media is served from `uploadPath/<key>`. Seeding image URLs alone isn't enough — copy the files under the uploads directory keyed to match, and resolve with `panel.resolveMediaUrl(media)`. Clear + re-copy seed images on every reseed.

## 7. Truncating tables: FK checks + reserved words

To reset tables (and auto-increment ids) in a seeder, disable FK checks and truncate children-first. Backtick reserved table names:

```ts
const conn = em.getConnection(); // the driver's connection: execute() runs raw SQL
await conn.execute('SET FOREIGN_KEY_CHECKS = 0');
for (const table of ['order_item', '`order`', 'product', 'brand']) {
	await conn.execute(`TRUNCATE TABLE ${table}`);
}
await conn.execute('SET FOREIGN_KEY_CHECKS = 1');
```

## 8. Use the request's EntityManager

In hooks use `ctx.em` (the request's fork), in action handlers the `em` argument, in routes `getRequestContext()?.em`. Outside a request (seeders, jobs) fork yourself: `panel.getEm().fork()`. Don't reuse the global EM across requests. The request's fork is made on first use (requests that never query don't fork), and all of these share it.

## 9. Actions must be declared; lists accept only what the table declares

A handler in `actions()` runs only for an action the table declares (`actions`, `bulkActions`, `headerActions`) and the user still sees after `tableSchemaFilter`; its `formData` is validated against the action's form (only its fields arrive) and its records go through the find hooks and `dataFilter('action', { action })` (v5; exports run `dataFilter('export', { format })`). List, export and related-list requests accept only declared filters with plain values (no `$` operators, no undeclared `a->b` paths: `400`), query-builder rules on their filter's constraints, the table's own tabs, `sortable()` columns, `perPage` ≤ 100 (or the largest `recordsPerPageOptions`). Your own hooks may add any filter. Populated relations send only `select` fields, else every field except hidden/lazy/secret-looking ones.

## 10. Throw typed errors — a plain `Error` is a generic 500

The HTTP status comes from the error's class, never from its message: `BadRequestError` 400, `UnauthorizedError` 401, `ForbiddenError` 403, `NotFoundError` 404, `ConflictError` 409, `PayloadTooLargeError` 413, `new HttpError(status, message, { code, details })` for anything else (all exported from `@maxal_studio/kratosjs`). Any other error answers `500 { message: 'Internal server error' }` and is logged (the raw message only when `NODE_ENV=development`). v3 mapped messages containing "not found" to 404 — v4 does not, so `throw new Error('Order not found')` in a hook or route is now a 500.

```ts
import { ConflictError, NotFoundError } from '@maxal_studio/kratosjs';
if (!order) throw new NotFoundError('Order not found');
if (record.isLocked) throw new ConflictError('Record is locked', { code: 'record_locked' });
```

Every error answer is `{ message, code, details?, requestId }` + `X-Request-Id` (auth answers also `error`, a copy) — including 413/invalid-JSON/missing-credentials answers sent before a route runs. Change the shape for your API with `panel.http({ formatError: (info, req) => body })`; answer errors from your own code with `sendError(reply, error)`.

## 11. `min` / `max` measure the value's kind

On text fields `.min(12)` is 12 **characters**; with `.numeric()` or `.integer()` on the same field it compares the **number**; on arrays it counts items. Use `.minLength()`/`.minValue()` to be explicit. `.regex(/…/i)` keeps `i`/`m`/`s`/`u` flags.

## 11b. File fields need upload receipts

A client that saves a record with a **new** file key must send `{ key, receipt }` from the upload answer (same user, field's bucket) — a bare key the record doesn't already hold is **400**. Seeders/jobs using `panel.transformMediaFieldsForStorage(data, form)` (no options) are unaffected. Custom settings routes: `req.transformMediaFieldsForStorage(data, form, storedValues)` so stored keys are kept.

## 12. Resource API envelope

`POST /:slug` (201) and `POST /:slug/update/:id` answer `{ data: record, message, metadata }`, like `GET /:slug/:id` (`{ data: record, metadata }`). Read `body.data.id` — v3 nested it as `body.data.data`.

## 12b. Raw Express routes go before `start()`; plugins must register cleanly

An Express app created by the panel gets the panel's 404 handler at `start()`, so routes added to `adapter.getNative()` afterwards never match — add them before `start()` or use `panel.route()`. A plugin whose `register()` throws makes `panel.start()` fail (it used to be logged and skipped).

## 13. `req.ip` behind a proxy needs `trustProxy`

Behind a load balancer `req.ip` is the proxy's address until you set `panel.http({ trustProxy: 1 })` (hop count, `true`, or addresses/CIDRs/`loopback`). It applies to every adapter; `X-Forwarded-For` is read right to left, so clients cannot spoof it. Don't parse `X-Forwarded-For` yourself. `req.protocol`/`req.host` likewise use `X-Forwarded-Proto`/`X-Forwarded-Host` only from a trusted proxy.

## 13b. Security headers, CSRF and sign-in limits are on by default

Every response (API, admin, views, files, errors, 404s) gets nosniff, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`, `Cross-Origin-Opener-Policy: same-origin`, HSTS in production, and `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`; HTML documents (views, `reply.html()`, the admin shell) get `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: <media origins>; media-src (the same); connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'` (admin shell: `script-src` also `'unsafe-eval'`; while the Vite dev server serves, i.e. any `NODE_ENV` but `production`: `'unsafe-inline'` + `ws: wss:` + `worker-src 'self' blob:` for Vite). JSON answers are `Cache-Control: no-store`. Widen the HTML policy with `panel.http({ securityHeaders: { adminCsp: base => base.replace("img-src 'self'", "img-src 'self' https://cdn.example.com") } })` (applies to views too), per route with `panel.route(..., { securityHeaders: { contentSecurityPolicy: base => …, frameOptions, referrerPolicy, extra } }, handler)`, or turn everything off with `securityHeaders: false`. A route's `frameOptions` alone does not allow framing: also change `frame-ancestors` in its CSP. Route overrides change or add, never remove. `panel.use()` middleware does not run for static files, the admin shell or 404s — set headers for everything with `securityHeaders.extra`. Cookie-authenticated writes from another site get `403 cross_site_request`, and (5.0) every cookie-authenticated write needs the session's CSRF token in `X-Kratos-CSRF` (`419 csrf_mismatch`); list other front ends in the CORS allow-list. Sign-ins are limited (429). In tests use `createTestClient(panel)` (`@maxal_studio/kratosjs/testing`): it sends `Origin` and the CSRF token; personal access tokens (`client.withToken()`) work only on routes with a token `guard`, never the panel API.

## 13c. JSON-only bodies; `body: 'form'` for plain HTML forms

The panel API, `/auth/*` and every `panel.route()` answer `415 unsupported_media_type` to a body that is not `application/json` — before reading it, on every adapter. `panel.route('post', '/contact', { body: 'form' }, csrfProtection(panel), handler)` also reads `application/x-www-form-urlencoded`: `req.body` is `{ key: string }` (no nesting, first value of a repeated key, `__proto__`/`constructor`/`prototype` dropped), within the route's `bodyLimit`. With `panel.auth()` configured, a form route checks the Origin and the session-bound CSRF token itself (5.0); post the page's `csrfToken` prop as a hidden `_csrf` field. Without auth, add `csrfProtection(panel)`. Multipart is never parsed: uploads go through the media routes (base64 JSON). On a shared app (`new ExpressAdapter({ app })`, NestJS) the app's own routes keep their parsers.

## 13d. `allowIps`: serve only some clients

`panel.http({ allowIps: ['10.0.0.0/8', '203.0.113.7', 'loopback'] })` (IPs, CIDRs, `loopback`/`linklocal`/`uniquelocal`; a bad entry throws at `http()`) answers every other client `403 ip_not_allowed` — routes, static files, the admin client, preflights, 404s. The client is resolved with `trustProxy`; `http()` throws on `allowIps` + `trustProxy: true` (any client could send `X-Forwarded-For`), so behind a proxy use `trustProxy: 1` or the proxies' CIDRs. A VPN or the proxy's allow-list is the stronger fence; this is a second line.

## 13e. A public site without the admin: `viewsOnly()`

`Panel.make('web').httpAdapter(...).viewsOnly()` serves views, app and plugin routes (and `/auth/*` when `auth()` is set) — no resource API, no `/meta`, no `/media/*` (so no private-media links), no admin SPA or catch-all, no bundled `/assets`. Check with `console.log(panel.printRoutes())` after `start()` (`GET / (app)`, one route per line, match order).

## 13f. Route paths: literal segments and `:name` only

`panel.route()` throws on `*`, `?`, `(…)`, `{…}`, `+` — adapters read them differently. For a catch-all (e.g. JSON 404s under `/v1`), use `panel.notFound((req, reply) => …)` and check `req.path`.

## 14. User primary keys can be UUIDs

`entityUsers({ entity })` loads the session's user by the entity's primary key (numbers, UUIDs, BINARY(16), ObjectIds) — no custom `findById`/`serializeUser` is needed. In your own code (plugins, routes) look rows up with `primaryKeyWhere(em, entity, id)`, never `{ id: Number(id) }`.

## 14b. `form()`, `table()` and `widgets()` run once per request

The panel builds each at most once per request (and only when the request needs it: a list builds no form) and reuses the build, with `configureUsing` applied, for validation, formatters and metadata. They may depend on the user and locale (nothing is kept across requests), but don't rely on side effects or call counts inside them. In controllers/plugins get them with `panel.resourceForm(registered)` / `panel.resourceTable(registered)` / `panel.buildResourceWidgets(registered)` instead of calling `Resource.form()` again.

## 15. `ERESOLVE` on a MikroORM driver when installing or upgrading

`npm install @maxal_studio/kratosjs@…` can stop with `ERESOLVE` naming `@mikro-orm/mariadb` (or another driver) and `@mikro-orm/core`: the core lists the drivers as optional peers, and the newest driver pins `@mikro-orm/core` exactly. Upgrade the app's MikroORM packages together to one version (`npm install @mikro-orm/core@latest @mikro-orm/mysql@latest @mikro-orm/migrations@latest`) rather than reaching for `--force`.

## 16. Views: status codes and error pages

`reply.view()` keeps the status set with `reply.status(code)` before it (`reply.status(404).view('errors/NotFound')`), on the HTML and the JSON (client router) answer; `{ status }` as its 3rd argument wins. The client router renders a page whatever its status, so don't rely on a non-2xx page triggering `useForm`'s `onError` — only a bare `{ errors }` 422 bag does (a `ValidationError` thrown on a client-router request).

A view route that throws answers a browser an HTML page (not the JSON error): `panel.notFound()` for a 404 `HttpError`, `panel.errorView(component | handler)` for the rest, else a plain built-in page — always with the error's status. API clients (no `text/html` in `Accept`) and `adminRoute` routes keep JSON. A test that fetches a view route with `Accept: text/html` and parses JSON must expect HTML now.

## 17. JSON columns in forms: use a Repeater; no dotted field names

There is no JSON field. For a list of objects use `Repeater.make('items').schema([...])` on a `{ type: 'json' }` column: the server keeps only each row's declared fields (nested repeaters too) and answers `400` to anything but a list of objects. A `Textarea` on a JSON column saves a JSON **string**; parse it in `beforeCreate`/`beforeUpdate` if you need an object. Dotted names (`TextInput.make('settings.theme')`) are not saved; use a separate column, or a hook that builds the object from plain fields.

## 18. MySQL migrations must be safe to run again

MySQL and MariaDB commit each `create`/`alter`/`drop` at once: a migration that fails half-way keeps its first changes, is not recorded, and its rerun fails with `Duplicate column name` / `Table already exists`. Write `create table if not exists` (indexes inside the statement on MySQL), and guard each `alter` with `sqlSchema(this)` from `@maxal_studio/kratosjs`: `if (!(await schema.hasColumn('log', 'ip'))) this.addSql(\`alter table ${schema.q('log')} add column ${schema.q('ip')} varchar(64) null;\`)`. One change per statement. Recovering a database a failed run left behind: rerun once the migration is guarded, or undo the kept change by hand and rerun.

## 19. (5.0) Core's auth tables: `kratos_*`

5.0 keeps sign-in state in the app's database: `kratos_sessions`, `kratos_access_tokens`, `kratos_identities`, `kratos_auth_codes`, `kratos_auth_counters`. With `panel.orm({ ... })` KratosJs adds their entities and runs their migration itself (needs `@mikro-orm/migrations`, else start asks for `updateSchema: true`). With `panel.orm(existingOrm)`, list `...authEntities('sql')` (or `'mongo'`) in that ORM's `entities`. An app that runs its own migrations (`{ migrate: false, updateSchema: false }`) adds `...authMigrations('postgresql')` (or `'mysql'`, `'mariadb'`, `'sqlite'`) to its list; start then only checks the tables exist and runs no DDL. Do not list `authEntities()` in a MikroORM CLI config that generates migrations by schema diff: a migration generated on an empty database would create the `kratos_*` tables a second time and fail at boot; keep `migrations: { dropTables: false }` there instead (the CLI template does), so a diff never drops them. MongoDB: the indexes are ensured at every start. On MySQL/MariaDB create them with the migration (it makes them `utf8mb4_bin`); tables made by `updateSchema` take the database's case- and accent-insensitive collation.

## 20. (5.0) `migration:create --initial` only on a database the app never booted

The first boot records KratosJs's auth migration (and plugin migrations) in `mikro_orm_migrations`; MikroORM then refuses `--initial` ("Initial migration cannot be created, as some migrations already exist"), and a plain `migration:create` finds nothing because `updateSchema` already made the tables. Run `npm run migration:create -- --initial` before the first `npm run dev`, or against an empty database (`DATABASE_NAME=scratch npm run migration:create -- --initial`; SQLite: a new file), add the class to `src/migrations/index.ts`, then boot on a fresh database (or drop the dev database first).

## 21. (5.0) Export and actions name what they run

`POST /:slug/export` without `action` answers 400 `export_action_required` when the table has an `exportsTo(format)` action (it would skip that action's conditions and `requireFreshAuth()`); name the action, as the admin does. `exportable(false)` is refused by core for every exporter (403 `export_disabled`). A row or bulk action posted without `recordIds` answers 400 `records_required`; only a header action runs without records. An official plugin's custom client calls must send these too.

## 22. (5.0) Page widgets follow their resource's access, not its scope

A widget block on a page is left out for a user who cannot read the resource that defines the widget, or whose `tableSchemaFilter` hides that widget (the permissions plugin's widget grants). A widget's render function runs its own query: `scope` hooks are **not** applied, on pages or on the resource's widgets endpoint. Filter per user or tenant inside the render function (`getRequestContext().auth`).

## 23. (5.0) OAuth: set `redirectUri` in production; only Google confirms

Without `redirectUri` the callback URL comes from the request's `Host` header; a production `start()` warns for each such method. For step-up (`requireFreshAuth()`), `oauth.google()` is a confirm method (a re-login with `prompt=login&max_age=0`, checked by the ID token's `auth_time`); `oauth.github()` is not, so a GitHub-only user without `emailCode()` gets `enrolment_required`. A custom `ConfirmMethod` whose `verify` throws counts as a failed attempt.

## Keys of rows (list API)

Use `row.__key ?? row.id` as the id to send back: `__key` is there when `id` has a formatter, or the primary key has another name or several properties (5.6+: one text such as `red~ann`; before, give such an entity an `id` of its own). Encode it in addresses. Rows go through the scope and filters, `dataFilter`, `onRead`, the actions' `visible`/`disabled`, masks, then formatters: a formatter never changes which actions a row offers.

## `configureUsing` is global for the process

`TableBuilder`, `FormBuilder`, `Column`, `Action` and `Field.configureUsing(cb)` run for every panel in the process, each time a table or form is built, after `table()`/`form()`: container first, then its parts. Register once at start. `Field` reaches the forms of actions and `FormBlock`s from 5.6.
