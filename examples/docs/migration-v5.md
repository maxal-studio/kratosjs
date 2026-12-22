---
title: Migrating to v5
---

# Migrating from v4 to v5

::: warning Not published yet
5.0.0 is built but not yet on npm. This guide describes the release as it will be published; the
[CHANGELOG](https://github.com/maxal-studio/kratosjs/blob/main/CHANGELOG.md) lists every change.
:::

v5 makes KratosJs **fail closed**. Row scoping gets one channel that every read honours,
filters that cannot be applied refuse instead of matching every row, hooks see the rows as
stored, the admin shell and views get a real Content-Security-Policy, and the panel API takes
JSON only. Sign-in moves from JWT to database-backed sessions and tokens (guards). Many apps
need a few small changes; read the checklist first.

## 1. Bump the packages

Every `@maxal_studio/kratosjs*` package moves to `5.0.0` in lockstep (core, the HTTP adapters,
`-react`, the CLI, the skill). Update `@maxal_studio/kratosjs-react` **together** with the
server: the 5.0 server and client read the admin settings differently (see
[section 6](#_6-the-admin-shell-carries-its-settings-as-json)).

```bash
npm install @maxal_studio/kratosjs@^5 @maxal_studio/kratosjs-express@^5 @maxal_studio/kratosjs-react@^5
```

Every package declares `"engines": { "node": ">=22.17.0" }` (MikroORM 7's own floor).

The official plugins (`-permissions`, `-2fa`, `-logging`, `-profile`, `-csv-export`) move to `5.0.0` with
KratosJs; the `4.x` plugins peer-depend on KratosJs 4 and npm refuses them next to 5.0. Upgrade them in the same step
and read the "Action needed" of each plugin's CHANGELOG. The ones most apps meet:

- **2fa**: set `encryptionKey` in production (start fails without it); setting up, turning off and replacing
  recovery codes need fresh auth; wrong codes spend core's `totp` budget.
- **permissions**: exports need the resource's `export: true` grant; row and bulk actions need `read` and the action
  (not `update`, unless the action is `.writes()`); widgets answer `403 widget_denied`; role slugs never change and a
  role in use cannot be deleted; saving permissions and giving a user a role need fresh auth; saved page block keys
  changed (save the page's permissions again).
- **logging**: run its new migration (an index on `log.timestamp`); auth events are logged by default; error rows use
  the operation `error`; list search and filter values are stored redacted; set `retentionDays`.
- **profile**: a password change ends the user's other sessions and revokes their tokens; the current password counts
  on core's `password` budget.
- **csv-export**: `exportable(false)` tables cannot be exported at all; with the permissions plugin, roles export with
  `export: true`.

If your assistant uses the KratosJS skill, re-install it so it describes 5.0:

```bash
npx @maxal_studio/kratosjs-skill@latest --force
```

## 2. Checklist

| You…                                                                                                  | Do this                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| sign users in (every app with `auth()`)                                                               | see [Authentication](#authentication-guards-replace-jwt)                                                                                                                                                                                   |
| use the official plugins                                                                              | upgrade them to `5.0.0` together with core; see [Bump the packages](#_1-bump-the-packages)                                                                                                                                                 |
| call the panel API or `panel.route()` writes with cookies from your own client or tests               | send `X-Kratos-CSRF` (from `/auth/login`, `/auth/me` or `GET /auth/csrf`) and a same-site `Origin`: without them `403 cross_site_request`, a wrong token `419`                                                                             |
| use the `csrf` prop in views                                                                          | read `csrfToken` instead                                                                                                                                                                                                                   |
| run a production panel without `auth()`, on `MemoryAuthStore`, or with a short secret                 | call `panel.auth(false)` for an open panel; use the database store; a secret of 32+ characters                                                                                                                                             |
| use `table().exportable(false)` to hide a table's export                                              | nothing: core now refuses its export for every exporter (`403 export_disabled`), not only the CSV plugin                                                                                                                                   |
| frame the admin or views pages from your own site                                                     | `panel.http({ securityHeaders: { frameOptions: 'SAMEORIGIN' } })`: the default is now `DENY`                                                                                                                                               |
| load scripts, fonts, styles or images on views pages from another origin (CDN, analytics)             | extend the document policy with `securityHeaders: { adminCsp: base => … }` or a route's `securityHeaders`                                                                                                                                  |
| set `securityHeaders: { contentSecurityPolicy }` in 4.x                                               | it now applies to JSON, files and errors only; HTML documents take `adminCsp`                                                                                                                                                              |
| cache JSON answers in a CDN or the browser                                                            | set `Cache-Control` in those handlers: JSON answers default to `no-store`                                                                                                                                                                  |
| post HTML forms (urlencoded or multipart) to `panel.route()` routes                                   | add `{ body: 'form' }` to those routes (urlencoded only); other non-JSON bodies answer `415`                                                                                                                                               |
| post forms to the panel API on Koa or Hapi                                                            | send JSON: those adapters no longer parse forms there                                                                                                                                                                                      |
| wrote a custom admin client or shell that reads or sets `window.__KRATOS_*__`                         | read or write `<script type="application/json" id="kratos-settings">`                                                                                                                                                                      |
| have hooks, `dataFilter` or `onRead` code that stores or sends whole records                          | mark every secret column `hidden: true`: hooks now see every stored column                                                                                                                                                                 |
| call `Resource.create/update/findById/list` yourself and send the result                              | cut it with `resource.formFields(record)` / `resource.tableColumns(rows)`                                                                                                                                                                  |
| use `visible(fn)` or `enabled(fn)` on form fields or table columns                                    | check each one: it now runs; add `.dehydrated()` to fields that must be saved while hidden or disabled                                                                                                                                     |
| update records with a partial payload that sends `''` for a required field                            | send the value, or leave the field out: `required` now applies on update to fields present                                                                                                                                                 |
| scope rows with `beforeList` filters (tenants, owners)                                                | move the scoping to the new [`scope` hook](#_9-list-filters-fail-closed-and-scope-has-its-own-hook)                                                                                                                                        |
| set a hook filter to `[]`, `null` or `''` expecting it to be ignored                                  | delete the key instead: those values now filter (`[]` matches nothing)                                                                                                                                                                     |
| read `pagination.total` after a `dataFilter` that removes rows                                        | it is the stored count now; check `totalIsApproximate`, or scope with `ctx.scope` / the `scope` hook                                                                                                                                       |
| scope a resource that is also listed as another resource's relation                                   | nothing: relation lists now run `beforeList` / `afterList` too (check those hooks expect it)                                                                                                                                               |
| switch on `DataOperation` in `dataFilter`                                                             | handle `'action'` and `'export'`                                                                                                                                                                                                           |
| throw `HttpError`s (429, 403) from find hooks or `onRead`                                             | nothing: bulk actions, global search and exports now answer that status instead of skipping the record                                                                                                                                     |
| post to `/:slug/export` or `/:slug/actions` from your own client (the admin client already does this) | for `POST /:slug/export`, send `{ action: '<name>' }` in the body when the table has an `exportsTo()` action for that format (else `400 export_action_required`); for row and bulk actions, send `recordIds` (else `400 records_required`) |
| show page widget blocks to users who can't read the widget's resource                                 | nothing: those blocks are left out now; widget render functions are not scoped, filter per user there                                                                                                                                      |
| wrote a `ConfirmMethod` whose `verify` throws on a wrong answer                                       | nothing: a throw counts as a failed attempt; return `false` for a plain wrong answer                                                                                                                                                       |
| gave actions an inline handler with `Action.make(…).action(fn)`                                       | check each one: it now runs (it answered `404` before) with `{ records, formData, user, request, em }`; a `static actions()` handler of the same name wins                                                                                 |
| wrote an `AuthChallengeProvider` whose `verify` returns an object                                     | return `true`/`false` or `{ passed, confirms? }`: an object now passes only with `passed: true`                                                                                                                                            |
| check a factor yourself with `panel.auth().factors.blocked()` then `failed()` (a plugin)              | call `factors.reserve()` before the check and `succeeded()` after a right answer: `blocked` + `failed` let parallel guesses through                                                                                                        |
| reach an `InMemoryHttpAdapter` test server from another host or container                             | `panel.http({ host: '0.0.0.0' })`: it listens on `127.0.0.1` now                                                                                                                                                                           |
| use `S3MediaAdapter`                                                                                  | `npm install @aws-sdk/client-s3 @aws-sdk/s3-request-presigner`; `await adapter.getClient()`                                                                                                                                                |
| wrote a custom `DataAdapter`                                                                          | AND `scope` into every read and count; let `findById` throw on database errors                                                                                                                                                             |
| call `panel.stop()` on a NestJS app or a shared Fastify/Hapi instance                                 | close the framework's server yourself (`app.close()`): the panel no longer closes a server it did not start                                                                                                                                |
| relied on default resource labels from the slug                                                       | check them: `getLabel()` now drops only an English plural ending (`staff` → `Staff`, was `Staf`; `categories` → `Category`)                                                                                                                |
| build the admin client with `vite build`                                                              | nothing; or switch to `kratosjs-build-admin` and drop `vite` from your dependencies ([section 15](#_15-new-in-5-0-no-action-needed))                                                                                                       |

## Authentication (guards replace JWT)

Sign-in moves from JWT access and refresh tokens to **guards**: an opaque, database-backed
session in an HttpOnly cookie (`sessionGuard`, the admin panel's own guard by default) and
personal access tokens for API clients (`tokenGuard`, `kjs_…` bearer tokens). Sessions and
tokens can be revoked at once; refresh tokens and `/auth/refresh` are gone. See
[Authentication](/authentication/overview).

What apps do:

- **Create the auth tables** (below): run KratosJs's auth migration, or start with `updateSchema`.
- **Expect one sign-in**: every user signs in once after the upgrade (old JWT cookies are
  ignored and cleared).
- **Keep `auth({ jwt, userEntity, … })` for now, or move to the new shape**: a compatibility
  shim maps a 4.x config onto `auth({ secret, users, guards, methods })`. `jwt.secret` becomes
  `secret` (with a warning; keep the same value so derived keys stay the same); token expiries
  are ignored (with a warning); `userEntity`, `userFields`, `canSignIn`, `serializeUser`,
  `extendUser`, `getUserById` (→ `findById`) and `verifyPassword` become the default user
  source; `EmailAuthProvider` becomes `password()`; `loginAttempts`, `challengeAttempts` and
  `oauthRedirectOrigins` keep their names.
- **Remove `userFields.sessionVersion`**: it throws (revoking deletes sessions instead); drop
  the column when ready.
- **CSRF is bound to the session**: every cookie write (the panel API included) sends the `X-Kratos-CSRF` header
  (or `_csrf` on a `{ body: 'form' }` route) and comes with an `Origin` or `Sec-Fetch-Site` of this site; without
  them it is `403 cross_site_request`, with a wrong token `419 csrf_mismatch`. Sign-in itself takes the pre-session
  token of `GET /auth/csrf`. There is no readable CSRF cookie; views get the prop `csrfToken` (4.x: `csrf`).
  Bearer requests need no token.
- **A `Bearer` header means token guards only**: a bad or unaccepted bearer is a `401` even when a valid session
  cookie is present. Other schemes (`Basic` from a password-protected proxy) are ignored.
- **Auth hooks and answers change shape**: `afterIssueTokens(user, session, ctx)` gets
  `{ guard, userSource, expiresAt, absoluteExpiresAt }` instead of the 4.x tokens; a sign-in answers
  `{ status: 'authenticated', user, csrfToken }` or `{ status: 'challenge', challenge: { type, data }, csrfToken }`
  (no `tokens`, no `challengeToken`: the pending sign-in is an HttpOnly cookie). Two session guards may not share a
  cookie name.
- **Passwords**: `hashPassword` uses bcrypt cost 12 and throws over 72 bytes; `password()` refuses passwords over 72
  bytes and rehashes lower-cost hashes on sign-in; emails match case-insensitively.
- **Login and challenge limits live in the auth store** (`kratos_auth_counters`), shared by every instance. A plugin's
  own `ChallengeAttemptLimiter` takes `() => panel.auth().getStore().counters`.
- **Move GitHub sign-in to `oauth.github()`**: `new GitHubAuthProvider()` throws, because sign-in
  now finds users by the provider's account id, never by email. The OAuth start is
  `POST /auth/oauth/<name>/start` (the 4.x `GET /auth/oauth/<name>?redirect_uri=` is gone). Copy the GitHub ids your users
  table keeps into `kratos_identities` once
  ([the SQL](/authentication/oauth#moving-from-4-x-githubauthprovider)), and pass `onNewIdentity`
  if new GitHub accounts may sign up. Google is new: `oauth.google({ link: 'verifiedEmail' })`.
- **Set the 2FA plugin's `encryptionKey`** in production (the key derived from the 4.x secret
  keeps decrypting as a previous key; `reencryptAll()` re-wraps the secrets).
- **Custom clients** drop refresh handling, send the `X-Kratos-CSRF` header (sign-in and
  `/auth/me` answer a `csrfToken`), read sign-in answers without `tokens`, and handle
  `403 fresh_auth_required` (confirm at `POST /auth/confirm`, then retry). The admin client does
  all of it.
- **API and mobile clients** that sent the access JWT as a bearer switch to personal access
  tokens. The panel API accepts only the admin session.
- **Minting tokens from a request needs a recent confirmation**: `tokens.create({ req })` answers
  `403 fresh_auth_required` unless the session signed in or confirmed in the last 5 minutes, and
  always for a request authenticated by a token. A script that signs in and mints a token at once
  still works (the sign-in is fresh); to let a token mint tokens, set
  `auth({ freshAuth: { require: { 'tokens.create': false } } })`. See [Step-up](/authentication/step-up).
- **A custom `AuthStore`** implements `deleteUser(userSource, userId)` (sessions, tokens and
  identities of a deleted user, in one transaction where it can). `MikroOrmAuthStore` and
  `MemoryAuthStore` have it.
- **Tests of fresh-auth routes** sign in with `client.login()`: an `actingAs()` session is
  never fresh.
- **Code that used JWT helpers** rewrites against the `panel.auth()` API: `AuthManager`,
  `panel.getAuthManager()`, `authMiddleware` / `optionalAuthMiddleware` (→ `requireAuth` /
  `optionalAuth` with a guard), `generateAccessToken`, `verifyAccessToken`, the refresh and
  challenge token helpers, `renewSession` (→ `rotateSession`), `ACCESS_TOKEN_COOKIE`, and the
  views CSRF helpers (`mintCsrfToken`, `verifyCsrfToken`, `csrfCookieName`, `getCsrfSecret`) are
  removed or changed.
- **Production refusals**: `start()` refuses a panel without `auth()` unless you call `panel.auth(false)` (views-only
  panels excepted), refuses `MemoryAuthStore` unless `NODE_ENV` is `development` or `test`, and a secret shorter than
  32 characters throws.
- **Custom HTTP adapters** rerun the contract suite (it has an auth section, step-up and OAuth
  included).
- **Tests**: the test client's `login()` returns the session; `actingAs(user)` and
  `withToken(token)` are new.

New, no action needed: [email codes](/authentication/email-codes) (`emailCode()`), password reset
and email change (`passwordReset()`), [step-up](/authentication/step-up) (`requireFreshAuth`,
`Action.requireFreshAuth()`, `panel.route(…, { freshAuth })`, `registerConfirmMethod`), and auth
events for each (`identity_linked`, `fresh_auth_failed`, `password_reset_completed`, …). Wrong
answers now count per user and per factor across password sign-in, confirmations and 2FA
challenges (10 in 15 minutes; `auth({ factorAttempts })`).

**The auth tables.** KratosJs keeps five tables in your database: `kratos_sessions` (sessions,
pending sign-ins and 10-minute OAuth flows), `kratos_access_tokens`, `kratos_identities`
(linked OAuth accounts), `kratos_auth_codes` (email codes, reset tokens) and
`kratos_auth_counters` (attempt limits); on MongoDB, collections of those names with unique and
TTL indexes:

- With `panel.orm({ … })`, KratosJs adds the entities and runs its migration
  (`Migration20261221000000KratosAuthStore`, before plugin migrations). That needs
  `@mikro-orm/migrations`; without it start fails and asks for `{ updateSchema: true }`.
- With `panel.orm(existingOrm)`, add the entities to your ORM config (start fails with this
  hint otherwise):

    ```typescript
    import { authEntities } from '@maxal_studio/kratosjs';

    const orm = await MikroORM.init({ entities: [...myEntities, ...authEntities('sql')] }); // or 'mongo'
    ```

- If you run your own migrations (`{ migrate: false, updateSchema: false }`), add
  `...authMigrations('postgresql')` (or `'mysql'`, `'mariadb'`, `'sqlite'`) to your migrations
  list. Start then checks the tables and columns exist and runs no DDL.
- If the MikroORM CLI generates your migrations by schema diff, do **not** list `authEntities()` in
  its config (a migration generated on an empty database would create the `kratos_*` tables a second time and fail
  at boot); keep `migrations: { dropTables: false }` there instead, so a diff never drops them (the CLI template
  does).
- On MySQL/MariaDB let the migration create the tables: it makes them `utf8mb4_bin` (exact
  comparisons); tables made by `updateSchema` take the database's case-insensitive collation.

## 3. Stricter security headers

Every response the panel's server answers (API, admin shell, views, static files, errors,
404s, on every adapter) now carries:

| Header                    | 4.x                               | 5.0                                                               |
| ------------------------- | --------------------------------- | ----------------------------------------------------------------- |
| `X-Frame-Options`         | `SAMEORIGIN`                      | `DENY`                                                            |
| `Referrer-Policy`         | `strict-origin-when-cross-origin` | `same-origin`                                                     |
| `Content-Security-Policy` | `frame-ancestors 'self'`          | JSON, files, errors: `default-src 'none'; frame-ancestors 'none'` |
|                           |                                   | HTML documents (admin shell, views, `reply.html()`): see below    |

The document policy is:

```
default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
img-src 'self' data: blob: <media origins>; media-src 'self' data: blob: <media origins>;
connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'
```

`<media origins>` are your media adapters' origins (S3's bucket, endpoint and `publicUrl`, a
local adapter's absolute `publicUrl`). The admin shell's `script-src` also has `'unsafe-eval'`,
which the admin client needs for serialized resource functions. With `NODE_ENV=development`
the policy lets Vite's inline scripts and HMR websocket through.

A views page that loads from another origin, or that your own site frames, changes the policy:

```typescript
// v4: scripts from anywhere, framing by this site
panel.http({ securityHeaders: { contentSecurityPolicy: "frame-ancestors 'self'" } });

// v5: extend the document policy, allow framing by this site
panel.http({
	securityHeaders: {
		frameOptions: 'SAMEORIGIN', // also sets frame-ancestors 'self'
		adminCsp: base => base.replace("script-src 'self'", "script-src 'self' https://cdn.example.com"),
	},
});

// or one route only
panel.route('get', '/embed', { securityHeaders: { frameOptions: 'SAMEORIGIN' } }, (req, reply) => reply.view('Embed'));
```

- `contentSecurityPolicy` now sets the policy of JSON, files and errors only; HTML documents
  get theirs from `adminCsp(base)` (return `false` to send none).
- A route's `securityHeaders` takes `contentSecurityPolicy` (a string, or a function of the
  policy the answer would have), `frameOptions`, `referrerPolicy` and `extra`.
- `securityHeaders: false` still turns them all off (a proxy or helmet sets them).

See [Security headers](/backend/http-adapters#security-headers).

## 4. Caching: JSON is `no-store`

- JSON answers (API, errors, `reply.json()`) are `Cache-Control: no-store` unless the handler
  set a `Cache-Control`.
- Views pages that carry `auth.user` or a CSRF token are `no-store` with `Vary: Cookie` (they
  were `private, no-cache`). With `views({ csrf })` on (the default) that is every views page;
  other HTML stays `private, no-cache`. Public pages you want cached set `Cache-Control` in the
  route before `reply.view()`.

## 5. Request bodies: JSON only, forms on opt-in routes

The panel API, `/auth/*` and every `panel.route()` route answer `415 unsupported_media_type`
(before the body is read) to a body that is not `application/json`: urlencoded and multipart
forms, `text/plain`, `application/*+json`, or a body without a `Content-Type`. A declared body
over the route's limit answers `413` before it is sent. Requests without a body (GET, an empty
POST) are unaffected. Koa and Hapi used to parse urlencoded forms on the panel's routes.

A route that takes a plain HTML form opts in:

```typescript
panel.route('post', '/contact', { body: 'form' }, async (req, reply) => {
	// req.body: { name: '…', message: '…' } (flat string values)
	return reply.redirect('/thanks');
});
```

Form bodies are parsed flat (`a[b]=1` is the key `'a[b]'`, a repeated key keeps its first
value, `__proto__`, `constructor` and `prototype` are dropped), within the route's
`bodyLimit`. On a shared app (Express/Fastify `{ app }`, NestJS) your own framework routes keep
their parsers. Media uploads are unaffected (the admin client sends them as JSON).

## 6. The admin shell carries its settings as JSON

The shell no longer runs an inline script that sets `window.__KRATOS_API_BASE_PATH__`,
`window.__KRATOS_PANEL_PATH__` and `window.__KRATOS_I18N__`. The settings are in an element:

```html
<script type="application/json" id="kratos-settings">
	{ "apiBasePath": "/api", "panelPath": "/", "i18n": { … } }
</script>
```

The 5.0 React client reads only this element, so update `@maxal_studio/kratosjs-react` with the
server. A custom client that read the globals, or a custom shell that set them, uses the element
instead.

## 7. Hooks and `dataFilter` see stored rows

`afterCreate`, `afterUpdate`, `afterFindById`, `afterList`, `dataFilter` (and the new `onRead`)
get the record **as stored**, with every column, not the copy cut down to the form's fields or
the table's columns. The controllers cut the answer afterwards.

- **Mark every secret column `hidden: true`** in the entity (API keys, 2FA secrets, tokens; the
  scaffolded `User` already hides `password`). Rows are serialized like MikroORM's
  `toObject()`: `hidden: true` properties are never in them and `lazy: true` ones are not
  loaded. Any other column now reaches your hooks, and a logging or audit hook that stores
  `output.records` stores it.
- Code that calls `Resource.create/update/findById/list` itself and sends the result cuts it:

    ```typescript
    const record = await resource.findById(id);
    reply.json(resource.formFields(record)); // or resource.tableColumns(rows) for a list
    ```

- A table's `.extraFields([...])` that only existed so a hook could read a column can go.

## 8. `visible(fn)` and `enabled(fn)` now run

In 4.x a function passed to `visible()` / `enabled()` on a form field or table column was
serialized as a closure neither the server nor the client could rebuild, so the condition was
ignored: the field was always shown, editable and saved. In 5.0 the condition runs, like
`hidden(fn)` / `disabled(fn)`:

- a field whose `visible(fn)` is false is hidden, one whose `enabled(fn)` is false is disabled
  (a table column too);
- a field hidden or disabled for the submitted values is **not saved** on create and update,
  unless it has `.dehydrated()`.

```typescript
TextInput.make('vatNumber')
	.visible(({ get }) => get('type') === 'company')
	.dehydrated(); // keep saving it while hidden, if that is what you relied on
```

Check every `visible(fn)` / `enabled(fn)` in your forms and tables.

## 9. List filters fail closed, and scope has its own hook

**Empty values filter.** The panel drops a filter the **client** sent empty (`''`, `null`, `[]`,
a range with no ends) before your hooks run, so hooks see only filters that filter. After the
hooks the adapter skips only `undefined`:

| Filter value set by a hook            | 4.x              | 5.0                  |
| ------------------------------------- | ---------------- | -------------------- |
| `[]`                                  | ignored (all)    | `$in: []` (no rows)  |
| `null`                                | ignored          | `IS NULL`            |
| `''`                                  | ignored          | equals `''`          |
| `{ from: undefined, to: undefined }`  | ignored          | throws (500, logged) |
| `author->name` on an unknown relation | dropped, warning | throws (500, logged) |

A hook that set `ctx.input.filters.owner = []` to hide everything now really hides everything.
One that relied on an empty value being ignored deletes the key instead:

```typescript
// v4: an empty list "did nothing"
ctx.input.filters.owner = ids;

// v5: say what you mean
if (ids.length) ctx.input.filters.owner = ids;
else delete ctx.input.filters.owner;
```

**Scope rows with the `scope` hook**, not with filters. It returns a MikroORM where object that
the panel ANDs into **every** read of the resource (the list and its count, the record view,
the records of actions, bulk delete and exports, relation lists and their parent, global
search, relation select options, the widgets' list query) and into the record loads of update
and delete (a row out of scope is a 404). The client cannot address it.

```typescript
import type { ResourceHooks, ScopeEvent } from '@maxal_studio/kratosjs';

static hooks(): ResourceHooks {
	return {
		scope: [({ user }: ScopeEvent) => (user?.isAdmin ? undefined : { tenant: user?.tenantId })],
	};
}
```

- `undefined` is no restriction; `{}` matches nothing; several hooks are ANDed.
- A value `undefined` inside the scope (`{ tenant: user.tenantId }` for a user without
  `tenantId`) refuses the read (500, logged) instead of matching every row.
- `ctx.scope` in `beforeList` and `beforeFindById` is the one-operation variant, with the same
  rules.

**List totals.** When `dataFilter` removes rows from a list page, `pagination.total` stays the
stored count and the answer carries `totalIsApproximate: true`. 4.x replaced the total with the
page's remaining rows, which broke paging. Scope in SQL (`scope`, `ctx.scope`) for exact
totals.

See [Hooks](/resources/hooks).

## 10. `required` applies on update

A required field that is **present** in an update payload must have a value: `{ name: '' }` on
update now fails validation for a required `name`. A field left out of the payload is still not
required, so partial updates keep working.

## 11. Relation lists run the list hooks

`POST /:parent/:id/relations/:name/list` runs the related resource's `beforeList` →
`beforeListRelated` → read → `afterList` → `afterListRelated` (4.x ran only the relation hooks).
A `beforeList` that scopes a resource now also scopes it inside a parent's relation panel. The
parent id and relation are re-applied after the hooks. Check that your `beforeList` /
`afterList` hooks work when `ctx.operation` is `'listRelated'`.

## 12. `DataOperation` adds `'action'` and `'export'`

`dataFilter` runs with `'action'` on the records a row or bulk action loads (5th argument
`{ action }`), and with `'export'` on exported rows (`{ format }`). In 4.x those ran as
`'list'` / `'view'`, and action records went through `'update'`.

```typescript
panel.registerDataFilterHook(async (records, slug, operation, user, details) => {
	switch (operation) {
		case 'action': // details.action: the action's name
		case 'export': // details.format
		// …
	}
});
```

An exhaustive `switch` over `DataOperation` stops compiling until it handles both.

## 13. Refusals keep their status

- `Resource.findManyById` (row and bulk actions, bulk delete, "export selected") rethrows an
  error from `beforeFindById` / `afterFindById` or the database (a 429, a 403, a lost
  connection) instead of treating the record as missing; only a 404 leaves the id out.
- In global search, an `onRead` refusal or a list hook's `HttpError` (other than 403/404)
  answers the whole search with that error; it used to leave the resource out silently.
- "Export selected" answers `403` when `dataFilter` (`'export'`) removes a selected row,
  instead of exporting fewer rows.
- A single-record read that fails in the database answers `500`, not `404`.

## 14. S3, custom data adapters, NestJS and shared servers

**S3 users install the AWS SDK.** `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` are
no longer dependencies of `@maxal_studio/kratosjs`, only optional peers. `S3MediaAdapter` loads
them on its first upload, delete or signed URL, and fails with an error naming both packages
when they are missing. Apps without S3 (and pnpm installs) start without them.

```bash
npm install @aws-sdk/client-s3 @aws-sdk/s3-request-presigner
```

`getClient()` is async, and typed as the structural `S3ClientLike` unless you pass the SDK's
type:

```typescript
// v4
const client = adapter.getClient();

// v5
import type { S3Client } from '@aws-sdk/client-s3';
const client = await adapter.getClient<S3Client>();
```

**Custom `DataAdapter`s apply the scope.** `findById(id, options?)` and `findByIds(ids, options?)`
take `AdapterReadOptions` (`{ scope?, refresh? }`) and must AND `options.scope` into their
query; `list`, `listRelated` and `buildFiltersQuery` must AND `params.scope` into the rows
**and the count**. An empty scope `{}` matches nothing. `findById` throws on a database error
(only a missing or malformed id answers `null`). Without this, a custom adapter serves rows
outside the scope. `MikroOrmAdapter` does all of it.

**`panel.stop()` leaves servers it did not start.** `NestAdapter.close()` closes only the admin
client's Vite dev server (on Fastify it closed Nest's whole instance); `FastifyAdapter.close()`
and `HapiAdapter.close()` leave a shared instance (`{ app }`) open unless their own `listen()`
started it. Close the framework's server yourself (`await app.close()`).

## 15. New in 5.0 (no action needed)

Resources and data:

- `scope` and `onRead({ operation, records, user, request, em })` resource hooks
  ([Hooks](/resources/hooks)).
- `static readOnly = true`: no create, edit or delete (403 `read_only`, also for a database
  permission error such as an append-only trigger); list, view, export and actions still work.
- `static handlers = { create?, update?, delete? }`: your function replaces the adapter write,
  inside `em.transactional()`; validation and hooks run around it.
- Search modes: `TextColumn.make('email').searchable({ mode: 'exact' | 'prefix' | 'contains' })`,
  case-insensitive on every database, `%` and `_` searched literally;
  `TableBuilder.requireSearch()`; `static globallySearchable = false`.

Actions, blocks and widgets ([Actions](/resources/actions)):

- Actions return files: `return { download: { filename, contentType, body } }` (≤ 10 MB).
- Per-record actions: `Action.make('approve').visible(({ record, user }) => …)`, `.hidden()`,
  `.disabled()`, evaluated and enforced on the server. `.writes()` makes an action need
  `canEdit`.
- `Widget.color((value, { name, user }) => className)`.
- Per-request options: `SelectFilter.options(async ({ user, em }) => …)`, and the same on
  `SelectInput` / `Radio` in forms.
- `FormBlock.make(form).name('lookup').onSubmit(async ({ data, user, em }) => ({ blocks }))`, and
  `TableBlock.forResource(slug).recordIds([...])` to show a resource's own table on a page.
- An action handler that returns nothing answers as a success (it answered 500).

HTTP and deployment ([HTTP adapters](/backend/http-adapters)):

- `panel.http({ allowIps: ['10.0.0.0/8'] })`: `403 ip_not_allowed` for every other client.
  Refused with `trustProxy: true`; give a hop count or the proxies' addresses.
- `Panel.make().viewsOnly()`: a public site of views and app routes, no panel API and no admin
  client. `panel.printRoutes()` lists the routes.
- `kratosjs build-admin` (CLI) / `kratosjs-build-admin` (bin of core) builds the admin client with
  KratosJs's own `vite` and `@vitejs/plugin-react`. To drop `vite` from your app, set
  `"build:admin": "kratosjs-build-admin"` and remove `import { defineConfig } from 'vite'` from
  `vite.config.mts` (`export default kratosAdminVite();`).
- `panel.adminClient({ distDir })`: where the production admin bundle is (default
  `dist/admin-client`).
- `kratosAdminVite({ vite: { optimizeDeps: { include } } })` adds your ids to KratosJs's list
  instead of replacing it, and resolves ids pnpm does not hoist.
- `kratosjs new --id uuid` / `make resource --id uuid` give the key a database default as well as
  `onCreate` (`gen_random_uuid()` on PostgreSQL, `(UUID())` on MySQL/MariaDB), so `em.insert` and
  raw SQL get a key. Existing entities can add `defaultRaw` themselves.
- A second `Panel` in one process (a config reload, a test that restarts the panel) no longer
  fails with `Duplicate table names are not allowed`.
