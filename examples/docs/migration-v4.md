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

## 2. Checklist

| You…                                                                        | Do this                                                                           |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| call the API from **another origin** (separate SPA, mobile web view)        | add `panel.http({ cors: { origin: [...], credentials: true } })`                  |
| accept JSON bodies **over 1mb** on your own routes                          | add `{ bodyLimit: '10mb' }` to those routes, or raise `panel.http({ bodyLimit })` |
| set `new FastifyAdapter({ bodyLimit })` / `new HapiAdapter({ bodyLimit })`  | move it to `panel.http({ bodyLimit })` (the adapter option is deprecated)         |
| call `POST …/media/delete` **yourself**                                     | send the `receipt` from the upload answer, or register a delete hook              |
| serve uploads and rely on HTML/SVG rendering inline                         | nothing to do for images; HTML/XML now download (by design)                       |
| depend on the raw message of unexpected 500 errors                          | read the server log; set `NODE_ENV=development` to see messages locally           |
| `throw new Error('… not found')` (or any message for users) in hooks/routes | throw `NotFoundError` / `ForbiddenError` / `ConflictError` / `BadRequestError`    |
| use `.numeric().min(n)` / `.integer().max(n)` on text inputs                | check `n`: it is now the number's bound, not a character count                    |
| wrote a custom `getUserById` only because of UUID user ids                  | remove it: the default handles any primary key type                               |
| read `body.data.data` from create/update answers (clients, tests)           | read `body.data`: `{ data: record, message, metadata }`                           |
| fill a **required** form field in `beforeCreate` / `beforeUpdate`           | move that hook to `beforeValidate` (validation now runs first)                    |
| stored money in minor units and formatted it yourself                       | use `.money('USD', 100)` (the divisor now works) and fraction-digit options       |
| copy `dist/admin` in a deploy script or Dockerfile                          | copy `dist/admin-client` (the admin bundle's new folder)                          |
| run behind a proxy or load balancer and read `req.ip`                       | set `panel.http({ trustProxy: 1 })` (or the proxies' addresses)                   |
| parse `X-Forwarded-For` or answer unknown paths with framework hooks        | use `req.ip` with `trustProxy`, and `panel.notFound(handler)`                     |
| use the official plugins                                                    | install their `4.x` (see [Official plugins](#_13-official-plugins))               |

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
  short-lived signed link. In v3 they landed in the public folder.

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

## 9. HTTP: proxies and unknown paths

- New `panel.http({ trustProxy })`: set it when the app runs behind a proxy, and remove code
  that parses `X-Forwarded-For` yourself — `req.ip` is now right on every adapter.
- New `panel.notFound(handler)` for a 404 page; replace framework-specific not-found hooks.
- Unknown paths answer a JSON 404 on every adapter (Express used to send an HTML page).

## 10. Views (React)

- Tests can import `@maxal_studio/kratosjs-react/views` and `/server` in Node: remove
  `vi.mock(...)` stand-ins that only existed because the package did not load.
- Hydration keeps the address bar as the visitor typed it (`#hash` included). Code that wrote
  the visitor's URL back into page props to stop the router from changing the address can go.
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

On PostgreSQL or SQLite, start plugins that own tables (permissions, 2fa, logging) with
`{ migrate: false, updateSchema: true }`: their migrations are written for MySQL and MariaDB.
See [Official Plugins](/plugins/official).
