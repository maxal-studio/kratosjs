# KratosJs 5.0 for Gamnoid: what each issue became, and which workarounds can go

Draft, 2026-12-21, written against `main` at `2f9aac2` (themes A, B, C, D and G1a merged).
Source: Gamnoid's `docs/vendor/kratosjs-issues.md` (49 entries, numbered in file order as in
the 5.0 plan, `docs/plans/2026-12-21-issues-plan.md` section 1). The general upgrade guide is
`examples/docs/migration-v5.md`.

**Not built yet**: G1b (guards, sessions, password sign-in, CSRF, auth events), G2 (email
codes, OAuth/OIDC, step-up), E1 (plugin-permissions, plugin-csv-export 5.0) and E2
(plugin-2fa, plugin-logging, plugin-profile 5.0). Entries that wait for them are **pending**:
their Gamnoid workaround stays until that theme lands, and what is written about their 5.0 API
is the plan, not shipped code.

## Before Gamnoid upgrades

- Gamnoid's backend uses `kratosjs-plugin-2fa`, `-logging` and `-permissions`. Their 4.x
  versions peer-depend on KratosJs `^4.0.0`, and their 5.0 versions (E1, E2) do not exist yet,
  so Gamnoid cannot move to 5.0 until they ship. Everything marked **fixed** below can be
  adopted then.
- The 5.0 auth (G1b) removes `userFields.sessionVersion` (it will throw) and the JWT helpers
  Gamnoid calls (`verifyChallengeToken`, `registerHook` on the `AuthManager`). The admin's
  `token_version` check, `auth-audit.ts` and the custom `validateCredentials` must be reworked
  in the same upgrade; see the G1b entries.
- 5.0 changes that touch Gamnoid's existing code even where no entry asks for it:
    - hooks and `dataFilter` see **stored rows** (every column not `hidden: true`): check that
      secrets in Gamnoid's entities exposed to resources are `hidden: true` (a `lazy: true`
      column is not loaded, so the admin password stays out);
    - `visible(fn)` / `enabled(fn)` on form fields now run, and hidden or disabled fields are
      not saved without `.dehydrated()`;
    - `required` applies on update to fields present in the payload;
    - the panel API is JSON only (415 otherwise), security headers are stricter (`DENY`,
      `same-origin`, a document CSP on the shell), JSON answers are `no-store`;
    - `dataFilter` runs with `'action'` and `'export'` operations.

## Status counts

| Status                                     | Count | Entries                                                                                                                      |
| ------------------------------------------ | ----- | ---------------------------------------------------------------------------------------------------------------------------- |
| fixed (on `main`)                          | 21    | #5 #6 #7 #10 #17 #19 #20 #22 #23 #24 #25 #26 #32 #34 #39 #40 #42 #43 #44 #45 #48                                             |
| pending (fixed-pending-auth/plugin themes) | 25    | G1b: #4 #27 #28 #49 · G2: #1 #3 #8 #16 #38 · E: #11 #12 #14 #18 #21 #29 #30 #31 #33 #36 #37 #41 #46 #47 · D+G1b/5.1: #13 #35 |
| deferred to 5.1                            | 3     | #2 #9 #15                                                                                                                    |
| works as designed                          | 0     | (in part: #12 per table, #23 core inserts; see the entries)                                                                  |

Partly done on `main` but counted as pending, because the workaround can only go once the rest
lands: #12 (core `'export'` operation; the role grant is E1), #13 (`{ body: 'form' }` routes and
`_csrf` in a form body work; the session-bound token is G1b), #31 (core `'action'` operation;
the role grant is E1), #35 (`viewsOnly()`; session-bound CSRF is G1b, no-hydration views are
5.1).

---

## Theme A: packaging and scaffolding (fixed)

### #26 Core index requires the optional S3 SDK — **fixed**

- 5.0: `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` are optional peers only (not
  dependencies); the core barrel no longer imports them; `S3MediaAdapter` loads them on first
  use. `import { Panel } from '@maxal_studio/kratosjs'` works without them (tested in
  `test/optionalPeers.test.ts` with the SDK unresolvable).
- Remove: the resolve hook `apps/backend/src/admin/optional-deps.ts` and `s3-stub.cjs`, and the
  `import './optional-deps'` lines at the top of `admin/panel.ts`, `admin/commands.ts`,
  `services/admins.ts` and `db/admin-schema.ts`. Keep `admin/load.test.ts`: it should pass
  without the hook (run it after removing it).

### #34 The admin client's production build needs vite in the app — **fixed**

- 5.0: `kratosjs-build-admin` (bin of `@maxal_studio/kratosjs`; also `kratosjs build-admin` in
  the CLI, `buildAdminClient()` from `@maxal_studio/kratosjs/vite`) builds with KratosJs's own
  `vite` and `@vitejs/plugin-react` and composes plugin clients as in development.
  `panel.adminClient({ distDir })` points at the bundle (absolute, or relative to the cwd).
  `kratosAdminVite()` adds the app's `optimizeDeps.include` ids to its own list and names ids
  pnpm does not hoist through the package that depends on them
  (`@maxal_studio/kratosjs-react > react-hook-form`), so the "Failed to resolve dependency"
  warning is gone.
- Remove: `vite` 8.4.4 and `@vitejs/plugin-react` 6.3.1 from `apps/backend` devDependencies
  (`apps/shell` keeps its own); `build:admin` becomes `kratosjs-build-admin`; the admin
  `vite.config.mts` drops `import { defineConfig } from 'vite'` and becomes
  `export default kratosAdminVite();`. Set `panel.adminClient({ distDir: <abs path> })` so the
  compose `admin` service no longer has to run from `apps/backend` for the cwd lookup. Note the
  build then uses KratosJs's vite (7.x), not 8.4.4.
- The 504 "Outdated Optimize Dep" on first load was not reproduced or tested separately; check it
  in development after the switch.

### #22 Skill entity example uses `as any` — **fixed**

- 5.0: the skill, the docs and the scaffolded entities are typed `EntitySchema<Row>` without
  the cast, and the skill shows the self-reference annotation; a test type-checks them.
- Remove: nothing (Gamnoid had no workaround).

### #23 Native inserts skip `onCreate` — **fixed** (CLI); core inserts worked as designed

- 5.0: `kratosjs new --id uuid` / `make resource --id uuid` add `defaultRaw: 'gen_random_uuid()'`
  on PostgreSQL as well as `onCreate`; the skill and database docs say which insert paths run
  `onCreate`. KratosJs's own writes use `em.create` + flush, so they never needed it.
- Remove (optional): the explicit `id: randomUUID()` on native inserts in
  `apps/backend/src/services/auth.ts` can go once Gamnoid's own uuid keys get
  `defaultRaw: 'gen_random_uuid()'` and a migration that sets the column default. The scaffold
  change does not touch existing entities.

## Theme B: resources and data, fail closed (fixed)

### #40 An empty list in a filter drops the filter — **fixed**

- 5.0: after hooks, the adapter skips only `undefined`: `[]` is `$in: []` (no rows), `null` is
  `IS NULL`, `''` is equality, an empty range or an unresolvable `relation->field` throws,
  `mergeWhere` treats an empty part as "match nothing". Client-sent empty filters are dropped
  before hooks run. New `scope` hook: a where object ANDed into every read and the record loads
  of update and delete; the client cannot address it; a scope value `undefined` throws.
- Remove: the `NO_ACCOUNT` sentinel in `apps/backend/src/admin/resources/player-data.ts`. Better,
  move the "these accounts only" restriction out of `beforeList` filters into a `scope` hook:

    ```typescript
    scope: [async ({ user, em }) => ({ user: { $in: await openLookupAccountIds(em, user) } })],
    ```

    `[]` then matches nothing, and the scope also covers the view, actions, exports, relation
    lists and global search. The `lookedUpOnly` `afterList` owner check can stay as defence in
    depth; the test "fail closed when KratosJs drops the scope filter" (`part-c.pg.test.ts`)
    should be rewritten to show that a later hook cannot widen the scope.

### #17 Exact-match search; lists that refuse without one — **fixed**

- 5.0: `TextColumn.make('email').searchable({ mode: 'exact' })` (also `prefix`, `contains`;
  case-insensitive on PostgreSQL, `%`/`_` literal); `TableBuilder.requireSearch()` answers
  `{ data: [], needsSearch: true }` until a search (or a key filter) is given;
  `static globallySearchable = false` keeps a resource out of global search.
- Remove (optional): the lookups in `apps/backend/src/admin/resources/support.ts` can keep the
  header action (it records the ticket and the audit row). The `beforeList` that forces
  `adminId = me` and not expired, and the `afterFindById` re-check, can become one `scope` hook
  (`({ user }) => ({ adminId: user.id, expiresAt: { $gt: new Date() } })`), which also covers
  actions and exports. Add `globallySearchable = false` to the account resources.

### #32 A resource without a form loses fields in `findById` — **fixed**

- 5.0: hooks and `dataFilter` see the stored row; the answer is cut to the form fields / table
  columns afterwards (`resource.formFields()` / `resource.tableColumns()` for direct callers).
- Remove: the `.extraFields([...])` that exist only so `afterFindById` can read `adminId`, and
  the guards that re-read the database by id in `support.ts` `afterFindById` (if the `scope`
  hook above replaces them). Check first that no secret column reaches those hooks unhidden.

### #42 No "record was read" hook — **fixed**

- 5.0: `onRead({ operation: 'list' | 'view' | 'search' | 'export' | 'relation', records, user,
request, em })`, once per read request, after `dataFilter`, before the answer; never for
  widgets or action record loads. Throwing refuses the request (an `HttpError` such as
  `TooManyRequestsError` keeps its status).
- Remove: the metering and audit in `afterList` / `afterFindById` of `lookedUpOnly`
  (`player-data.ts`) move into one `onRead` handler that counts each request once. Decide what
  `'search'`, `'export'` and `'relation'` count (today nothing reaches them).

### #44 `findManyById` turns a hook's refusal into "missing" — **fixed**

- 5.0: `Resource.findManyById` rethrows hook and database errors; only a 404 leaves the id
  out. The adapter's `findById` throws on database errors.
- Remove: only the note in `lookedUpOnly` (`player-data.ts`); there was no code workaround.

### #45 Relation lists skip the related resource's list hooks — **fixed**

- 5.0: `listRelated` runs `beforeList` → `beforeListRelated` → read → `afterList` →
  `afterListRelated` (`ctx.operation = 'listRelated'`), and the `scope` hook applies.
- Remove: the rule "a relation to `save-backups` or `achievement-claims` must repeat the scope
  in the relation hooks" is no longer needed.

### #24 Read-only resources for append-only tables — **fixed**

- 5.0: `static readOnly = true`: create, edit, delete and bulk delete answer 403 `read_only`
  (also relation creates and direct `Resource.create/update/delete`) and are off in the schema
  whatever a capabilities filter grants; list, view, export and actions work. A PostgreSQL
  `42501` on any write answers 403 `read_only` instead of 500.
- Remove: `canCreate` / `canEdit` / `canDelete = false` on the audit log, revocations, builds,
  pointers and the other service-owned tables; use `static readOnly = true`. The triggers stay.

### #25 Resource writes cannot take the services' transactions and locks — **fixed**

- 5.0: `static handlers = { create?, update?, delete? }`: the app's function replaces the
  adapter write, inside `em.transactional()`, with `{ data | id, data, previous | ids, em, user,
request, context, resourceClass }`; validation and hooks run around it; the stored row is read
  again for the after-hooks.
- Remove (optional): the read-only-plus-actions pattern for `saves`, `friendships`,
  `friend_requests` and `blocks` can stay. If support edits should go through the services,
  call them from `handlers` (pass the handler's `em`, or make `lockFor` take it, so the
  advisory lock and the write share one transaction).

## Theme C: actions, blocks and widgets (fixed)

### #5 FormBlock submit returning a result with actions — **fixed**

- 5.0: `FormBlock.make(form).name('lookup').onSubmit(async ({ data, user, em, request }) => ({
message?, redirect?, blocks? }))`, served at `POST <api>/pages/:page/blocks/:block/submit`
  (auth, page access, validation with the block's form); returned blocks render under the form.
  `TableBlock.forResource(slug).recordIds([...])` shows a resource's own table (its row actions
  and access checks) limited to those records.
- Remove (optional): the `account-lookups` resource whose header action creates a lookup row
  (`apps/backend/src/admin/resources/support.ts`) can become a page with a form block whose
  `onSubmit` calls the same service and returns
  `TableBlock.forResource('account-lookups').recordIds([lookup.id])`; the row actions stay the
  support actions.

### #6 Actions cannot return a file download — **fixed** (inline bytes; signed URLs are 5.1)

- 5.0: `return { download: { filename, contentType?, body } }` from a handler (Buffer,
  Uint8Array or string, ≤ 10 MB, inline as base64). Content types outside `text/csv`,
  `application/json`, `text/plain`, `application/pdf`, `application/zip`, `image/png` are sent
  as `application/octet-stream`; the client always saves, never opens.
- Remove: the owner-only `adminRoute` GETs `/downloads/keys/...` and `/downloads/revocations/...`
  in `apps/backend/src/admin/panel.ts`, and the link the action form shows in
  `resources/publishing.ts`: the actions return the file. Keep the owner and step-up checks in
  the action.

### #7 Per-record action visibility — **fixed**

- 5.0: `Action.visible(({ record, user }) => boolean)`, `.hidden(…)`, `.disabled(…)` (sync or
  async), evaluated on the server per row and enforced when the action runs (403 "This action is
  not available for this record").
- Remove: nothing must go. Add the conditions (e.g. hide Approve from the requester:
  `.visible(({ record, user }) => record.requestedBy !== user?.id)`) so the UI matches; keep the
  services' refusals in `apps/backend/src/services/*` as the authority.

### #10 StatsWidget colour from the value — **fixed**

- 5.0: `Widget.color((value, { name, user }) => className)`, resolved on the server.
- Remove: nothing (`apps/backend/src/admin/dashboard.ts` sets no colour).

### #43 SelectFilter options fixed at build — **fixed**

- 5.0: `SelectFilter.make('lookup').options(async ({ user, em }) => options)`, resolved per
  request; also `SelectInput` / `Radio` in action and resource forms; a submitted value must be
  one of that request's options.
- Remove (optional): `player-data.ts` can add a "which of my open lookups" filter instead of
  showing every account of the admin's open lookups.

## Theme D: HTTP, admin and views security

### #20 Views: no documented security headers — **fixed**

- 5.0: on every response the panel serves: `X-Frame-Options: DENY`, `Referrer-Policy:
same-origin`, `X-Content-Type-Options: nosniff`, CSP `default-src 'none'; frame-ancestors
'none'` on API answers and files; a document CSP on the shell and views
  (`default-src 'self'; script-src 'self'; …; frame-ancestors 'none'; base-uri 'none';
form-action 'self'`); JSON answers `Cache-Control: no-store`. Options:
  `panel.http({ securityHeaders: { adminCsp: base => … } })` and per-route `securityHeaders`.
- Remove: the `panel.use` middleware in `apps/backend/src/admin/panel.ts` that sets
  `x-frame-options`, `x-content-type-options`, `referrer-policy` and `cache-control: no-store`
  (the defaults now cover them on every response, the shell included). Keep a
  `referrerPolicy` option only if Gamnoid wants something stricter than `same-origin`.

### #39 `panel.use` does not reach the admin client; CSP only frame-ancestors — **fixed**

- 5.0: the shell's settings are `<script type="application/json" id="kratos-settings">` (no
  inline executable script, so no hash), the title and favicon are escaped, and the shell gets
  the document CSP with `'unsafe-eval'` in `script-src` (the admin client evaluates serialized
  resource functions). `contentSecurityPolicy` now sets the policy of non-HTML answers only.
- Remove: the `onSend` hook on the native Fastify instance that hashes the inline script
  (`apps/backend/src/admin/headers.ts`, wired in `panel.ts`), and the `panel.http({
securityHeaders })` values that equal the defaults (`frame-ancestors 'none'`, `DENY`,
  `default-src 'none'` for the API). Compare Gamnoid's current shell policy with the 5.0 one:
  if Gamnoid's works without `'unsafe-eval'`, keep that with
  `adminCsp: base => base.replace(" 'unsafe-eval'", '')` and test the admin client.

### #19 No IP allowlist — **fixed**

- 5.0: `panel.http({ allowIps: ['10.0.0.0/8', …] })`, `403 ip_not_allowed` on every answer
  (static files and 404s included), on the socket address or the one `trustProxy` resolves;
  refused with `trustProxy: true` or a `/0` range.
- Remove: nothing; the VPN with the admin bound to a private interface stays the stronger
  control. `allowIps` with a hop count for `trustProxy` can be added as a second layer.

### #13 Views: plain HTML form posts and CSRF — **pending** (body part fixed; token G1b)

- 5.0 now: panel routes are JSON only (415 otherwise) on every adapter; `panel.route(…,
{ body: 'form' }, handler)` opts a route into urlencoded forms (flat, prototype-safe,
  within `bodyLimit`), so `csrfProtection` finds `_csrf` in `req.body`. The token is still the
  4.x readable double-submit cookie.
- Planned (G1b): a synchronizer token bound to the server-side session (`HMAC(session id +
guard)`), `X-Kratos-CSRF` or `_csrf` on form routes, no readable CSRF cookie,
  `views({ csrf: false })` honoured.
- Remove: nothing. The website does not mount KratosJs and keeps its own flow-bound token
  (`apps/backend/src/web/server.ts` `csrfToken`).

### #35 Views-only mount still registers the panel API and cookies — **pending** (mount fixed; rest G1b / 5.1)

- 5.0 now: `Panel.make('web').viewsOnly()` serves views and app routes only (no panel API, no
  admin client or its catch-all, no `/assets`; `/auth/*` only when `auth()` is configured, and
  the signed private-media route). `panel.printRoutes()` lists what is served.
- Still open: the page payload script and hydration (`hydrate: false` is 5.1); the CSRF cookie
  bound to a session (G1b).
- Remove: nothing. `apps/backend/src/web/` (its escaper `web/html.ts` and CSRF token) stays.

## Theme G1a: auth store and a second panel (fixed)

### #48 A second panel in one process fails entity discovery — **fixed**

- 5.0: the panel points long-lived entities' relations (the app's `User.role`, patched by the
  permissions plugin) at its own schema of that name and table before building the ORM, so a
  second `Panel` in one process, after `stop()` too, starts (`test/secondPanelEntities.test.ts`).
- Remove (optional): `apps/backend/src/drills/admin-child.ts`, spawned by
  `drills/admin-rotation.pg.test.ts`, could run the panels in-process; keeping one process per
  panel stays closer to a real restart with a new `.env`.

The auth store itself (`MikroOrmAuthStore`, tables `kratos_sessions`, `kratos_access_tokens`,
`kratos_identities`, `kratos_auth_codes`, `kratos_auth_counters`) is built but not used by the
panel until G1b. Gamnoid runs its own migrations (`migrate: false, updateSchema: false`), so it
will add `...authMigrations('postgresql')` to its migration list; start then checks the tables
exist and runs no DDL.

## Theme G1b: guards, sessions, password sign-in (pending)

### #27 Access tokens outlive `revokeSessions` — **pending (G1b)**

- Planned: opaque database sessions checked on every request (session row, user, `canSignIn`);
  `panel.auth().revokeSessions(…)` deletes them, effective on the next request.
- Keep until then: the `panel.use` middleware in `apps/backend/src/admin/panel.ts` that checks
  `disabled` and `token_version` = `sv` on every request. With G1b, remove it and
  `userFields.sessionVersion` (it will throw), and drop `token_version` when ready.

### #4 Stateless refresh, no rotation or reuse detection — **pending (G1b)**

- Planned: no refresh tokens; the session id rotates on sign-in, challenges, privilege change
  and fresh auth (10 s grace), and revocation deletes rows.
- Keep: player tokens live in Gamnoid's api; nothing in KratosJs to adopt for them.

### #28 Default email sign-in ignores a lazy password — **pending (G1b)**

- Planned: `password()` populates the password even when `lazy: true`, compares the email
  case-insensitively, verifies a dummy hash for unknown users, bcrypt cost 12 with rehash.
- Keep until then: the custom `validateCredentials` in `apps/backend/src/admin/panel.ts`.

### #49 No auth event for a 2FA enrolment or a failed challenge step — **pending (G1b + E2)**

- Planned: G1b auth events carry the challenge type, user id and step; E2's 2FA settings routes
  emit `two_factor.*` events.
- Keep until then: `apps/backend/src/admin/auth-audit.ts` (enrolment inferred from
  `user_two_factor`, step from the path, `verifyChallengeToken`) and `TWO_FACTOR_EVENTS` /
  `REFUSED_AUDIT_RULE` in `admin/panel.ts`. Note `verifyChallengeToken` and `registerHook` on
  the `AuthManager` are planned to be removed or changed by G1b, so this file is rewritten
  against the events in the same upgrade.

## Theme G2: sign-in methods and step-up (pending)

### #1 Email-code sign-in — **pending (G2)**

- Planned: `emailCode({ send, length: 6, ttl: '10m' })` with per-code and cumulative limits.
- Keep: Gamnoid's api implements player codes; nothing to change.

### #3 Google provider; link by `sub` — **pending (G2)**

- Planned: `oauth.google()` with PKCE, nonce and ID-token checks; identities keyed by
  `(userSource, provider, subject)`.
- Keep: Gamnoid's api does Google OIDC itself.

### #16 Account linking by verified email — **pending (G2)**

- Planned: sign-in finds the subject only; `link: 'never'` by default, `'verifiedEmail'` only for
  OIDC with `email_verified` and never for the panel's users; linking an existing account is its
  own flow (session + CSRF + fresh auth). `GitHubAuthProvider` will throw.
- Keep: Gamnoid's api links Google by `sub` after an email code; the admin panel does not use
  OAuth.

### #8 Step-up re-authentication (TOTP) — **pending (G2 + E2)**

- Planned: `requireFreshAuth({ within: '5m', methods: ['totp'] })` on routes and actions,
  `POST /auth/confirm`, a TOTP confirm method registered by plugin-2fa.
- Keep until then: the `stepUpCode` form fields checked through the 2FA challenge
  (`apps/backend/src/admin/two-factor.ts`, `run.ts`) and `RoleEditGuard` in `admin/panel.ts`.

### #38 Step-up verify has no attempt limit — **pending (G2 + E2)**

- Planned: one attempt budget per user per factor shared by sign-in, confirm and the 2FA manage
  routes, in the database counters.
- Keep until then: `STEP_UP_FAILURES` in `apps/backend/src/admin/run.ts`.

## Theme E1: plugin-permissions and plugin-csv-export 5.0 (pending)

### #29 PermissionsPlugin needs `role` on the serialized user — **built (E1)**

- The plugin puts the role id on the signed-in user itself: it wraps the serializer of each
  auth user source of the user entity (`BoundUserSource.serialize`) and adds `role` when the
  app's `serializeUser`/`extendUser` result has none. Users without a role are denied and logged.
- Can go: `extendUser` returning `role` in `apps/backend/src/admin/panel.ts` (an app's own
  `role` still wins if you keep it).

### #30 Fields and columns denied unless named — **pending (E1)**

- Planned: deny-by-default documented; `'all' | 'readonly' | 'editable'` accepted, documented
  and shown by the editor.
- Keep: the named `fields` / `columns` in `apps/backend/src/db/migrations/roles.ts` (they stay
  valid).

### #31 Row actions need `update` permission — **pending (E1)** (core fixed)

- 5.0 now: core runs `dataFilter` with `'action'` (and `{ action }`) for action records instead
  of `'update'`; `Action.writes()` makes an action need `canEdit`.
- Planned (E1): a grant for the `action` operation per action.
- Keep until then: `update: true` on roles that run row actions
  (`apps/backend/src/db/migrations/roles.ts`, `act()`), and `canEdit = false` on those
  resources. Then grant the actions and drop `update`.

### #12 CSV export per role and per table — **pending (E1)**

- 5.0 now: core runs `dataFilter` with `'export'` (`{ format }`); "export selected" answers 403
  when a selected row is filtered out. Per table, `.exportable(false)` already worked.
- Planned (E1): the csv-export plugin requires an `export` grant.
- Keep: the plugin stays uninstalled; nothing to remove.

### #33 Logging and permissions plugins do not export migrations — **pending (E1 + E2)**

- Planned: both plugins export `entities` and `migrations`; permissions adds a
  `roleColumnMigration` factory for the app's user table.
- Keep until then: `apps/backend/src/db/admin-schema.ts` and the schema test
  `db/schema.pg.test.ts`; then replace the hand-written tables with the plugins' migrations.

### #36 The permissions editor's save skips resource hooks — **pending (E1)**

- Planned: the save goes through the `admin-roles` resource update (hooks run), refuses unknown
  roles, encodes the role in redirects, can require fresh auth.
- Keep until then: the `panel.use` middleware on the save route in `admin/panel.ts`
  (admin.pg.test.ts "the permissions editor's own save route").

### #37 `admin-roles` lets the super admin create, delete and rename roles — **pending (E1)**

- Planned: `PermissionsPlugin({ fixedRoles: true })`; slugs never change after create; a role
  still referenced cannot be deleted; the super admin by id everywhere.
- Keep until then: `RoleEditGuard` in `admin/panel.ts` (admin.pg.test.ts "the six roles are
  fixed").

### #41 Widgets denied unless named, silently — **pending (E1)**

- Planned: widget denial answers 403 `widget_denied`; deny-by-default documented.
- Keep: `widgets: ['registry.buildSchemaMax']` in
  `apps/backend/src/db/migrations/Migration20261223000000PartCAdmin.ts` (stays valid).

## Theme E2: plugin-2fa and plugin-logging 5.0 (pending)

### #14 2FA key derived from the JWT secret — **pending (E2)**

- Planned: `encryptionKey` required outside development and test, refused at `register()`;
  the derived 4.x key becomes a default previous key; `plugin.reencryptAll()`.
- Keep: `ADMIN_2FA_KEY` / `ADMIN_2FA_PREVIOUS_KEYS` in `apps/backend/src/admin/panel.ts` and
  `config.ts`. That is the 5.0 setup, so nothing goes.

### #18 2FA reset has no admin action — **pending (E2)**

- Planned: optional `resetAction({ reason: true })`: super admin, fresh auth, reason,
  `revokeSessions`, auth event.
- Keep until then: `resetTwoFactor` in `apps/backend/src/admin/resources/admins.ts` and
  `admin-reset-2fa` in `commands.ts`.

### #11 LoggingPlugin: sign-in and 2FA events — **pending (E2, on G1b's events)**

- Planned: the plugin logs core auth events (sign-in, failure with a reason code and an HMAC of
  the identifier, sign-out, challenges, 2FA enrol/reset, sessions and tokens), ids only.
- Keep until then: `apps/backend/src/admin/auth-audit.ts` and
  `admin/logging-events.pg.test.ts`.

### #21 LoggingPlugin: no retention and no redaction — **pending (E2)**

- Planned: `retentionDays` with a batched prune, `redact: { fields, params: true }`,
  `hashFields`; the log resource `readOnly`.
- Keep until then: `logRecordData: false`, the `prune-admin-log` and `sweep-admin-ips` jobs
  (`services/jobs.ts`), and not searching admins by email (`admin/resources/admins.ts`).

### #46 LoggingPlugin: no index on `log.timestamp` — **pending (E2)**

- Planned: the `Log` entity declares the `timestamp` index.
- Keep until then: Gamnoid's migration; after E2, add the index to it so the schema test agrees
  with the entity.

### #47 LoggingPlugin: `logError` stores message and stack — **pending (E2)**

- Planned: `logErrors: 'full' | 'code-only'` and `redactError(error, ctx)`; error rows use the
  action `error`.
- Keep until then: fixed-message refusals (`services/errors.ts`) and the C11 test in
  `admin/part-c.pg.test.ts`; afterwards `logErrors: 'code-only'` can back them up.

## Deferred to 5.1

### #2 OAuth 2.0 authorization server with PKCE — **deferred to 5.1**

- Keep: Gamnoid's api implements the flow. 5.1 plans it on the token guard and the auth store.

### #9 Temporary reveal of a masked field — **deferred to 5.1**

- Keep: the `revealEmail` row action in `apps/backend/src/admin/resources/support.ts`. 5.1
  needs masking in forms, exports, search, relations and logs first.

### #15 No background jobs — **deferred to 5.1**

- Keep: the worker process (`node src/main.ts worker`, `apps/backend/src/services/jobs.ts`).
