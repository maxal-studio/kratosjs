# Changelog

## 4.0.0 — Hardening (unreleased)

A security and consistency release driven by running KratosJs in production. All
`@maxal_studio/kratosjs-*` packages move to `4.0.0`. Upgrade guide:
[Migrating to v4](https://docs.kratosjs.com/migration-v4).

### Action needed

- **Two-factor attempt counts live in the rate-limit store.** Wrong sign-in step answers (and
  plugin-2fa's turn-on/turn-off codes) were counted in each process's memory, so every
  instance behind a load balancer allowed the full limit, and two right answers sent to two
  instances at once both signed in. They are now counted in `panel.http({ rateLimitStore })`
  like password sign-ins; with several instances, give the panel a shared store (Redis). A
  token can be answered correctly only once, on any instance (its mark outlives it by a
  minute, for instances whose clocks differ). A refused answer stays counted (a fixed window
  keeps its end). `panel.getRateLimitStore()` now returns the panel's wrapper around the store
  you gave, not that object. If the shared store fails,
  the panel logs it and counts in this process until it answers (`withMemoryFallback()`),
  then adds what it counted meanwhile to the store's counts until that window ends,
  so a Redis outage neither fails every sign-in nor turns the limits off; route limits,
  which let requests through, now count in memory too. `ChallengeAttemptLimiter` now
  takes the store (`new ChallengeAttemptLimiter(limits, store, prefix)`); `reserve()` and
  `recordSuccess()` are async, `reserve()` answers `{ allowed, reason, retryAfterMs }`, and
  `blockedBy()`, `isBlocked()`, `userRetryAfterMs()` and `recordFailure()` are gone. Only
  code that made its own limiter changes.

- **Sign-in step answers say what to do next.** Too many wrong answers on one challenge token
  now answer `429 { code: 'challenge_locked' }` ("go back and sign in again"; was
  `too_many_attempts`); too many for the user stay `too_many_attempts`, with `Retry-After`
  and the wait in the message. An expired or unknown token answers
  `401 { code: 'challenge_expired' }` (was `unauthorized`, "Invalid challenge"). Clients that
  switch on these codes update.

- **Admin colours meet WCAG AA contrast.** In dark mode the text on primary and danger
  buttons is near-black (`--kratos-accent-fg`, new `--kratos-danger-fg`: white was 3.7:1);
  the focus ring is the full accent (`--kratos-ring`, was 35%) with an offset on buttons;
  input borders are darker (`--kratos-input-border`: `#8b8f97` light, `#6b6b73` dark) and a
  focused invalid field shows a red ring. An app that overrides these tokens checks its
  values: 4.5:1 for button text, 3:1 for the ring and borders against the surface. With a hex
  `accentColor`, the panel picks white or near-black text on it, whichever reads better.

- **`KratosRequest` has `id` and `log`; `KratosReply` has `statusCode` and `getHeader()`.**
  `buildKratosRequest()` and `createReply()` fill them, so adapters built on them need no
  change. Hand-made request or reply objects (test mocks, custom adapters) must add them.
- Every response of the panel and your routes carries `X-Request-Id`, and error bodies carry
  `requestId`. Tests that compare whole error bodies with `toEqual` should use `toMatchObject`.
- **One error shape: `{ message, code, details? }`.** Every framework error answer now has a
  `code` (`not_found`, `validation_failed`, `internal_error`, `payload_too_large`,
  `invalid_json`, …), on every adapter (Fastify and Hapi answered body errors in their own
  formats, and unknown paths without a code). Auth answers carried only `error`: they now
  carry `message` and `code`, with `error` kept as a copy until 5.0. Clients that read
  `error` from auth answers should read `message`.
- **Route paths are literal segments and `:name` parameters only.** `panel.route()` refuses
  `*`, `?`, `(…)`, `{…}` and `+` (they matched differently per adapter, and wildcard routes
  lost their body limits). Use `panel.notFound(handler)` for catch-all answers.
- **Custom HTTP adapters: apply the static caching rules (F4).** The HTTP contract suite now
  checks `Cache-Control` and precompressed `.br`/`.gz` serving of static mounts and the admin
  bundle. Use `resolveStaticFile()` (or `mountCacheControl()` / `adminFileCacheControl()`), and
  send the SPA shell with `Cache-Control: no-cache`; see "Writing an adapter".
- **List rows sign only the `thumbnail` media variant (F5).** In a list answer, a media value's
  other variants come as `{ key, bucket }` without `url`. A custom cell that shows another
  variant in a table should resolve it on the server (`panel.resolveMediaUrl(row.image.variants.medium)`
  in `formatStateUsing`), or open the record, whose answer has every variant's URL.
- **Table widgets have their own request (F1).** `POST /:resource/list` no longer computes or
  returns `widgets`; `POST /:resource/widgets` (same body) answers `{ widgets: { [name]: data } }`.
  The admin client asks for widgets only when the search, filters, query builders or tab change
  (or after a save, delete or action), so paging and sorting no longer rerun every widget. A
  custom client that read `widgets` from the list answer must call the new route.
- **The admin page's injected settings are `window.__KRATOS_*`.** The server sets
  `__KRATOS_API_BASE_PATH__`, `__KRATOS_PANEL_PATH__` and `__KRATOS_I18N__` (not `__VALAJS_*`).
  A custom client reading the old globals must read the new ones. The `<!-- VALAJS_* -->`
  placeholders in an app's `index.html` still work; rename them to `<!-- KRATOS_* -->`.
- **Admin bundle size.** The admin client no longer forces one `vendor` chunk: icons, the rich
  editor and charts load on demand (about 1.7k small icon chunks in the build output). Serve
  the whole `dist/admin-client` folder, as before.
- **Everyone signs in again once.** Tokens are signed with keys derived from the JWT secret
  (one per token type, HS256 only), so 3.x tokens are refused. In production the secret must be
  at least 32 characters and not an example placeholder, or `start()` fails.
- **Cookie writes from other sites are refused (CSRF).** A `POST`/`PUT`/`PATCH`/`DELETE` that
  authenticates with the auth cookie answers `403 cross_site_request` when `Sec-Fetch-Site` (or
  `Origin`) says another site sent it. List a separate front end in
  `panel.http({ cors: { origin: [...], credentials: true } })`; bearer tokens are not affected.
- **`X-Forwarded-Proto`/`X-Forwarded-Host` need `trustProxy`.** They were honoured from any
  client; set `panel.http({ trustProxy })` behind a proxy.
- **Security headers on every response** (nosniff, `X-Frame-Options: SAMEORIGIN`,
  `frame-ancestors 'self'`, `Referrer-Policy`, `Cross-Origin-Opener-Policy`, HSTS in
  production). Turn off or change with `panel.http({ securityHeaders })`.
- **Sign-in attempts are limited** (10 per email, 100 per IP in 15 minutes, `429` with
  `Retry-After`). `auth({ loginAttempts })` changes or turns it off.
- **OAuth `redirect_uri`** must be a same-site path or an origin in
  `auth({ oauthRedirectOrigins })`; the callback runs the sign-in hooks and challenges.
- **`GET /meta` before sign-in returns only the branding.** Navigation and badges need a user.
- **Token lifetimes** accept `w`/`y`/long units and fail at start on anything unknown.
- **A `disk()` naming no media adapter** fails `start()` and answers `400` on save.

- **Locked fields are not saved.** A `disabled()`, `readOnly()` or `hidden()` field (also
  inside a hidden section) is not saved from the form any more; add `.dehydrated()` to keep
  saving it, or set the value in a `before*` hook. Actions must be declared in `table()`,
  their `formData` holds only the action form's fields, and lists accept only declared
  filters and sortable columns (see the migration guide's checklist). `ctx.http` in hooks
  is replaced by `ctx.request`, `ctx.ip` and `ctx.em`.

- **The admin client builds into `dist/admin-client/` (KJS-05).** `kratosAdminVite()` used
  `dist/admin`, the folder `tsc` writes `src/admin/*.ts` to, and Vite empties its output
  folder, so server code in `src/admin/` vanished from production builds. The server serves
  `dist/admin-client/` and still falls back to `dist/admin/`. Update deploy scripts or
  Dockerfiles that copy `dist/admin` by name.

- **Create and update answer `{ data: record, message, metadata }` (KJS-11).** The record
  was nested as `data.data`; clients and tests that read `body.data.data` must read
  `body.data`. Field formatters and media URLs now apply to the record on create too
  (they ran on the wrapper before, so they did nothing).

- **Validation runs before `beforeCreate`/`beforeUpdate` (KJS-07).** The order is now
  `beforeValidate` → validate → `afterValidate` → `beforeCreate`/`beforeUpdate` → save →
  `after*`. `before*` hooks see validated data, and fields they add are saved even when
  they are not in the form. A `before*` hook that fills a **required** form field must move
  to `beforeValidate`; one that parsed or reshaped input for the rules no longer needs to.

- **`requireAuth(panel)` fails closed.** It is resolved per request and answers `401` when
  the panel has no `auth()`; in v3 it let every request through in that case.
- **Errors are mapped by type, not by message (KJS-10).** A plain `Error` whose message
  contains "not found" was a 404; it is now a 500 ("Internal server error"). Throw
  `NotFoundError`, `ForbiddenError`, `ConflictError`, `BadRequestError` (or `HttpError`)
  from hooks and routes for every error the user should see.
- **`.numeric()` / `.integer()` fields compare `min`/`max` by value (KJS-08).**
  `TextInput.make('age').numeric().min(18)` used to mean "at least 18 characters"; it now
  means "at least 18". Text fields without those rules still count characters.
- **Cross-origin clients:** CORS is now off by default. Add
  `panel.http({ cors: { origin: ['https://your.app'], credentials: true } })`.
- **Large JSON bodies on your own routes:** the default limit is now `1mb`. Add
  `{ bodyLimit: '10mb' }` to those routes (`panel.route(method, path, { bodyLimit }, handler)`)
  or raise `panel.http({ bodyLimit })`. Media uploads keep `50mb` (`uploadBodyLimit`).
- **Fastify/Hapi:** move `new FastifyAdapter({ bodyLimit })` / `new HapiAdapter({ bodyLimit })`
  to `panel.http({ bodyLimit })` (the adapter option is deprecated).
- **Custom media delete calls:** send the `receipt` from the upload answer, or register a
  delete access-check hook (it now decides alone and sees `ctx.receiptValid`).
- **Error messages:** unexpected errors answer a generic `500`; throw `HttpError` subclasses
  for messages the client should see.
- **File fields need the upload's receipt.** On create, update and relation create, a file
  field key the record does not already hold must come as `{ key, receipt }` from the same
  user's upload to the field's bucket (`400` otherwise); a bucket sent by the client is
  ignored. The admin client does this. Clients that post bare keys of fresh uploads must send
  the `receipt` from the upload answer; your own routes that call
  `req.transformMediaFieldsForStorage(data, form)` over stored values must pass them as the
  third argument. Server code calling `panel.transformMediaFieldsForStorage(data, form)` is
  unchanged.
- **`FileUpload.disk()` now works.** It was serialized but never used: every file went to the
  default adapter. Fields with `disk('name')` now upload to and store in that adapter, which
  must be registered. Remove `disk()` calls that named an adapter you don't register.
- **The `1mb` default applies to the panel's own routes too** (create, update, actions,
  relations): a form whose JSON exceeds it (for example rich text with pasted base64 images)
  answers `413`. Raise `panel.http({ bodyLimit })` if your forms are that large.
- **Errors from other libraries keep no status.** Only `HttpError`s (recognised by a brand,
  also across module copies) answer their status. An error that merely has a `status` and a
  `toJSON()` — an HTTP client's error for an upstream call — is now a `500`, not that status
  with its JSON (which included request headers).
- **Auth routes hide unexpected errors.** `/auth/*` answered the raw message of any error
  thrown by a provider or hook. Now only typed errors keep their message and status; others
  answer `Sign-in failed` / `Authentication failed`. Throw `ForbiddenError('Account
disabled')` (or another `HttpError`) from auth hooks for messages users should see.
- **Plugins that fail to register stop `start()`.** The error was only logged and the panel
  ran without the plugin (with the permissions plugin, without permission checks).
- **Local private files.** `FileUpload.visibility('private')` on a `LocalMediaAdapter` field is
  now honoured: new files go to the private folder (`~private/` keys) and their URLs are
  signed for an hour. Don't use private visibility for images embedded in rich text, whose
  saved HTML keeps the URL.
- **Express apps the panel creates** answer unmatched paths with the panel's 404 from
  `start()` on, so raw routes added to `adapter.getNative()` after `start()` are never
  reached: add them before `start()` (or use `panel.route()`).
- **Export actions.** `POST /:resource/export` accepts as `action` only a header or bulk action
  of the table that exports to the requested format (`exportsTo(format)`); other names answer
  `403`.
- **Official plugins:** upgrade every `@maxal_studio/kratosjs-plugin-*` to `4.x` with this
  release (the `3.x` plugins need KratosJs 3). The 4.0 plugins also close security gaps:
  permissions lets only super admins manage roles and set a user's `role`; profile answers
  only profile fields, needs the current password and accepts only the user's own avatar
  upload; 2fa refuses to replace an active secret; logging redacts passwords, hashes, secrets
  and tokens; csv-export neutralises spreadsheet formulas. See each plugin's CHANGELOG and
  [Official Plugins](https://docs.kratosjs.com/plugins/official).

- **Browsers get HTML error pages from `panel.route()` routes.** A request with `Accept:
text/html` (a browser navigation) to a route that throws gets an HTML page with the
  error's status instead of the JSON `{ message }`. Add `panel.errorView('errors/Error')`
  (and `panel.notFound(...)`) for your own pages. API clients, `adminRoute` routes and
  client-router validation errors keep JSON. Replace `reply.status(404).html(...)` in view
  routes with `throw new NotFoundError()`.

- **Views pages are `Cache-Control: private, no-cache`.** A CDN or proxy no longer keeps
  them (they embed the visitor's CSRF token and user). For a page with nothing personal, set
  `reply.header('Cache-Control', 'public, max-age=300')` before `reply.view()`.

- **View props resolve concurrently.** `panel.viewShare()` functions and the function props
  of `reply.view()` run at the same time. If one relied on another having run first (or two
  wrote through the same `EntityManager`), compute it inside one function.

- **Views entries should import `virtual:kratos-views`.** In `src/views/entry-client.tsx`
  and `entry-server.tsx`, replace `import { pluginClients } from 'virtual:kratos-client'`
  with `import { pluginViews } from 'virtual:kratos-views'` (and `plugins: pluginViews`), and
  declare the module in `src/vite-env.d.ts` (see the migration guide). Entries that keep
  `virtual:kratos-client` still work, with every plugin's admin code in the bundle.
  **Plugins with Views pages** must add `"views": "<package>/<entry>"` to their `kratosjs`
  package.json field (the CMS plugin: `"views": "@maxal_studio/kratosjs-plugin-cms/client"`),
  or their pages are missing from `virtual:kratos-views`.

### Security

- **Repeater rows keep only their declared fields.** A client could store any extra keys (or
  non-object rows) in a repeater's JSON column. Rows must be objects; undeclared keys are
  dropped, nested repeaters too, and row fields are type-checked like the form's own.
- **Stored XSS in the admin client.** Modal titles, global-search titles and select labels
  rendered record values as HTML; rich text, `renderHtml` text and `stripHtml(false)` columns
  rendered unsanitized HTML, and `stripHtml` parsed it in the live document (an
  `<img onerror>` ran). They render as text or through DOMPurify (`SafeHtml`,
  `sanitizeHtml`); image and media links open only http(s) URLs.
- **Login `?redirect=`** accepted other origins and `javascript:`; only same-site paths now,
  checked after normalisation (`/.//evil.example` collapses to `//evil.example`), in the
  admin client, `intendedPath()`/`reply.intended()` and `reply.back()`.
- **No sign-in attempt limit.** `/auth/login` answered every guess. Sign-ins are now counted
  per email and per IP (`429` past the limit) before the password is checked, so parallel
  requests get no more guesses than the limit; a success clears the email's count and takes
  back its IP's (`RateLimitStore.decrement`, optional). Counts live in a pluggable store.
- **Disabled users kept signing in, and sessions could not be ended.** `canSignIn` refuses a
  user at password and OAuth sign-in and, with `userEntity` (the default user lookup), on
  `/auth/refresh` and `/auth/me`, so a deactivated user's session ends with its access token; `userFields.sessionVersion` + `panel.revokeSessions()` (or
  logout with `{ everywhere: true }`) end every refresh token issued before. `/auth/me` answered
  with the token's user when the lookup returned `null`; it answers `401` now.
- **OAuth bypassed two-factor and the sign-in hooks, and redirected anywhere.** The callback
  issued a session directly; it now runs `beforeAuthenticate`, `canSignIn`, `afterAuthenticate`
  and challenges. `redirect_uri` is limited to this site and `oauthRedirectOrigins`. The GitHub
  provider used unverified emails.
- **One key for every token type**, any algorithm the library accepted: an access token was
  checked only by its `type` claim. Each type now has its own derived key, HS256 only; weak
  secrets are refused in production.
- **Cross-site writes with the auth cookie** (CSRF from a sibling subdomain or with
  `sameSite: 'none'`) are refused; refresh and logout too.
- **Forwarded headers from any client.** `X-Forwarded-Proto`/`Host` set `req.protocol` and
  `req.host` (links, redirects) without a trusted proxy.
- **No security headers** on the admin client, Views and API (clickjacking, MIME sniffing).
- **`reply.back()` followed any `Referer`** (open redirect). Only same-site Referers now.
- **Views CSRF tokens were unsigned**, so a cookie planted from a subdomain passed. They are
  signed now, and in production the cookie is `__Host-kratosjs_csrf` (`Secure`, host-only),
  which a sibling subdomain can't set at all — signing alone did not stop a subdomain from
  planting a real token it fetched from the site.
- **Prototype keys in JSON bodies.** `__proto__` / `constructor.prototype` keys are dropped (or
  refused) on every adapter before a handler sees the body.
- **`/meta` and `/meta/badges` before sign-in** listed every resource and page and computed
  every navigation badge (often record counts); badges ignored `canView`.
- **A `disk()` with no adapter** saved the client's raw file value unchecked.
- **Empty or malformed sign-in bodies** answered `500`; they answer `400`.

- **Fields the form locks could be written.** Create, update and relation create saved every
  field of the form, so a client could set `disabled()`, `readOnly()` and `hidden()` fields
  and fields a plugin hides or makes read-only (the permissions plugin's field permissions
  were display-only). They are now dropped on the server; text fields only accept strings
  (the type checks used old component names and never ran), hidden inputs only plain values
  (an object created a related row through the ORM), and fixed select/radio options only
  their values.
- **Update, delete and actions skipped row scoping.** Update checked the find hooks but not
  `dataFilter`; bulk delete removed (and deleted the files of) every id sent, even ones the
  user could not open; actions loaded records without the find hooks and ran any handler of
  `actions()`, with unchecked form data. All three now load each record through the find
  hooks and `dataFilter` (`'update'`/`'delete'`); actions must be declared in the table the
  user sees and their form data is validated. Create and update answers go through
  `dataFilter`, and fields a plugin hides are left out of the answer.
- **List queries could read any column.** Filters, query-builder rules and sort went to the
  ORM as sent: `{ password: { $like: '$2b$10$a%' } }` or `owner->apiSecret` revealed a value
  character by character through the row count. Lists now accept only the table's declared
  filters (plain values), its query-builder constraints and tabs, and sortable columns;
  `perPage` is capped at 100 (or the table's largest page size).
- **Populated relations were sent whole** (a populated user carried its password hash, also
  into CSV exports). `populate({ select })` is now honoured, and without it hidden, lazy and
  secret-looking fields are left out.
- **Global search skipped the resources' list hooks**, so a row an app scoped away in
  `beforeList` could be found. It now searches through each resource's list.
- **Login challenges have an attempt limit.** `POST /auth/challenge` answered every guess, so
  a stolen password plus a brute-forced 6-digit code could sign in. A challenge token is now
  refused after 5 wrong answers and a user after 10 in 15 minutes (`429`), configurable with
  `auth({ challengeAttempts })`.
- **Record file fields accepted any key.** Create and update stored whatever key (and bucket)
  the client sent, so a user who could edit a record could point it at another file (a
  private file, another user's upload), read it through the record's signed URL, and delete
  it by clearing the field. New keys now need the user's upload receipt for the field's
  bucket (`MediaFieldCheck`, `transformMediaFieldsForStorage(data, form, { user, existing })`).
- **S3 keys outside the adapter's folder.** The S3 adapter signed URLs for, and deleted, any
  key in the bucket; it now refuses keys outside its `uploadPath`. It also stored the client's
  `Content-Type`, so HTML could be stored under an image name: the type now follows the file
  extension and active types get `Content-Disposition: attachment`.
- **Upload destination.** On a resource's upload route the client chose the bucket, folder
  and visibility. The field's config (`disk()`, `directory()`, `visibility()`) now decides; the
  client's values count only on the global route and for custom fields.
- **Large bodies before auth.** The upload routes parsed up to `50mb` before checking the
  user. Routes that need a user and have a large `bodyLimit` (the upload routes,
  `panel.route(..., { bodyLimit, auth: 'required' })`) now answer `401` to requests without
  credentials before reading the body, on every adapter (`RouteDefinition.requiresCredentials`).
- **Relation routes and global search skipped authorization.** Relation listing and creation
  ignored resource capabilities and `dataFilter`, and global search searched every resource
  and answered whole rows (password hashes included). Both now check view (and create) access
  and `dataFilter`, and global search answers only table columns.
- **Export by ids and the export action.** Export took its permission check from an action
  name the client chose (`edit` would do), and "export selected" read rows without the
  resource's find hooks. The action must now be one of the table's export actions, and each
  id passes `findById` (hooks) before it is exported.
- **Challenge limit race and replay.** Parallel answers all passed the attempt check before
  any failure was recorded, and a correct answer's challenge token could be reused. Answers
  are now counted before they are checked (`ChallengeAttemptLimiter.reserve()`), a used token
  is refused, and every challenge token is unique (random `jti`).
- **`adminRoute(panel, { auth: 'required' })` failed open** without `panel.auth()`; asked for
  explicitly it now answers `401`, like `{ auth: 'required' }`.
- **Views router** sent the app's cookies and CSRF token when asked to visit another origin;
  GET visits there are now plain page loads and other methods are refused. A malformed
  `#hash` no longer throws.
- **Controller errors no longer leak.** List, export, action, search, page and relation
  endpoints answered `500` with the raw error message (and turned validation errors from
  hooks into `500`); they now use the shared error handler like create/update.

- **Local media path traversal (KJS-21).** `LocalMediaAdapter` refused nothing: a delete key
  or upload path with `..` could remove or write files anywhere the process could. Keys and
  paths are now confined to the adapter's root on upload, delete, URL and lookup (`400`
  otherwise); S3 deletes refuse the same keys.
- **Predictable file names (KJS-26).** Names used `Date.now()` and `Math.random()`. Every
  adapter now adds 128 crypto-random bits (`photo-<32 hex>.png`) and keeps only plain
  alphanumeric extensions.
- **Private local files (KJS-26).** `visibility: 'private'` was ignored by the local adapter.
  Private files now live in `privateUploadPath` (outside the public mount) and are served by
  `GET {basePath}/media/file/:bucket/:token` through short-lived signed URLs.
- **Arbitrary media deletion.** Any signed-in user could delete any key through
  `/media/delete`. Uploads now return a signed receipt (user + bucket + key, 24 h) that
  authorizes deleting that file; without one, deletes answer `403` unless the app's delete
  access-check hook allows them.
- **Stored XSS through uploads.** Upload folders are served as untrusted: `nosniff`, a sandbox
  CSP for SVG, and HTML/XML/JS as sandboxed downloads (`StaticMount.untrusted`,
  `panel.useStatic(path, dir, { untrusted: true })`).
- **CORS (KJS-01).** The default reflected every origin with credentials. The default is now
  `cors: false`; `origin: true` + `credentials` warns in production.
- **Body limit (KJS-22, KJS-14).** Every route accepted 50mb, and Fastify/Hapi ignored
  `panel.http({ bodyLimit })`. The default is now `1mb` (`413` JSON above it), the media upload
  routes use `uploadBodyLimit` (`50mb`), routes can set their own `bodyLimit`, and every
  adapter honours all three.
- **Dependencies (KJS-02).** `@fastify/static` 9 → 11 (path and directory-listing advisories),
  `fastify` ≥ 5.12.9, MikroORM ≥ 7.2.14, `vite` ≥ 7.3.8; `npm audit --omit=dev` is clean and
  now part of `precommit` and `release` (`npm run audit:prod`).
- **Error leaks.** Unexpected errors no longer return their raw message (paths, SQL) to the
  client; they are logged and answered with `Internal server error` (raw message only with
  `NODE_ENV=development`).

### License

- Every package is MIT (was ISC; the docs site already said MIT) and ships a `LICENSE` file.

### Added

- **`errorCode` on `AuthChallengeProps`**: a challenge component gets the failed answer's
  code, so it can show an expired or locked step (`challenge_expired`, `challenge_locked`)
  as a page error with "Back to sign in" instead of a wrong-answer error at the field.

- **`ttlSeconds` on auth challenges** (60 to 3600, default 300): a step that takes longer, such
  as setting up two-factor, gets more time before its token expires.

- **`panel.deriveKey(purpose)`**: a 32-byte key per purpose, derived from the JWT secret, for
  plugins that encrypt or sign their own data.

- **`sqlSchema(this)` and `sqlDialect(platform)` for migrations.** MySQL and MariaDB commit
  each schema change at once, so a migration that failed half-way kept its first changes and
  its rerun failed (`Duplicate column`). `sqlSchema(this)` in `up()`/`down()` gives
  `hasTable()`, `hasColumn()`, `q()` (quote a name) and `dialect`, so a migration checks
  before each change and can be run again. The official plugins' column migrations (2fa,
  logging) now do.
- **Official plugin migrations for every SQL dialect**: permissions, logging and 2fa ship
  migrations for MySQL/MariaDB, PostgreSQL and SQLite (tested on all three), so
  `{ migrate: true }` works everywhere. The plugin migration docs show how to branch on
  `this.driver.getPlatform()` in your own.

- **`<html lang>` per request in views** (KJS-30): a multilingual panel renders each page with
  the request locale's `lang` and `dir`, and the client router keeps them in step
  (`panel.views({ htmlLang })` to turn it off or choose the tag).

- **`mergeHooks(...sets)`** is exported: compose shared resource hooks (an audit trail) with a
  resource's own, every handler kept in order. It now takes any number of sets.
- Apps scaffolded with `kratosjs new` call `.health()` (`/healthz`, `/readyz`) and
  `panel.enableShutdownHooks()`. The database docs have a "Migrations for your app" section.
- **`createTestClient(panel)`** in `@maxal_studio/kratosjs/testing`: a cookie-jar HTTP client
  for integration tests (`login()`, `get/post/put/patch/delete`, same-origin `Origin` so
  cookie writes pass the cross-site check). New docs pages: Security (a production checklist)
  and Testing. The docs sidebar is one tree with collapsible groups and a Production group.
- Route schemas: `panel.route(method, path, { schema: { params, query, body, response } }, handler)`
  with any Standard Schema library (zod, valibot, arktype). Input is validated before the
  handler (400 `validation_failed` with the issues) and the handler's `req` is typed from it;
  2xx JSON answers are checked and only declared fields are sent.
- Route rate limits: `{ rateLimit: { limit, windowSeconds, by: 'ip' | 'user' | (req) => key } }`
  with `RateLimit-*` headers and 429 + `Retry-After`; `rateLimit()` middleware and
  `hitRateLimit()` for keys known in a handler.
- `panel.openapi({ info })` serves an OpenAPI 3.1 (or 3.0) document of your routes at
  `/openapi.json`; `panel.openApiDocument()` returns it. A new docs page, API Routes.
- Request ids: `req.id` (a UUID, or a trusted incoming `X-Request-Id`; `panel.http({
requestIdHeader })`), sent back as `X-Request-Id` and added to error bodies.
- A logger: `panel.logger(logger | false)`, `req.log` (with the request id),
  `panel.http({ accessLog: true })`. Core's own unexpected errors go to it.
- `panel.use(middleware, { scope: 'all' | 'panel' | 'routes' })` and
  `panel.onResponse((req, reply, { statusCode, durationMs, error }) => …)`.
- `panel.health({ checks })`: `/healthz` and `/readyz` (database checked automatically).
- Graceful `panel.stop({ timeoutMs, closeDatabase })` (503 to new requests, running ones
  finish) and `panel.enableShutdownHooks()` for `SIGTERM` / `SIGINT`.
- `panel.http({ host, requestTimeout, headersTimeout, keepAliveTimeout })`, applied by every
  adapter (Fastify always listened on `0.0.0.0`). A new docs page, Deployment, covers these.
- `panel.http({ formatError })` shapes every error answer; `panel.errorResponse(error, req)`
  and `sendError(reply, error)` answer errors in that shape from your own code. A new docs
  page, [Errors](/backend/errors), lists the codes.
- **`panel.useStatic(path, dir, { immutable: true })`** for folders of content-hashed files;
  `StaticMount.immutable`; static helpers for adapter authors (`resolveStaticFile`,
  `mountCacheControl`, `adminFileCacheControl`, `precompressedSibling`, `staticContentType`).
- **`S3MediaAdapter({ signedUrlCacheSize })`**: how many signed URLs to reuse (default 1000,
  `0` to sign every time). **`resolveFieldUrls(value, field, lookup, { variants })`** resolves
  only the named variants.
- **`Column.formatStatesUsing(rows => values)`** formats a column for the whole page in one
  call (F11): return an array in row order or a `Map` keyed by row `id`. A count of related
  records per row is now one grouped query per page instead of one query per row (a page of
  10 authors with a post count: 12 queries → 3). Columns format in order, each seeing the
  values of the columns before it.
- **`TableBuilder.simplePagination()`** pages without a count query (F9): the list reads one
  row more than the page for `hasNext`, answers `pagination.counted: false`, and the admin
  table shows previous/next instead of page numbers and a total. For large tables.
- **`navigationBadgeTtl`** on resources and pages keeps a navigation badge for that many seconds
  (per user and locale; a write to the resource through the panel drops it), and
  `panel.invalidateNavigationBadges(slug?)` drops cached badges after your own writes.
  `GET /meta/badges?resources=a,b&pages=c` answers only those badges.
- **`POST /:resource/widgets`** computes a table's widgets for a list query (see Action needed);
  `{ names: [...] }` narrows it to some widgets, and the React `TableApiClient.fetchWidgets()` calls it.
- **CLI scaffold for 4.0** (`npx @maxal_studio/kratosjs-cli new`): the panel in `src/panel.ts`
  (`createPanel()`), a generated `.env` with a random `JWT_SECRET` (no fallback secret),
  admin seeding from `ADMIN_SEED_EMAIL` / `ADMIN_SEED_PASSWORD` only (`new` writes
  `admin@example.com` and a random password to `.env` and prints it; there is no built-in
  `password` default, so a server started without `NODE_ENV=production` never gets a known
  login), MikroORM migrations shared with the MikroORM CLI, a Vitest API
  test, typescript-eslint, a two-stage `Dockerfile`, and the flags `--id uuid`,
  `--no-views` and `--no-install`. The scaffold mounts the admin at `.panelPath('/admin')`
  (the framework default stays `/`). `kratosjs make resource <Name>` writes an entity and a
  resource. `kratosjs plugin` scaffolds MIT plugins with a `LICENSE` file.
- `DataAdapter.getPrimaryKeyName()` (default `'id'`; the MikroORM adapter reads the entity's
  metadata): custom data adapters whose records use another key override it, so hooks,
  relations and media receipts find the record.
- `authManager.renewSession(reply, user)`: after `revokeSessions`, keep the current browser
  signed in. OAuth `redirect_uri` also accepts the server's own origin.
- Admin client: OAuth sign-ins that need two-factor continue on the login page
  (`#kratos_challenge=`), and keep `?redirect=`.
- `SafeHtml` and `sanitizeHtml` exports in `@maxal_studio/kratosjs-react`.
- `TooManyRequestsError` (429) and `ServiceUnavailableError` (503) with `retryAfter`, and
  `headers` on every `HttpError`.
- `panel.http({ securityHeaders, rateLimitStore })`, `MemoryRateLimitStore` and the
  `RateLimitStore` interface.
- `auth({ loginAttempts, canSignIn, oauthRedirectOrigins, userFields: { sessionVersion } })`,
  `panel.revokeSessions(userId)`, logout `{ everywhere: true }`.
- `reply.back(data, { fallback })`; `csrfProtection` accepts a `_csrf` JSON field.
- `parseDuration()` and `assertStrongSecret()` exports.
- `dehydrated(true | false)` on form fields; `ActionHandlerData` (`user`, `request`, `em` for
  action handlers); `ctx.request`, `ctx.ip`, `ctx.em` and `ctx.output.changes` in resource
  hooks (and `request`, `ip`, `em` on the request context); `Resource.create(data, { assign })`
  for server-set values; `QueryParams.searchFields` and `skipCount`.

- **`kratosjs new --merge` / `--force` and `new .` (KJS-15).** Scaffold into a non-empty
  folder, keeping (`--merge`) or overwriting (`--force`) the files already there; `.` uses the
  current folder. Without a flag the CLI explains both. Tests cover every `--http` adapter
  (KJS-06: `--http fastify` wires `FastifyAdapter` and depends on the Fastify package only).

- **`panel.http({ trustProxy })` (KJS-03).** `req.ip` is the client's address behind proxies
  on every adapter (hop count, `true`, addresses/CIDRs, `loopback`/`linklocal`/`uniquelocal`),
  reading `X-Forwarded-For` right to left. Exported helpers: `compileTrustProxy`,
  `resolveClientIp`.
- **`panel.errorView(component | handler)`.** The error page of view routes: a component
  gets `{ status, message, code? }`, a handler `(req, reply, { status, message, code, error })`.
  Types `ViewErrorInfo`, `ErrorViewHandler`; `describeViewError(error)` gives the status and
  the message a page may show.
- **`reply.intended(fallback)`, `intendedPath(req, fallback)`, `safeRedirectPath(value)`.**
  Send the user back to the page `viewAuth` sent to the login, same-site paths only.
- **`virtual:kratos-views`** (`pluginViews`) and the `kratosjs.views` package.json field for
  plugin Views pages; `kratosClientPlugin({ viewsEntries })`.
- **`panel.notFound(handler)` (KJS-20).** Answers every unmatched path (after routes, static
  files and the admin SPA) with your handler — e.g. a 404 view — with the status preset to 404. The API base path keeps the JSON 404. Adapter authors: see `ctx.notFound` and
  `remoteAddress` in "Writing an Adapter".
- **`panel.route()` auth option (KJS-13).** `panel.route(method, path, { auth: 'required' | 'optional' }, handler)`
  runs the panel's auth on a custom route without the base-path prefix. Custom routes stay
  public by default; the docs now say so in the route reference.
- **Start without an ORM (KJS-12).** A panel with no resources, plugin entities or
  `auth({ userEntity })` starts without `panel.orm()` (plugin `boot()` is skipped with a
  warning). Otherwise `start()` fails with an error listing what needs the database.
- **`panel.uploadMedia(file, options)` and `req.uploadMedia(file, options)` (KJS-25).** One
  programmatic upload API returning `{ key, url, bucket, receipt }`, running the same pipeline
  as the admin upload routes (lifecycle hooks, containment, random names). The admin upload
  routes now use it, so there is one code path. The upload access-check hook runs for
  `req.uploadMedia()` and the routes, and for `panel.uploadMedia()` only with
  `checkAccess: true`.
- `HttpError`, `BadRequestError`, `UnauthorizedError`, `ForbiddenError`, `NotFoundError`,
  `ConflictError`, `PayloadTooLargeError`, `isHttpError` — thrown from hooks or routes they
  answer their status and message.
- `panel.http({ uploadBodyLimit })` and route options `panel.route(method, path, { bodyLimit }, …)`;
  `RouteDefinition.bodyLimit` for adapters; `BodyLimitTable` and `compileRoutePath` helpers.
- `LocalMediaAdapter` options `defaultVisibility`, `privateUploadPath`, `signedUrlExpiration`,
  `signingSecret`; `MediaHookContext.receiptValid`; `isSafeMediaKey`, `normalizeMediaPath`,
  `MediaSigner`, `issueUploadReceipt`, `verifyUploadReceipt`, `untrustedFileHeaders`,
  `contentTypeFor` exports.
- Upload answers include `bucket` and `receipt`.
- `hasAuthCredentials(headers)`, `MISSING_CREDENTIALS`, `ACCESS_TOKEN_COOKIE` and
  `RouteDefinition.requiresCredentials` for adapter authors; `BodyLimitTable.match()`.
- `req.transformMediaFieldsForStorage(data, form, stored?)` keeps the keys of `stored`.
- `primaryKeyWhere(em, entity, id)`: a primary-key filter with the id converted to the key's
  type (numeric keys only; bigint, UUID and ObjectId keys stay strings), for plugins and apps
  that look rows up by `req.authUser.id` or a route param.

### Fixed

- **A plugin migration the app also listed ran twice** and failed (`table already exists`).
  Apps list plugin migrations for scripts that run without the panel; the panel now adds only
  the plugin migrations the app's `migrationsList` doesn't have.

- **`onError` hooks lost `ctx.em`** (KJS-29): the error context was a spread copy, which drops
  the getter. `onError` now gets the same entity manager as the other hooks.

- **Errors answered before a route ran had no request id** (KJS-28). Body too large, invalid
  JSON and missing credentials now carry `requestId` and `X-Request-Id` on every adapter, and
  `formatError` gets the request for them. Custom adapters: pass the request to
  `panel.errorResponse(error, req)`.

- **Number inputs refused numbers** (KJS-27). `TextInput.type('number')` / `.numeric()` accept a
  JSON number again (the admin client sends one); plain text inputs still refuse it.

- The panel's own API answered refusals (a missing record, a refused operation, relation,
  action, page or media request) as `{ message }` only: they now carry `code` and `requestId`
  and go through `formatError`, like every other error.
- A `formatError` that returned a body that cannot be serialised (the request or the error)
  left the request without an answer; the default body is sent instead.
- Core's own warnings and errors (plugin boot, hooks, media cleanup, ORM filters, OAuth) went
  to `console` directly; they now go to `panel.logger()`, so `logger(false)` silences them.
- `adminRoute(panel)` fails closed: without `panel.auth()` it answers `401`
  (`auth_not_configured`), like `requireAuth`. 3.x let the request through unless
  `{ auth: 'required' }` was passed. `{ auth: 'optional' }` keeps anonymous access.
- `viewAuth(panel)` now puts the signed-in user into the request context too
  (`getRequestContext().user`, hooks' `ctx.user`), like `{ auth }` and `requireAuth`. Its
  JSON 401 and `csrfProtection`'s 419 answer in the panel's error shape (`code:
'missing_credentials'` / `'csrf_mismatch'`).
- The body-limit table (Express, Koa) is indexed by method and no longer scanned for `GET`
  and `HEAD` requests.
- `panel.route(..., { auth })`, `requireAuth` and `optionalAuth` attached the user after the
  request context was built, so `getRequestContext().user` (forms, tables, hooks) was empty
  on those routes.
- `start()` warns in production when the panel has no `auth()` (its API is then open).
- **Static files had no caching and no precompressed variants (F4).** Every adapter (Express,
  Fastify, Hapi, Koa, in-memory) now sends the admin client's hashed assets and the views
  client's assets with `Cache-Control: public, max-age=31536000, immutable`, the SPA shell with
  `no-cache`, and uploads named by a media adapter as immutable. A `.br`/`.gz` sibling of a
  static file is served when the request accepts it (`Content-Encoding`, `Vary`), except from
  upload folders. Repeat admin loads no longer revalidate every script.
- **S3 signed a new URL for every media value of every answer (F5).** `S3MediaAdapter` reuses a
  signed URL for half of its lifetime (bounded by `signedUrlCacheSize`, default 1000; never
  longer than half the remaining life of temporary credentials), so refreshing a list keeps
  the same URLs and the browser caches the images. List rows sign only the original and its
  `thumbnail` variant (a row with three variants: 4 signatures → 2, then 0 while reused).
- **List queries loaded every column (F8).** A list, an export and a relation table now select
  only what the answer keeps: the columns, `extraFields`, the key and the populated relations
  (their key and `select` fields when `select` is given). A list of articles with a 50 kB
  `content` column the table does not show no longer reads it. A computed column
  (`persist: false`, formula, embeddable) still loads the whole row. Adapters receive the
  fields as `QueryParams.select` (custom adapters may ignore it).
- **Relation filters (`relation->field`) loaded every matching related id first (F10).** On
  SQL the condition is now part of the list query (a join; one-to-many and many-to-many
  relations are paged through a subquery and counted once per record): a filtered list is
  two queries (rows, count) instead of three, with no id list as long as the related table.
  Two filters on the same relation both apply (the second replaced the first). MongoDB keeps
  the id lookup. On SQL, `isNull` on a relation field also matches records with no related
  record.
- **Bulk delete, actions and "export selected" loaded records one at a time (F17).** Each
  selected id was a `findById` query, then all were loaded again (10 records: 11 queries).
  A resource without `beforeFindById`/`afterFindById` hooks now loads them in one query and
  reuses the rows; with find hooks each id still goes through them.
- **`/meta/badges` built every resource's form and table (F15).** It needed only the navigation;
  the `hasForm`/`hasTable`/`hasActions`/`hasRelations` flags are now computed when read, so
  badges build none (2 resources: 2 forms + 2 tables per badge refresh → 0). Resource and page
  badges run in parallel, and can be cached (`navigationBadgeTtl`, see Added).
- **A resource's `form()` and `table()` ran several times per request (F25).** Create, open
  and update built the form twice and the table once; a list built the table twice and the
  form once. Each is now built at most once per request and only when the request needs it
  (`panel.resourceForm(registered)` / `panel.resourceTable(registered)`), so the formatters
  also see the plugins' `configureUsing` changes. Nothing is kept across requests: a form may
  still depend on the user and the locale.
- **A dashboard page called every resource's `widgets()` once per widget block (F18).** Each
  resource's `widgets()` now runs at most once per request (four widget blocks: 4 calls → 1).
- **Each request forked the ORM's EntityManager up front (F22).** The fork is now made the
  first time a request uses the database (`ctx.em`, `panel.getEm()`, an adapter query), once
  per request; requests that answer without the database (`/meta`, refused or cached
  answers, most custom routes) fork nothing.
- Admin client performance: about 60% less JavaScript at start (lazy icons, rich editor and
  chart; no forced vendor chunk), table search debounced and earlier requests aborted, form
  fields re-render only when the values they depend on change, memoized table rows,
  thumbnails in image columns with lazy loading, cached table/form schemas, one request for a
  relationship select's selected records (and no re-fetch loop), navigation shown before
  badges load, and Views visits that abort the one they replace.
- **`kratosjs new` / `kratosjs plugin` wrote the wrong KratosJs version.** The CLI read the
  version of the project four folders above its own files, so a CLI installed as a dependency
  scaffolded `@maxal_studio/kratosjs@^<that project's version>` (e.g. `^1.0.0`), and otherwise
  the latest published version, whatever the templates matched. Apps and plugins now get
  `^<CLI version>` for every `@maxal_studio` package (`--local` keeps its `file:` links).
- **UUID user ids logged users out (KJS-04).** The default `getUserById` cast the token's id
  with `Number()`, so a UUID (or any non-numeric) primary key looked up `NaN` and `/me` and
  `/refresh` failed. It now queries the entity's primary key and converts only numeric keys.
- **`.regex()` lost flags (KJS-09).** `.regex()` accepts a `RegExp`; its `i`/`m`/`s`/`u` flags
  are kept (serialised as `regex:/source/flags`; `g`/`y` dropped). Strings are unchanged.
- **`money(currency, divideBy)` ignored `divideBy` (KJS-23).** The divisor is applied in table
  cells and the view modal, and a third argument sets fraction digits
  (`{ decimals, minimumFractionDigits, maximumFractionDigits }`), e.g.
  `.money('USD', 1_000_000, { maximumFractionDigits: 6 })`.
- **Relation create sent the URL's id as the foreign key** (a string), which numeric foreign
  keys refused with a `500`. It now uses the parent's `localKey` value.
- **Global search links** used `_id` only, so SQL results opened nothing; they fall back to `id`.
- **Rendered views containing `$&`, `` $` `` or `$'`** (user text) spliced parts of the HTML
  template into the page; the content is now inserted as is.
- **`money()` with impossible fraction digits** (minimum above maximum, more than 20) threw a
  `RangeError` while the table rendered; `money()` now throws a clear error when the column
  is defined.
- **Updating a record deleted its files before validation.** Files removed or replaced in an
  update form were deleted before the update ran, so a rejected update (validation error,
  hook) lost the record's current files. They are now deleted only after the update succeeds.
- **`kratosjs-react/views` and `/server` did not load in Node (KJS-17).** The build emitted
  extensionless relative imports (`'./hydrate'`), which only a bundler resolves. Every
  relative import in `dist` now names its file (`'./hydrate.js'`), and the build fails if
  `/views` or `/server` cannot be imported by plain Node. Tests can render view components
  without mocking the package.
- **The views router dropped `#hash` and rewrote the address (KJS-18).** Hydration no longer
  replaces the address with `page.url` (a deep link keeps `#pricing`; a page rendered for
  another path keeps the visitor's URL). Navigations keep the requested `#hash` and scroll to
  it, a hash-only history change no longer refetches the page, and `<Link>` leaves
  same-page anchors and other sites to the browser.
- **`<Head>` tags appeared twice after hydration (KJS-19).** Server-rendered meta/link/base
  tags carry `data-kratos-head`; the client adopts the tag with the same identity instead of
  adding a twin, and overrides (then restores) a default of the same identity from
  `views.html`.

- **`reply.view()` answered `200` after `reply.status(code)`.** A status set earlier by the
  handler or a route middleware (`reply.status(404)`, `reply.status(422)`) is now kept on the
  HTML and the JSON answer, `reply.status(404).view(...)` chains (it threw: `status()`
  returned the plain reply), and route middleware receive the view-capable reply their type
  promised. The client router renders a page answered with any status (a `422` or `409`
  _page_ was taken for an error bag or a hard-navigation signal).

- **Errors in view routes answered JSON to browsers.** An error thrown by a `panel.route()`
  handler or its middleware now answers a page when the request wants one (`Accept:
text/html`, or a client-router visit), with the error's status: a `404` renders
  `panel.notFound()`, other errors `panel.errorView()`, and without them a browser gets a
  plain HTML error page. Unexpected errors show `Internal server error` (the API's rule).

- **A missing views build surfaced only per request.** In production an app with the views
  source but no `dist/views` build started silently and every `reply.view()` failed with
  "Call panel.views()". `start()` now warns (and fails, as before, when `panel.views()` was
  called — now before the server is set up), and the per-request error says to run
  `build:views`.

- **`viewAuth`'s `?redirect=` led nowhere.** Nothing on the server read it, so a custom login
  view could not send the user back safely. `reply.intended(fallback)` and
  `intendedPath(req, fallback)` read it (query or posted field) and accept only paths on this
  site. `viewAuth` appends `&redirect=` when `loginPath` already has a query.

- **A cache could serve a view's JSON for its HTML (or the reverse).** Only the JSON answer
  had `Vary: X-Kratos-View`, and none had `Cache-Control`. Every views answer (HTML, JSON,
  `409`, the `422` error bag, `viewAuth`'s redirect) now varies on the view header (merged
  with the route's own `Vary`), the HTML is `private, no-cache` and the JSON `no-store`
  unless the route set `Cache-Control`.

- **Views performance.** Shared props (`panel.viewShare()`, public metadata) and the
  function props of `reply.view()` were resolved one after another; they now run
  concurrently. In production a page's HTML preloads its own chunks and CSS from the Vite
  manifest (`modulepreload`), so the page no longer waits for the entry script to discover
  them, and its CSS is in before the first paint.

- **Plugins' admin code was bundled into the public views.** The views entries imported
  `virtual:kratos-client`, i.e. every plugin's admin manifest (two-factor challenges,
  permissions and profile pages, fields, slots) only to read the `pages` of some. Views
  entries now import `virtual:kratos-views`, which bundles only the manifests plugins
  declare as `kratosjs.views` (scaffolds, the CLI template and the example app are updated).

### Documentation

- **The Redis rate-limit store example** (HTTP adapters, "Rate-limit store") ran `INCR` and
  `PEXPIRE` as two calls: a crash between them left a count with no expiry, which blocked
  that sign-in or IP for good, and its `decrement` could create such a key or go below 0. It
  now counts in one Lua script that also gives a count without expiry its window (so keys the
  old example left behind end on their next hit), decrements only above 0, and lets Redis
  errors throw instead of reading as a count of 0. Apps that copied it update their store.
- `docs/resources/hooks.md`: the `beforeDelete` examples read `ctx.input.data`, which delete
  hooks don't get; they now load the records from `ctx.input.ids`.

- **Official plugins catalogue (KJS-16):** `/plugins/official` lists the published plugins
  (permissions, two-factor, profile, logging, CSV export) with what each does, install,
  configuration and the KratosJs version it needs.

- `docs/media/overview.md` (KJS-24): the "Media Helpers" section described v1's removed
  `attachMediaHelpers()`; it now shows the request helpers on `panel.route()`, adds
  "Uploading from your own routes", the receipt rules, and fixes the `bucker` typo.

### Changed

- **Admin client accessibility.** A `loading` `Button` stays focusable (`aria-disabled`,
  `aria-busy`) and ignores clicks and form submits, so focus no longer drops to the page
  while a form is sent. Muted text (`--kratos-fg-muted`) meets WCAG AA contrast in both
  themes, and `ErrorAlert` text too. The toast live region is always in the page, so
  screen readers announce each toast. A `Label`'s required star is hidden from screen
  readers, `Input invalid` sets `aria-invalid`, and `ErrorAlert` takes an `id` for
  `aria-describedby`. The login page's challenge subtitle is translated
  (`core:auth.complete_step`).
- **Unmatched paths answer the same JSON 404 on every adapter**
  (`{ "message": "Cannot GET /x" }`); Express sent HTML, Koa plain text and Hapi a Boom
  object.
- The HTTP contract suite checks body limits (default and per route, JSON `413`), CORS off,
  and untrusted static headers on every adapter.

## 3.0.2

### Fixed

- **Development SSR failed** with `ERR_PACKAGE_PATH_NOT_EXPORTED` (`Package subpath
'./plugin' is not defined by "exports"`) as soon as a plugin shipping a client manifest
  was installed from the registry. 3.0.1 added `ssr.noExternal` to `kratosViewsVite()`,
  which fixed production — but in development a single Vite server created from the app's
  **admin** `vite.config` renders views via `ssrLoadModule`, so the rule was absent there
  and the plugin client was still externalized to Node. `kratosAdminVite()` now applies
  the same `ssr.noExternal`. Only reproducible with a registry-installed plugin: Vite does
  not externalize `file:`-linked packages, which is why the linked example apps passed.

## 3.0.1

### Fixed

- **Production SSR failed to boot** with `ERR_MODULE_NOT_FOUND`. Vite externalizes
  dependencies from SSR builds by default, leaving Node to import the view runtime and any
  plugin client manifests straight from `node_modules` at startup. Both are published as
  bundler-targeted ESM (extensionless relative imports), which Node's ESM resolver rejects,
  so `NODE_ENV=production` apps crashed on start once a view route was registered.
  `kratosViewsVite()` now marks `@maxal_studio/kratosjs-react` and every discovered plugin
  client package as `ssr.noExternal`, bundling them into `entry-server` instead. Override
  via `kratosViewsVite({ vite: { ssr: … } })`. Development was unaffected.

## 3.0.0 — SSR Views

Major release adding an **React-only SSR "Views" system** for building
public, SEO-ready pages (landing pages, marketing sites, plugin-driven front-ends) that
live outside the admin panel. All `@maxal_studio/kratosjs-*` packages move to `3.0.0` in
lockstep.

### Added

- **Views.** Server-side rendering is **enabled by default** — route handlers call
  `reply.view('component/Name', props)` to render a React page (the machinery activates
  automatically when the app has the views client present; `panel.views(config)` configures
  it, `panel.views(false)` disables it). First browser visit is SSR'd HTML (buffered
  `renderToString`); subsequent client-router navigations receive the page object as JSON
  with no full reload; partial reloads refetch named props only.
- **`panel.route(method, path, ...handlers)`** — one route primitive for public views,
  custom API, and admin routes. Bare and public by default (top-level path, no auth), with
  a view-capable reply. Opt into behavior with exported middleware: `adminRoute(panel)`
  (base-path prefix + auth), `requireAuth`/`optionalAuth`, `viewAuth(panel)` (HTML-aware
  login redirect), `csrfProtection(panel)`.
- **`panel.publicMetadata(data)`** — site-wide SEO metadata (typed `title`/`description`/
  `keywords`, `title` defaults to the panel title). Auto-populated on `req.publicMetadata`
  for every `panel.route()` handler, resolvable via `panel.resolvePublicMetadata(req)`, and
  a shared prop on every view page.
- **`@maxal_studio/kratosjs-react/views`** — client runtime: `hydrateViewsApp`, `router`,
  `<Link>`, `<Head>`, `usePage`/`useViewProps`, `useForm`.
- **`@maxal_studio/kratosjs-react/server`** — `createServerRenderer` (the only module that
  imports `react-dom/server`; runs inside the app's Vite-built SSR bundle).
- **`kratosViewsVite()`** — Vite config for the Views client + SSR builds.
- **`virtual:kratos-client`** — generated module that auto-imports every installed plugin's
  client manifest (via each dependency's `package.json` `kratosjs.client` field), so apps
  no longer hand-edit `main.tsx` to wire plugins. Included by `kratosAdminVite()` and
  `kratosViewsVite()`.
- **Plugin client manifests** gain `pages` (rendered as `pluginName::Key`).

### Breaking

- **`panel.registerRoute(...)` is deprecated.** It still works (equivalent to
  `panel.route(method, path, adminRoute(panel), ...handlers)` — base-path-prefixed,
  auth-required), but prefer `panel.route()` and the explicit middleware helpers.
- Scaffolded `src/admin/main.tsx` now imports `pluginClients` from `virtual:kratos-client`.
  Existing apps can keep passing an explicit `plugins: [...]` array.
- All package versions and inter-package ranges are now `^3.0.0`.
- Reserved: the `/views/assets` path (configurable via `views({ assetsBase })`), the
  `errors` view prop key, and the `kratosjs_csrf` / `kratosjs_view_flash` cookies.

### Migration

1. Bump `@maxal_studio/kratosjs*` dependencies to `^3.0.0`.
2. No code change required — `registerRoute` keeps working. To adopt the new API, replace
   `panel.registerRoute('post', '/x', handler)` with
   `panel.route('post', '/x', adminRoute(panel), handler)` (identical behavior), or drop
   `adminRoute` for a public, un-prefixed, unauthenticated route.
3. To add public SSR pages, call `panel.views()` and register `panel.route(...)` handlers
   that `reply.view(...)`.

## 2.0.0 (2026-07-10)

### Pluggable HTTP framework (breaking)

KratosJs core no longer depends on Express. The HTTP layer is a framework-neutral
contract (`KratosHttpAdapter`, `KratosRequest`, `KratosReply`, a declarative route table
with fully composed handlers), and framework adapters are separate packages. Third
parties can now ship Fastify/NestJS/etc. adapters — see the "Writing an Adapter" guide.

**Migration guide:** https://github.com/maxal-studio/kratosjs — `examples/docs/migration-v2.md`
(published on the docs site under _Migrating to v2_).

#### Added

- **`@maxal_studio/kratosjs-express`** — the Express adapter package, installed by default
  by `kratosjs new`. Exports `ExpressAdapter` (with `{ app }` option for mounting onto an
  existing Express app) and the typed `getExpressApp(panel)` escape hatch.
- **`@maxal_studio/kratosjs-fastify`** — the Fastify adapter package. Exports `FastifyAdapter`
  (with `{ app }` and `{ bodyLimit }` options) and `getFastifyApp(panel)`. Passes the same
  contract suite as the Express adapter.
- **`@maxal_studio/kratosjs-hapi`** — the Hapi adapter package. Exports `HapiAdapter`
  (with `{ app }` and `{ bodyLimit }` options) and `getHapiApp(panel)`. Passes the same
  contract suite as the other adapters.
- **`@maxal_studio/kratosjs-koa`** — the Koa adapter package. Exports `KoaAdapter`
  (with `{ app }` option) and `getKoaApp(panel)`. Passes the same contract suite; honors
  `panel.http({ bodyLimit })` normally.
- **`@maxal_studio/kratosjs-nestjs`** — mount a KratosJs panel onto an existing **NestJS**
  app. One package for both Nest platforms: `mountKratos(app, panel)` auto-detects Express
  vs Fastify (via `app.getHttpAdapter().getInstance()`), builds the matching adapter over the
  Nest instance, and runs the panel mount sequence — Nest keeps ownership of `listen()`. Also
  exports `NestAdapter`. See the "NestJS Integration" guide.
- **`kratosjs new --http express|fastify|hapi|koa`** — choose the HTTP framework when
  scaffolding (interactive prompt when omitted; Express is the default).
- **Configurable admin UI path** — `panel.panelPath('/admin')` serves the admin SPA (and
  its assets) under a sub-path, scoped so everything outside it 404s (freeing `/` for your
  own routes). Default `'/'` preserves the domain-root behavior. Independent of the API
  base path (`.path()`). **Backend-only** — no `vite.config` change: `kratosAdminVite()`
  now builds with a relative asset base (`'./'`) and the server drives the Vite base from
  `panelPath` (setting the dev-server base and rewriting the built `index.html`'s asset
  URLs). The React client auto-derives its router basename from an injected
  `window.__VALAJS_PANEL_PATH__`. Adapter contract note: `AdminSpaService.shouldFallback`
  now takes `(method, pathname)` and `AdapterInitContext` gains `panelPath` (relevant for
  third-party adapters).
- **Framework-neutral custom routes**: `panel.registerRoute()` handlers receive
  `KratosRequest` / `KratosReply` and run unchanged on any adapter. New in v2 they also get
  the request context — `getRequestContext()` and server-side `t()` work inside them.
- **`@maxal_studio/kratosjs/testing`** subpath: `InMemoryHttpAdapter` (bare node:http
  reference adapter) and `runHttpAdapterContractSuite` — the compliance test suite every
  adapter must pass.
- `panel.getServer<T>()` (typed native-app escape hatch), `panel.http({ bodyLimit, cors })`,
  `panel.adminClient(false)` (headless/API-only), `panel.stop()`.
- Cookie handling is core-owned: identical Set-Cookie serialization on every adapter
  (cookie-parser and the express `res.cookie` path are gone).
- `x-forwarded-proto` is honored for `req.protocol` on all adapters (v1's Express setup
  ignored it, producing `http://` OAuth redirects behind TLS proxies).

#### Changed (breaking)

- An HTTP adapter is **required**: `panel.httpAdapter(new ExpressAdapter())`. `start()`
  throws a descriptive error without one. `httpAdapter()` now takes an instance, not a class.
- `panel.middleware([...])` takes neutral `(req, reply, next)` middleware (`next()` returns
  a promise) instead of Express `RequestHandler`s.
- `KratosJsRequest` / `KratosJsResponse` / `KratosJsRequestHandler` are deprecated aliases of
  `KratosRequest` / `KratosReply` / `KratosHandler`; the `express-serve-static-core` module
  augmentation is removed.
- `AuthHookContext.req` is a `KratosRequest` (native request available at `req.raw`).
- `AuthManager.getRoutes(): Router` → `AuthManager.getRouteDefinitions()`.
- `panel.getApp()` is deprecated in favor of `getServer<T>()`; raw framework routes must be
  registered **before** `start()` (the admin SPA catch-all is mounted last).
- Removed: `panel.attachAuth()` semantics changed (deprecated alias of `getAuthMiddleware()`),
  `panel.attachMediaHelpers()` (media helpers are built into every request),
  `panel.ormContextMiddleware()` → `ormContextStep()`, the `HttpAdapter` base class
  (replaced by `KratosHttpAdapter`).

#### Removed

- `express`, `cors`, `cookie-parser`, and `vite-express` dependencies from core.
  Dev-mode admin serving now embeds Vite directly in middleware mode (same HMR behavior);
  production serving is unchanged.

#### Unchanged

- All HTTP endpoints, payload shapes, auth cookies, and injected client globals — the React
  admin client (`@maxal_studio/kratosjs-react`) works identically against v1 and v2 backends.
- Resources, forms, tables, hooks, actions, widgets, pages, media, i18n, and plugin APIs
  (except route-handler signatures, above).
