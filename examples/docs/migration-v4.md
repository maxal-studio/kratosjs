---
title: Migrating to v4
---

# Migrating from v3 to v4

v4 is a **hardening release**. It closes security gaps found while running KratosJs in
production (path traversal in local media, predictable file names, permissive CORS, a 50mb
body limit on every route) and makes the HTTP options behave the same on every adapter.
A few defaults change, so read the checklist below before you upgrade.

## 1. Bump the packages

Every `@maxal_studio/kratosjs*` package moves to `4.0.0` in lockstep (core, the HTTP
adapters, `-react`, the CLI, the skill). Official plugins move to `4.0.0` too.

```bash
npm install @maxal_studio/kratosjs@^4 @maxal_studio/kratosjs-express@^4 @maxal_studio/kratosjs-react@^4
```

If your assistant uses the KratosJS skill, re-install it so it describes 4.0 (an installed copy
does not update itself):

```bash
npx @maxal_studio/kratosjs-skill@latest --force
```

## 2. Checklist

| You…                                                                                   | Do this                                                                                                                                                             |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| call the API from **another origin** (separate SPA, mobile web view)                   | add `panel.http({ cors: { origin: [...], credentials: true } })`                                                                                                    |
| accept JSON bodies **over 1mb** on your own routes                                     | add `{ bodyLimit: '10mb' }` to those routes, or raise `panel.http({ bodyLimit })`                                                                                   |
| set `new FastifyAdapter({ bodyLimit })` / `new HapiAdapter({ bodyLimit })`             | move it to `panel.http({ bodyLimit })` (the adapter option is deprecated)                                                                                           |
| call `POST …/media/delete` **yourself**                                                | send the `receipt` from the upload answer, or register a delete hook                                                                                                |
| serve uploads and rely on HTML/SVG rendering inline                                    | nothing to do for images; HTML/XML now download (by design)                                                                                                         |
| depend on the raw message of unexpected 500 errors                                     | read the server log; set `NODE_ENV=development` to see messages locally                                                                                             |
| `throw new Error('… not found')` (or any message for users) in hooks/routes            | throw `NotFoundError` / `ForbiddenError` / `ConflictError` / `BadRequestError`                                                                                      |
| use `.numeric().min(n)` / `.integer().max(n)` on text inputs                           | check `n`: it is now the number's bound, not a character count                                                                                                      |
| wrote a custom `getUserById` only because of UUID user ids                             | remove it: the default handles any primary key type                                                                                                                 |
| read `body.data.data` from create/update answers (clients, tests)                      | read `body.data`: `{ data: record, message, metadata }`                                                                                                             |
| fill a **required** form field in `beforeCreate` / `beforeUpdate`                      | move that hook to `beforeValidate` (validation now runs first)                                                                                                      |
| stored money in minor units and formatted it yourself                                  | use `.money('USD', 100)` (the divisor now works) and fraction-digit options                                                                                         |
| copy `dist/admin` in a deploy script or Dockerfile                                     | copy `dist/admin-client` (the admin bundle's new folder)                                                                                                            |
| run behind a proxy or load balancer and read `req.ip`                                  | set `panel.http({ trustProxy: 1 })` (or the proxies' addresses)                                                                                                     |
| parse `X-Forwarded-For` or answer unknown paths with framework hooks                   | use `req.ip` with `trustProxy`, and `panel.notFound(handler)`                                                                                                       |
| use the official plugins                                                               | install their `4.x` (see [Official plugins](#_13-official-plugins))                                                                                                 |
| post **file field keys** from your own client (not the admin client)                   | send `{ key, receipt }` from the upload answer for new files                                                                                                        |
| call `req.transformMediaFieldsForStorage()` on a form that edits stored data           | pass the stored values as the third argument                                                                                                                        |
| use `FileUpload.disk('name')`                                                          | make sure `name` is a registered media adapter (it is now used)                                                                                                     |
| save forms whose JSON exceeds 1mb (pasted base64 images in rich text)                  | raise `panel.http({ bodyLimit })`                                                                                                                                   |
| show users messages from errors thrown in **auth hooks or providers**                  | throw `HttpError` subclasses (`ForbiddenError('Account disabled')`)                                                                                                 |
| add raw routes to the Express app **after** `panel.start()`                            | add them before `start()`, or use `panel.route()`                                                                                                                   |
| name a custom action in `POST /:resource/export`                                       | use a header/bulk action of the table with `exportsTo(format)`                                                                                                      |
| have a plugin whose `register()` may throw                                             | fix it: `start()` now fails instead of running without the plugin                                                                                                   |
| save a `disabled()`, `readOnly()` or `hidden()` field from the form                    | add `.dehydrated()` to it, or set the value in `beforeCreate`/`beforeUpdate`                                                                                        |
| run actions that no table action declares (a handler in `actions()` only)              | declare them in `table()` (for example as a header action)                                                                                                          |
| read unknown keys of an action's `formData` in a handler                               | add the fields to the action's form (only its fields are passed now)                                                                                                |
| filter or sort lists from your own client by columns the table does not declare        | declare the filter (`filters()`) or make the column `sortable()`                                                                                                    |
| show fields of a populated relation that look like secrets, or rely on every field     | list them with `populate([{ path, select: 'name email' }])`                                                                                                         |
| ask for more than 100 rows per list page                                               | offer the size in `recordsPerPageOptions([...])`                                                                                                                    |
| put the relation's foreign key in the related form only for relation create            | remove it: the server sets the foreign key itself                                                                                                                   |
| read `ctx.http` in hooks                                                               | read `ctx.request`, `ctx.ip` and `ctx.em`                                                                                                                           |
| use a JWT secret shorter than 32 characters (or an example placeholder)                | set a random one (`openssl rand -hex 32`): production refuses to start                                                                                              |
| expect users to stay signed in across the upgrade                                      | nothing to do: every user signs in once (tokens now use derived keys)                                                                                               |
| sign or verify KratosJS tokens yourself with `jsonwebtoken` and the secret             | use `panel.getAuthManager().generateTokens()` / `getCurrentUser()`                                                                                                  |
| write with the auth cookie from **another origin**                                     | list that origin in `panel.http({ cors: { origin: [...], credentials: true } })`                                                                                    |
| read `req.protocol` / `req.host` behind a proxy                                        | set `panel.http({ trustProxy })`: forwarded headers are ignored without it                                                                                          |
| set your own `X-Frame-Options` / CSP via a proxy or helmet                             | keep them, or `panel.http({ securityHeaders: false })` to avoid duplicates                                                                                          |
| frame the admin or Views pages from another site                                       | set `securityHeaders: { frameOptions: false, contentSecurityPolicy: ... }`                                                                                          |
| pass an OAuth `redirect_uri` to another origin                                         | list it in `auth({ oauthRedirectOrigins: [...] })`                                                                                                                  |
| read the navigation from `GET /meta` before sign-in                                    | read it after sign-in (anonymous `/meta` has the branding only)                                                                                                     |
| use a token lifetime other than `s`/`m`/`h`/`d` (or a typo)                            | check it: `'2w'`, `'1y'` and `'90 days'` work, unknown units fail at start                                                                                          |
| run several instances                                                                  | share sign-in, two-factor and route limit counts with `panel.http({ rateLimitStore })`                                                                              |
| make a `ChallengeAttemptLimiter` yourself                                              | pass it the store (`new ChallengeAttemptLimiter(limits, () => panel.getRateLimitStore(), 'prefix')`) and `await` its async `reserve()` / `recordSuccess()`          |
| throw from `panel.route()` routes that browsers visit (pages)                          | add `panel.errorView('errors/Error')`: browsers now get an HTML error page                                                                                          |
| cache views pages in a CDN or proxy                                                    | set `Cache-Control` in those routes: views pages default to `private, no-cache`                                                                                     |
| import `virtual:kratos-client` in `src/views/entry-*.tsx`                              | import `pluginViews` from `virtual:kratos-views` (keeps admin code out of the views bundle)                                                                         |
| publish a plugin with Views `pages`                                                    | add `"views": "<pkg>/<entry>"` to its `kratosjs` package.json field                                                                                                 |
| post view forms with your own `kratosjs_csrf` token, or read that cookie in production | use the token the server issues (it is signed now; in production the cookie is `__Host-kratosjs_csrf`, HTTPS only), as a header or `_csrf` (the page's `csrf` prop) |
| use `adminRoute(panel)` in a panel **without** `auth()` (anonymous admin endpoints)    | pass `adminRoute(panel, { auth: 'optional' })`: the bare form now answers `401`                                                                                     |
| register `panel.route()` paths with `*`, `?`, `(…)` or `{…}` (e.g. `/v1/*`)            | use `:name` segments, and `panel.notFound(handler)` for catch-all answers                                                                                           |
| read `error` from auth answers (`/auth/login`, 401s) in your own client                | read `message` (and `code`); `error` stays as a copy until 5.0                                                                                                      |
| match error answers by their exact body in tests or clients                            | expect a `code` in every error body; see [Errors](/backend/errors)                                                                                                  |
| build `KratosRequest` / `KratosReply` objects by hand (test mocks, a custom adapter)   | add `id` and `log` to requests, `statusCode` and `getHeader()` to replies; or build them with `buildKratosRequest()` / `createReply()`                              |
| parse `X-Request-Id`, time requests or log them in your own middleware                 | use `req.id`, `req.log`, `panel.onResponse()` and `panel.http({ accessLog: true })`; see [Deployment](/backend/deployment)                                          |
| stop the server with `adapter.close()` or `process.exit()` on `SIGTERM`                | `panel.enableShutdownHooks()` (or `await panel.stop({ closeDatabase: true })`): running requests finish first                                                       |
| validate bodies with your own wrapper (`defineRoute`, zod `safeParse` in each handler) | `panel.route(m, p, { schema: { params, query, body, response } }, handler)`; see [API Routes](/backend/api-routes)                                                  |
| count requests per IP or user in your own middleware or a framework plugin             | the route option `rateLimit: { limit, windowSeconds, by }`, or `rateLimit()` / `hitRateLimit()`                                                                     |
| generate OpenAPI from your own route list                                              | `panel.openapi({ info })` and route `openapi: { operationId, tags }`                                                                                                |

5.0 changes the security header and views caching defaults described here: see [Migrating to v5](/migration-v5).

## 3. CORS is off by default

v3 reflected **any** origin with credentials (`{ origin: true, credentials: true }`), so any
website could make authenticated requests with your users' cookies. v4 sends **no CORS
headers** unless you configure them. The admin client, Views pages and the Vite dev server are
same-origin, so most apps need nothing.

```typescript
// A client on another origin
panel.http({ cors: { origin: ['https://app.example.com'], credentials: true } });
```

`origin: true` still works; with `credentials: true` the panel warns in production.

## 4. Body limits: 1mb by default, per route when needed

v3 accepted 50mb JSON bodies on **every** route (on Fastify and Hapi the panel option was
ignored altogether). v4:

- `panel.http({ bodyLimit })` — default `'1mb'`, honoured by every adapter;
- `panel.http({ uploadBodyLimit })` — default `'50mb'`, the panel's media upload routes;
- `panel.route(method, path, { bodyLimit: '10mb' }, handler)` — one route;
- a bigger body answers a JSON `413` (`{ "message": "Payload too large" }`).

`new FastifyAdapter({ bodyLimit })` and `new HapiAdapter({ bodyLimit })` still work (they
replace the panel default) but log a deprecation warning.

## 5. Media: contained paths, random names, receipts, private files

- **Path containment.** Local media refuses keys and upload paths outside `uploadPath`
  (`..`, absolute paths, backslashes) with a `400`. S3 deletes refuse the same keys.
- **Random names.** Stored names are `<clean-base>-<32 hex>.<ext>` (128 random bits) on every
  adapter, instead of a timestamp and 8 random characters. Existing files keep their keys.
- **Upload receipts.** Upload answers now carry `bucket` and a signed `receipt`. Deleting
  through `POST …/media/delete` needs that receipt (sent by the admin client automatically)
  unless you registered `registerMediaDeleteAccessCheckHook`, which now **decides alone** and
  sees `ctx.receiptValid`. In v3 any signed-in user could delete any key.
- **Untrusted uploads.** Upload folders are served with `nosniff`; SVGs get a sandbox CSP;
  HTML, XML, JavaScript and other active types download instead of rendering.
- **Private local files.** `visibility: 'private'` is now honoured by `LocalMediaAdapter`:
  files go to `privateUploadPath` (default `<uploadPath>-private`) and are served through a
  short-lived signed link. In v3 they landed in the public folder. Fields that set
  `.visibility('private')` now store new files privately, and their URLs expire after an hour:
  don't use private files for images embedded in rich text (the saved HTML keeps the URL).
- **File fields need receipts.** When a record is saved, a file key it doesn't already hold
  must arrive as `{ key, receipt }` from the same user's upload to the field's bucket, or the
  save answers `400`. The admin client does this; check your own clients. A bucket in the
  request is ignored: the field's `disk()` decides (and `disk()` is now honoured — it was
  ignored in v3). See [Saving files on records](/media/overview#saving-files-on-records).
- **The upload route chooses the destination.** On a resource's upload route the form field
  decides the bucket, folder and visibility; the client's values count only on the global
  route and for custom fields.
- **S3.** Keys outside the adapter's `uploadPath` are refused (signed URLs and deletes), and
  the stored `Content-Type` follows the file extension.
- **Anonymous uploads** get `401` before the body is read (no cookie or `Authorization`
  header); requests with credentials behave as before.

### Uploading from your own code

If you copied `MediaController` or called `adapter.upload()` yourself, switch to
`req.uploadMedia(file, options)` (for the signed-in user) or `panel.uploadMedia(file, options)`
(jobs, seeders). They return `{ key, url, bucket, receipt }` and run your media hooks. See
[Uploading from your own routes](/media/overview#uploading-from-your-own-routes).

## 6. Errors

- Unexpected errors answer `500 { "message": "Internal server error" }`; the error is logged.
  With `NODE_ENV=development` the original message is returned, as before.
- New typed errors: `HttpError`, `BadRequestError`, `UnauthorizedError`, `ForbiddenError`,
  `NotFoundError`, `ConflictError`, `PayloadTooLargeError`. Throw them from hooks and routes
  to answer that status with your message.
- **The status is no longer guessed from the message.** v3 answered `404` for any error whose
  message contained "not found"; v4 answers `500` for every error that is not an `HttpError`
  or a `ValidationError`. Replace `throw new Error('Order not found')` with
  `throw new NotFoundError('Order not found')`, and a plain `Error` meant for the user (for
  example "Cannot delete locked record") with the matching typed error, or the user sees
  "Internal server error".

### Auth and access

- **Auth routes** answer generic messages (`Sign-in failed`, `Authentication failed`) for
  errors that are not `HttpError`s; typed errors keep their message and status.
- **Challenges** count an answer before checking it, and a correctly answered challenge
  token can't be reused.
- **Relation routes and global search** check view/create access and `dataFilter` like the
  resource routes; global search answers only table columns.
- **Export** runs as one of the table's export actions (`403` for other action names), and
  "export selected" exports only records the user may open.
- **Errors from other libraries** (an error object with a `status` that is not an
  `HttpError`) answer `500`.
- **Plugins** whose `register()` throws stop `panel.start()`.
- **`adminRoute(panel)`** answers `401` (`auth_not_configured`) when the panel has no `auth()`,
  with or without `{ auth: 'required' }` (3.x let the request through). Use
  `adminRoute(panel, { auth: 'optional' })` for a route anonymous users may call.

## 7. Resource hooks: validation comes first

| v3                                                                    | v4                                                                    |
| --------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `beforeCreate` → `beforeValidate` → validate → `afterValidate` → save | `beforeValidate` → validate → `afterValidate` → `beforeCreate` → save |

- A `beforeCreate`/`beforeUpdate` hook that **fills a required form field** (a slug, a
  default) must move to `beforeValidate`, or validation rejects the empty field.
- `beforeCreate`/`beforeUpdate` now see validated values (correct types, form fields
  only) and can add server-side fields (`createdBy`, `tenantId`): they are saved instead of
  being dropped by the form filter.
- Workarounds that moved transforms to `afterValidate` keep working.

See [Lifecycle Order](/resources/hooks#lifecycle-order).

## 8. Forms and tables

- `.numeric()`/`.integer()` + `.min()`/`.max()` compare the **value** (Laravel's rule). Text
  fields without them still count characters: `.password().min(12)` is 12 characters.
- `.regex()` accepts a `RegExp` and keeps its `i`/`m`/`s`/`u` flags.
- `TextColumn.money(currency, divideBy, { decimals, minimumFractionDigits, maximumFractionDigits })`:
  `divideBy` now divides (it was ignored).

### What the server accepts from forms, actions and lists

- **Fields the user cannot edit are not saved.** `disabled()`, `readOnly()` and `hidden()`
  fields (conditions evaluated on the server, per operation), fields inside a hidden or
  disabled section, group or tab, and fields a plugin hides or makes read-only for the
  user. `.dehydrated()` saves a locked field anyway; `.dehydrated(false)` never saves one.
  Text fields must be strings, hidden inputs plain values, and select/radio values one of
  their fixed options. A `Repeater` value must be a list of objects; each row keeps only the
  fields its schema declares (nested repeaters too), so extra keys a client sends no longer
  reach the JSON column. See [Forms](/forms/overview#what-the-server-saves).
- **Update, delete and actions follow your row scoping.** The record must be one the user
  can open (your find hooks) and that your `dataFilter` hook keeps for `'update'` or
  `'delete'` (`403` otherwise; an id the user cannot open is skipped). Media files of
  deleted records are removed after the records.
- **Actions** must be declared in the table the user sees; their form data is validated
  against the action's form, and handlers also get `user`, `request` and `em`.
- **Lists** accept only declared filters (plain values), sortable columns, the table's own
  tabs and query-builder constraints, `perPage` up to 100 (or the table's largest page
  size). See [Filters](/tables/filters#what-a-client-may-send).
- **Populated relations** send the fields in `select`, else every field except hidden, lazy
  and secret-looking ones.
- **Global search** goes through each resource's list (its hooks run) and needs 2 characters.
- **Hooks** get `ctx.request`, `ctx.ip`, `ctx.em` and, on update, `ctx.output.changes`.
  `ctx.http` (never set) is gone.

## 9. HTTP: proxies and unknown paths

- New `panel.http({ trustProxy })`: set it when the app runs behind a proxy, and remove code
  that parses `X-Forwarded-For` yourself — `req.ip` is now right on every adapter.
- New `panel.notFound(handler)` for a 404 page; replace framework-specific not-found hooks.
- Unknown paths answer a JSON 404 on every adapter (Express used to send an HTML page).
- An Express app the panel creates installs that 404 when it starts, so raw routes added to
  `adapter.getNative()` after `panel.start()` are never reached. Add them before `start()`, or
  use `panel.route()`.
- The `1mb` default also applies to the panel's own create, update and action routes: raise
  `panel.http({ bodyLimit })` if your forms post more.

### Sign-in, sessions and other sites

- **Secrets and tokens.** `auth({ jwt: { secret } })` must be at least 32 characters in
  production. Tokens are signed with keys derived from the secret (HS256 only), so tokens issued
  by 3.x stop working: every user signs in once after the upgrade.
- **Sign-in limits.** 10 failed sign-ins per email and 100 per IP in 15 minutes answer `429`.
  Change them with `auth({ loginAttempts })`; see
  [Authentication](/authentication/overview#sign-in-attempt-limits).
- **`canSignIn`, `revokeSessions`.** Refuse disabled accounts at sign-in (and, with
  `userEntity`, on refresh and `/auth/me`), and end every session
  of a user with a session-version column (`userFields: { sessionVersion: 'tokenVersion' }`).
- **OAuth.** `redirect_uri` must be a path on this site or an origin in `oauthRedirectOrigins`;
  the callback runs the sign-in hooks and two-factor; GitHub uses a verified email only.
- **Writes from other sites** with the auth cookie answer `403 cross_site_request`. A separate
  front end that uses the cookie must be in the CORS allow-list with `credentials: true`.
- **Security headers** are sent on every response; see
  [Security headers](/backend/http-adapters#security-headers).
- **Forwarded headers.** `X-Forwarded-Proto` and `X-Forwarded-Host` count only from a trusted
  proxy (`trustProxy`).
- **`GET /meta` before sign-in** returns the branding only; badges are computed only for
  resources the user may view.

## 10. Views (React)

- Tests can import `@maxal_studio/kratosjs-react/views` and `/server` in Node: remove
  `vi.mock(...)` stand-ins that only existed because the package did not load.
- Hydration keeps the address bar as the visitor typed it (`#hash` included). Code that wrote
  the visitor's URL back into page props to stop the router from changing the address can go.
- Errors thrown by view routes (handler or middleware) answer a **page** to a browser or a
  client-router visit, with the error's status: a `404` renders `panel.notFound()`, other
  errors `panel.errorView(component | handler)` (new), and without either a plain HTML page.
  They answered the JSON `{ message }`. Add an error view, and throw `NotFoundError` instead
  of `reply.status(404).html(...)`:

    ```typescript
    panel.notFound((req, reply) => reply.view('errors/NotFound', { path: req.path }));
    panel.errorView('errors/Error'); // props: { status, message, code? }
    ```

    API clients (no `text/html` in `Accept`) and `adminRoute` routes keep JSON.

- In production, `start()` warns when the app has the views source (`views.html`,
  `src/views/entry-server.tsx`) but no `dist/views` build. Build the views in your deploy
  step, or call `panel.views(false)` in an app that renders none.
- A custom login view can send the user back to the page `viewAuth` protected: finish the
  login route with `reply.intended('/account')` (or redirect to `intendedPath(req, fallback)`).
  Replace hand-written reads of `req.query.redirect`: they accepted any URL.
- Views answers carry `Vary: X-Kratos-View` and `Cache-Control` (`private, no-cache` for
  HTML, `no-store` for the router's JSON). If a CDN cached your public pages, set
  `Cache-Control` in those routes before `reply.view()` (it wins over the default).
  In 5.0, pages carrying the user or a CSRF token are `no-store`: see [Migrating to v5](/migration-v5#_4-caching-json-is-no-store).
- `panel.viewShare()` functions and the function props of `reply.view()` resolve
  concurrently. Merge props that must run in order into one function.
- **Plugin pages come from `virtual:kratos-views`.** The views entries bundled every
  plugin's admin manifest through `virtual:kratos-client`. Switch both entries and declare the
  module:

    ```tsx
    // src/views/entry-client.tsx (and entry-server.tsx the same way)
    import { pluginViews } from 'virtual:kratos-views';
    hydrateViewsApp({ pages, plugins: pluginViews, layout: Layout });
    ```

    ```typescript
    // src/vite-env.d.ts
    declare module 'virtual:kratos-views' {
    	import type { KratosPluginClient } from '@maxal_studio/kratosjs-react/plugin';
    	export const pluginViews: Array<Pick<KratosPluginClient, 'name' | 'pages'>>;
    }
    ```

    It holds the manifests plugins declare as `"kratosjs": { "views": "…" }`. A plugin that
    ships pages but has no `views` field yet: keep `virtual:kratos-client` until it does, or
    list it as `client: { viewsEntries: ['<pkg>/client'] }` in both `kratosViewsVite()` and
    `kratosAdminVite()` (development renders views through the admin config).

- `reply.view()` keeps the status set with `reply.status(code)` before it (it answered `200`).
  If a route set an error status and still wanted `200` for the page, drop the
  `reply.status()` call. The client router now renders a page answered with `4xx`/`5xx`.
- `<Head>` no longer duplicates server-rendered tags. If you removed tags from `views.html` to
  avoid duplicates, you can put site-wide defaults back: a page's tag overrides them.

## 11. Admin client build folder

`vite build` now writes the admin bundle to `dist/admin-client/` (it used `dist/admin/`).
Nothing to change in the app; update deploy scripts or Dockerfiles that copy `dist/admin`.
If you set `kratosAdminVite({ outDir })` yourself, keep it out of folders `tsc` writes to.

## 12. Dependencies

- `@maxal_studio/kratosjs-fastify` uses `@fastify/static` 11 and `fastify` ≥ 5.12.9.
- The framework's release checks run `npm audit --omit=dev`. Run it in your app after
  upgrading too.
- If `npm install` stops with `ERESOLVE` on `@mikro-orm/mariadb` (or another MikroORM
  driver) and `@mikro-orm/core`, your MikroORM packages are older than the newest driver,
  which pins `@mikro-orm/core` exactly. Upgrade them together to one version, for example
  `npm install @mikro-orm/core@latest @mikro-orm/mysql@latest @mikro-orm/migrations@latest`.

## 13. Official plugins

Upgrade every `@maxal_studio/kratosjs-plugin-*` to `4.x` with the framework; the `3.x`
plugins need KratosJs 3. The 4.0 plugins also close security gaps, and some change behaviour:

| Plugin        | What changes for you                                                                                                                                                                            |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `permissions` | Only super admins open the Permissions page, manage roles and set a user's `role`. Give the staff who manage roles a super-admin role.                                                          |
| `profile`     | Changing the password needs the current one. Avatars upload to `POST /profile/avatar`: if you restrict uploads, allow `resourceSlug: 'profile'`. The page no longer receives the password hash. |
| `2fa`         | `POST /auth/2fa/setup` answers `409` while 2FA is on: turn it off (with a code) before setting it up again.                                                                                     |
| `logging`     | Passwords, hashes, secrets and tokens are stored as `[redacted]`. Older rows may still hold them.                                                                                               |
| `csv-export`  | Text starting with `=`, `+`, `-` or `@` is written with a leading `'`.                                                                                                                          |

The plugins that own tables (permissions, 2fa, logging) ship migrations for MySQL/MariaDB,
PostgreSQL and SQLite, so `{ migrate: true }` works on all three, and their migrations can
run again after a run that failed half-way on MySQL. Write your own the same way with
`sqlSchema(this)` ([Migrations that can run again](/plugins/migrations#migrations-that-can-run-again)).
See [Official Plugins](/plugins/official).
