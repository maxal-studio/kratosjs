# KratosJs 5.0 for Gamnoid: what each issue became, and which workarounds can go

Written 2026-12-22 against `main` at `1dd0af5`: every 5.0 theme is built and merged (A, B, C, D, G1a, G1b, G2 and
the wave 6 and 7 fixes), and the plugins' 5.0 (E1, E2) are on their repos' `v5` branches. Nothing is published yet:
the version bump and the npm release are the owner's. Source: Gamnoid's `docs/vendor/kratosjs-issues.md` (49
entries, numbered in file order as in the 5.0 plan, `docs/plans/2026-12-21-issues-plan.md`, whose section 4 is the
status table with the evidence for each entry). The general upgrade guide is `examples/docs/migration-v5.md`; the
release notes are `CHANGELOG.md` → 5.0.0.

## 5.1.1: page-own dashboard widgets

Upgrade core and kratosjs-react to 5.1.1 (the plugins stay at 2FA 5.0.1 and permissions 5.1.0). The admin
Dashboard's ten `StatsWidget`s, returned as `WidgetBlock.make(w)` from the Page's `blocks()`, now get their data:
a name no resource's `widgets()` defines runs the block's own widget, with no entity, so each render function names
its entity (`em.count(Game, …)`). The `Widget "<name>" not found in any resource` warnings stop.

- **Guard:** these widgets belong to no resource, so the resource read check does not apply. Who may open the page
  (`pageAccessCheck`, the permissions plugin's page access) and `pageBlocksFilter` decide who sees them. A tile
  whose numbers only some admins may see needs a page access rule or a `pageBlocksFilter`, not a resource rule.
- **Names:** a page-own widget with the same name as a resource widget gets the resource widget's data and access
  rules. Give the dashboard's widgets their own names (for example `dashboard.games_total`).
- **Scope:** render functions still run unscoped; filter by `getRequestContext().auth` where the numbers depend on
  the admin.

## 5.1: the four E0 entries, and the workarounds that can go

From Gamnoid's `docs/vendor/kratosjs-issues.md` (branch `review-e0`, the last four sections). Upgrade core and
kratosjs-react to 5.1.0, `kratosjs-plugin-2fa` to 5.0.1 and `kratosjs-plugin-permissions` to 5.1.0.

| Entry                                                              | In 5.1                                                                                                                                            | Gamnoid's workaround                                                                                                                                                                                                       |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A sign-in's TOTP step counts as a fresh confirmation (security)    | `auth({ freshAuth: { signInCounts: ['password'] } })` (or `false`); 2FA 5.0.1 never takes the sign-in's code again                                | `SignInIsNotAStepUp` (reaches into `AuthService.challenges`) can go: set `signInCounts: ['password']`. Keep or drop the `totp > createdAt` checks in the actions (core stamps every later confirmation after `createdAt`). |
| `kratosjs-build-admin` cannot resolve `react-hook-form` under pnpm | fixed: shared ids the app does not install are aliased to kratosjs-react's copy                                                                   | The direct `react-hook-form` dependency (ADR 0033) can go.                                                                                                                                                                 |
| `panel.use` runs before the session is read                        | `panel.use(mw, { after: 'auth' })`                                                                                                                | `RoleEditGuard` in the `admin-roles` hooks may stay (it covers the permissions editor's save too); a session-state guard now fits in one `after: 'auth'` middleware.                                                       |
| Client conditions need `'unsafe-eval'`                             | `when` conditions (`.hidden(when.operation('view'))`, `when.field(…).eq(…)`, `when.recordExists()`); the permissions plugin's role form uses them | The "no function conditions" unit test stays useful; constant `.disabled(true)` can become `when` conditions. No user/role condition: keep those checks on the server.                                                     |

`signInCounts` keeps its 5.0 default (`true`): flipping it would break apps' tests that sign in with `client.login()`
and call a fresh-auth route, so it waits for 6.0.

## Before Gamnoid upgrades

- Gamnoid's backend uses `kratosjs-plugin-2fa`, `-logging` and `-permissions`. Their 4.x versions peer-depend on
  KratosJs `^4.0.0` and npm refuses them next to 5.0; their 5.0.0 versions (peer `^5.0.0`) are built but published
  only with core. Upgrade core, `-fastify`, `-react` and the three plugins together.
- The auth rewrite (G1b, G2) removes what Gamnoid's admin auth is built on: `userFields.sessionVersion` throws,
  `AuthManager` / `getAuthManager()`, `verifyChallengeToken`, `registerHook` on the `AuthManager`, `/auth/refresh` and
  the JWT cookies are gone (every admin signs in once after the upgrade). The admin's `token_version` check,
  `auth-audit.ts` and the step-up code in `two-factor.ts` / `run.ts` are reworked in the same upgrade; see the G1b
  and G2 entries. Keep the same secret value (`jwt.secret` → `secret`) so the 2FA key and signed URLs derived from it
  stay the same.
- Gamnoid runs its own migrations (`migrate: false, updateSchema: false`): add `...authMigrations('postgresql')` (the
  five `kratos_*` tables) and the plugins' `migrations` to its list; start then checks the tables exist and runs no
  DDL. Do not list `authEntities()` in a MikroORM CLI config that generates migrations by diff.
- 5.0 changes that touch Gamnoid's existing code even where no entry asks for it:
    - hooks and `dataFilter` see **stored rows** (every column not `hidden: true`): check that secrets in Gamnoid's
      entities exposed to resources are `hidden: true` (a `lazy: true` column is not loaded, so the admin password
      stays out);
    - `visible(fn)` / `enabled(fn)` on form fields now run, and hidden or disabled fields are not saved without
      `.dehydrated()`;
    - `required` applies on update to fields present in the payload;
    - the panel API is JSON only (415 otherwise), security headers are stricter (`DENY`, `same-origin`, a document
      CSP on the shell), JSON answers are `no-store`;
    - every cookie write to the panel API needs the `X-Kratos-CSRF` token and a same-site `Origin` (the admin client
      sends both; scripts and tests that call the API use `createTestClient`, which does);
    - `dataFilter` runs with `'action'` and `'export'` operations.

## Status counts

| Status          | Count | Entries                                                                                                                                                                          |
| --------------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| fixed           | 46    | #1 #3 #4 #5 #6 #7 #8 #10 #11 #12 #13 #14 #15 #16 #17 #18 #19 #20 #21 #22 #23 #24 #25 #26 #27 #28 #29 #30 #31 #32 #33 #34 #36 #37 #38 #39 #40 #41 #42 #43 #44 #45 #46 #47 #48 #49 |
| partly          | 1     | #35 (views-only mount and session-bound CSRF in 5.0; no-hydration views in 5.1)                                                                                                  |
| deferred to 5.1 | 2     | #2 #9                                                                                                                                                                            |
| won't fix       | 0     |                                                                                                                                                                                  |

In part works as designed: #12 per table (`exportable(false)`, now also enforced by core), #23 core inserts (only the
CLI scaffold needed the database default).

## Behaviour changes from waves 6 and 7 that Gamnoid must act on

Found while reviewing the themes, after the entries below were first written:

- **Exports name their action** (custom clients only). `POST /:slug/export` without `action` answers `400
export_action_required` when the table has an `exportsTo()` action for that format; the admin client always sends
  `action`, so only Gamnoid's own callers (pg tests, scripts) change: they send `{ action: '<name>' }` in the body.
  `table().exportable(false)` is also refused by core (`403 export_disabled`). Gamnoid installs no exporter today.
- **Row and bulk actions need records**: `POST /:slug/actions` for a row or bulk action without `recordIds` (or with
  `[]`) answers `400 records_required`. Check the pg tests that post support or publishing actions directly.
- **Inline action handlers run**: `Action.make(…).action(fn)` is run when the resource's `static actions()` has no
  handler of that name (it answered `404` before). Check Gamnoid's resources for inline handlers left from 4.x.
- **Page widget blocks follow their resource's access**: a dashboard `WidgetBlock` whose widget belongs to a
  resource the role cannot read, or whose widget the permissions plugin does not grant, is left out of the page
  (Gamnoid's `registry.buildSchemaMax` grant stays valid). Widget render functions are not scoped: filter per user
  inside them.
- **`ChallengeVerdict`**: a challenge `verify` that answers an object passes only with `passed: true`; a
  recovery-code sign-in confirms `'recovery'`, not `totp` (taken as recommended, owner to confirm), so an action that
  requires `totp` step-up asks for a code after a recovery-code sign-in. Gamnoid's capture of the `2fa-totp` verify
  (`two-factor.ts`) goes with #8 below rather than being adapted.
- **One factor budget, reserved first**: wrong passwords and codes spend core's budget per user and factor (10 in 15
  minutes, `auth({ factorAttempts })`), reserved before each check, so parallel guesses cannot all be checked. A
  `ConfirmMethod` whose `verify` throws spends it too. Code that checks a factor itself calls
  `panel.auth().factors.reserve()` before and `succeeded()` after a right answer.
- **`panel.auth().revokeOtherSessions(req, { tokens })`** ends every session of the request's user but the request's
  own (found by the session id, never by creation time). Gamnoid's own "sign out other sessions" or password-change
  code uses it instead of listing and revoking sessions.
- **`InMemoryHttpAdapter` listens on `127.0.0.1`** (it listened on every address): a test server reached from another
  container needs `panel.http({ host: '0.0.0.0' })`.
- **`engines.node` is `>=22.17.0`** in every package: Gamnoid's Node 24.11 satisfies it; nothing to change.
- **A malformed `Host` header leaves `req.host` undefined** (URL delimiters such as `\` `/` `?` `#` `@`), on every
  adapter; `kratosjs-koa` needs `koa` `^3.3.1` (GHSA-hmmp-q352-cg4j). Nothing to change unless Gamnoid code reads
  `req.host` and assumed it is always set: set `redirectUri` on OAuth methods in production (gotcha #23).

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

## Theme D: HTTP, admin and views security (fixed; #35 in part)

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

### #13 Views: plain HTML form posts and CSRF — **fixed**

- 5.0: panel routes are JSON only (415 otherwise) on every adapter; `panel.route(…, { body: 'form' }, handler)` opts
  a route into urlencoded forms (flat, prototype-safe, within `bodyLimit`) and takes the CSRF token as `_csrf`. The
  token is a synchronizer token bound to the server-side session (`X-Kratos-CSRF` header or `_csrf`), with no readable
  CSRF cookie; a cookie write from another site is `403 cross_site_request`, a wrong token `419 csrf_mismatch`. Views
  get it as the `csrfToken` prop.
- Remove: nothing. The website does not mount KratosJs and keeps its own flow-bound token
  (`apps/backend/src/web/server.ts` `csrfToken`).

### #35 Views-only mount still registers the panel API and cookies — **partly** (5.0 mount and CSRF; no-hydration views 5.1)

- 5.0: `Panel.make('web').viewsOnly()` serves views and app routes only (no panel API, no admin client or its
  catch-all, no `/assets`; `/auth/*` only when `auth()` is configured, and the signed private-media route).
  `panel.printRoutes()` lists what is served. The CSRF token is bound to the session, with no readable cookie (G1b).
- Still open: the page payload script and hydration (a no-hydration mode, `hydrate: false`, is 5.1).
- Remove: nothing. `apps/backend/src/web/` (its escaper `web/html.ts` and CSRF token) stays until 5.1 at least.

## Theme G1a: auth store and a second panel (fixed)

### #48 A second panel in one process fails entity discovery — **fixed**

- 5.0: the panel points long-lived entities' relations (the app's `User.role`, patched by the
  permissions plugin) at its own schema of that name and table before building the ORM, so a
  second `Panel` in one process, after `stop()` too, starts (`test/secondPanelEntities.test.ts`).
- Remove (optional): `apps/backend/src/drills/admin-child.ts`, spawned by
  `drills/admin-rotation.pg.test.ts`, could run the panels in-process; keeping one process per
  panel stays closer to a real restart with a new `.env`.

The auth store (`MikroOrmAuthStore`, tables `kratos_sessions`, `kratos_access_tokens`, `kratos_identities`,
`kratos_auth_codes`, `kratos_auth_counters`) is what the panel's sessions, tokens, codes and counters live in since
G1b. Gamnoid adds `...authMigrations('postgresql')` to its migration list (see "Before Gamnoid upgrades").

## Theme G1b: guards, sessions, password sign-in (fixed)

### #27 Access tokens outlive `revokeSessions` — **fixed**

- 5.0: the admin signs in with an opaque session in an HttpOnly cookie (`__Host-` and `Secure` in production), kept
  in `kratos_sessions` and checked on every request (session row, user lookup, `canSignIn`);
  `panel.auth().revokeSessions({ users, id }, { tokens })` deletes them, effective on the next request.
- Remove: the `panel.use` middleware in `apps/backend/src/admin/panel.ts` that checks `disabled` and `token_version` =
  `sv` on every request (make `canSignIn` refuse a disabled admin: it runs on every request now), and
  `userFields.sessionVersion` (it throws). Drop the `token_version` column when ready.

### #4 Stateless refresh, no rotation or reuse detection — **fixed**

- 5.0: no refresh tokens and no `/auth/refresh` (a 401 means signed out); the session id rotates on sign-in,
  challenges and confirmations (10 s grace for the old id), and revocation deletes rows.
- Keep: player tokens live in Gamnoid's api; nothing in KratosJs to adopt for them.

### #28 Default email sign-in ignores a lazy password — **fixed**

- 5.0: `password()` populates the password even when `lazy: true`, compares the email case-insensitively, verifies a
  dummy hash for unknown users, hashes with bcrypt cost 12 and rehashes lower-cost hashes on sign-in.
- Remove: the custom `validateCredentials` in `apps/backend/src/admin/panel.ts` if it only works around the lazy
  column (`validateCredentials` still exists for a credential check of your own).

### #49 No auth event for a 2FA enrolment or a failed challenge step — **fixed**

- 5.0: `panel.auth().on('signed_in' | 'sign_in_failed' | 'challenge_passed' | 'challenge_failed' | …, fn)`, ids
  only; challenge events carry `type`, `userId` and `enrolment` (true for a 2FA set-up step). The 2FA plugin emits
  `two_factor_setup_started`, `two_factor_enabled`, `two_factor_disabled`, `two_factor_recovery_regenerated`,
  `two_factor_recovery_code_used`, `two_factor_failed` and `two_factor_reset`, with actor and user ids.
- Remove: `apps/backend/src/admin/auth-audit.ts` (enrolment inferred from `user_two_factor`, step from the path,
  `verifyChallengeToken`) and `TWO_FACTOR_EVENTS` / `REFUSED_AUDIT_RULE` in `admin/panel.ts`: subscribe to the events,
  or let the logging plugin record them (#11). `verifyChallengeToken` and the `AuthManager` hooks no longer exist, so
  this file cannot stay as it is.

## Theme G2: sign-in methods and step-up (fixed)

### #1 Email-code sign-in — **fixed**

- 5.0: `emailCode({ send })`: 6 digits, 10 minutes, 5 tries per code, keyed hashes, the same answer for unknown
  addresses, limits per address and IP in the auth store; also a step-up confirm method.
- Keep: Gamnoid's api implements player codes; nothing to change.

### #3 Google provider; link by `sub` — **fixed**

- 5.0: `oauth.google()` (and `oauth.github()`) over `fetch`: PKCE S256, `state`, `nonce`, `iss`, ID tokens checked
  against JWKS; identities keyed by provider and subject in `kratos_identities`, never found by email. Set
  `redirectUri` in production (a production start warns without it).
- Keep: Gamnoid's api does Google OIDC itself; the admin panel does not use OAuth.

### #16 Account linking by verified email — **fixed**

- 5.0: sign-in finds the subject only; `link: 'never'` by default, `'verifiedEmail'` only for Google and only for
  addresses Google is the authority for (`@gmail.com` or the Workspace domain), never on the panel guard or for a user
  with a required challenge; linking an existing account is its own flow (session, CSRF, fresh auth); unlinking the
  last sign-in method is refused (`409 last_sign_in_method`, taken as recommended, owner to confirm).
  `GitHubAuthProvider` throws.
- Keep: Gamnoid's api links Google by `sub` after an email code.

### #8 Step-up re-authentication (TOTP) — **fixed**

- 5.0: `Action.make(…).requireFreshAuth({ within: '5m', methods: ['totp'] })`, `panel.route(…, { freshAuth })`,
  `requireFreshAuth(panel, { within, methods })` and `panel.auth().assertFreshAuth(req, name)`; `POST /auth/confirm`;
  the 2FA plugin registers `totp` as a confirm method (recovery codes refused). The admin client answers `403
fresh_auth_required` with a "Confirm it is you" dialog and resends the request. Saving permissions and giving a
  user a role need fresh auth by default (`'permissions.save'`).
- Remove: the `stepUpCode` form fields checked through the captured `2fa-totp` challenge
  (`apps/backend/src/admin/two-factor.ts`, `run.ts`): put `requireFreshAuth({ within: '5m', methods: ['totp'] })` on
  those actions instead. `RoleEditGuard` in `admin/panel.ts` can go with #37 (fixed roles) and the editor's fresh
  auth. Tests that run those actions sign in with `client.login()` and confirm (an `actingAs()` session is never
  fresh).

### #38 Step-up verify has no attempt limit — **fixed**

- 5.0: one budget per user and factor (10 wrong answers in 15 minutes, `auth({ factorAttempts })`), in
  `kratos_auth_counters`, shared by sign-in, `POST /auth/confirm`, the `2fa-totp` sign-in step and the 2FA settings
  routes, and reserved before each check in core (parallel guesses cannot all be checked). The 2FA settings routes
  and the profile plugin's current-password check reserve the same way (2fa b7e23a2, profile 3dcbff4).
- Remove: `STEP_UP_FAILURES` in `apps/backend/src/admin/run.ts` (with the step-up code of #8).

## Theme E1: plugin-permissions and plugin-csv-export 5.0 (fixed)

### #29 PermissionsPlugin needs `role` on the serialized user — **fixed**

- 5.0: the plugin puts the role id on the signed-in user itself: it wraps the serializer of each auth user source of
  the user entity and adds `role` when the app's `serializeUser`/`extendUser` result has none. Users without a role
  are denied and logged.
- Remove: `extendUser` returning `role` in `apps/backend/src/admin/panel.ts` (an app's own `role` still wins if you
  keep it).

### #30 Fields and columns denied unless named — **fixed**

- 5.0: deny-by-default documented; `fields` / `columns` accept `'all'`, `'editable'`, `'readonly'`, `'hidden'`,
  `'none'` for every name at once, and the editor shows and keeps them. Global search titles leave out columns the
  role's table hides.
- Keep: the named `fields` / `columns` in `apps/backend/src/db/migrations/roles.ts` (they stay valid).

### #31 Row actions need `update` permission — **fixed**

- 5.0: core checks action records as the `'action'` operation (`dataFilter` gets `{ action }`); the plugin grants
  row and bulk actions with `read` and the action, and an action declared `.writes()` still needs `update`.
- Remove: `update: true` on roles that only had it to run row actions (`apps/backend/src/db/migrations/roles.ts`,
  `act()`); `canEdit = false` on those resources can stay.

### #12 CSV export per role and per table — **fixed**

- 5.0: core runs `dataFilter` with `'export'` and refuses `exportable(false)` tables for every exporter; the
  permissions plugin's `export: true` grant decides exports per role (naming the export actions no longer grants
  them); the csv-export plugin refuses `exportable(false)` tables too.
- Keep: the plugin stays uninstalled; nothing to remove. If Gamnoid installs it, grant `export: true` only to the
  roles that may export.

### #33 Logging and permissions plugins do not export migrations — **fixed**

- 5.0: both plugins export `entities(driver)` and `migrations`; permissions adds `roleColumnMigration({ table })` for
  the app's user table.
- Remove: the hand-written tables in `apps/backend/src/db/admin-schema.ts`: list the plugins' `migrations` (and
  `roleColumnMigration({ table: … })`) in Gamnoid's migration list; keep the schema test `db/schema.pg.test.ts` to
  check the result.

### #36 The permissions editor's save skips resource hooks — **fixed**

- 5.0: the save goes through the `admin-roles` resource update (hooks run), refuses unknown roles (`404
role_not_found`), a body role other than the query's and super admin roles, encodes the role in redirects, and needs
  fresh auth by default.
- Remove: the `panel.use` middleware on the save route in `admin/panel.ts` (keep admin.pg.test.ts "the permissions
  editor's own save route" against the plugin).

### #37 `admin-roles` lets the super admin create, delete and rename roles — **fixed**

- 5.0: `new PermissionsPlugin({ fixedRoles: true })` (no create, delete or rename, super admins included); slugs
  never change after create; a role in use cannot be deleted (`409 role_in_use`); the super admin by id everywhere
  (`isSuperAdmin(user)` for your own checks).
- Remove: `RoleEditGuard` in `admin/panel.ts`; set `fixedRoles: true` (keep admin.pg.test.ts "the six roles are
  fixed").

### #41 Widgets denied unless named, silently — **fixed**

- 5.0: `POST /:slug/widgets` answers `403 widget_denied` when the role may see none of the table's widgets or asks
  for one it may not see; deny-by-default documented; page widget blocks follow their resource's access (W6).
- Keep: `widgets: ['registry.buildSchemaMax']` in
  `apps/backend/src/db/migrations/Migration20261223000000PartCAdmin.ts` (stays valid).

## Theme E2: plugin-2fa and plugin-logging 5.0 (fixed)

### #14 2FA key derived from the JWT secret — **fixed**

- 5.0: `encryptionKey` is required in production (start fails without it outside development and test);
  `previousEncryptionKeys` defaults to the key 4.x derived from the secret; `twoFactor.reencryptAll()` re-wraps every
  secret and pending recovery codes under the current key.
- Keep: `ADMIN_2FA_KEY` / `ADMIN_2FA_PREVIOUS_KEYS` in `apps/backend/src/admin/panel.ts` and `config.ts`: that is
  the 5.0 setup. Run `reencryptAll()` once if old keys are still listed.

### #18 2FA reset has no admin action — **fixed**

- 5.0: `twoFactor.resetAction({ authorize, reason: true })`: an admin row action with a required reason, fresh auth
  (`'2fa.reset'`), the user's sessions and tokens ended and a `two_factor_reset` event; never offered on (and refused
  for) the admin's own row.
- Remove: `resetTwoFactor` in `apps/backend/src/admin/resources/admins.ts` (use `resetAction` with Gamnoid's owner
  check as `authorize`). `admin-reset-2fa` in `commands.ts` can stay (call `plugin.reset(userId)`; it ends no
  sessions, so revoke them there too).

### #11 LoggingPlugin: sign-in and 2FA events — **fixed**

- 5.0: the plugin logs core's auth events by default (`'auth'` in `operations`): sign-ins, refusals with a reason
  code and an HMAC of the identifier, sign-outs, challenges, 2FA steps, fresh auth, sessions, tokens and linked
  accounts, as `resource: 'auth'` rows, ids only.
- Remove: `apps/backend/src/admin/auth-audit.ts` (with #49); rewrite `admin/logging-events.pg.test.ts` against the
  plugin's rows.

### #21 LoggingPlugin: no retention and no redaction — **fixed**

- 5.0: `retentionDays` (deleted at start and every 24 h, 1000 per statement), `redact: { fields, params }` (list
  search and filter values redacted by default), `hashFields`; the log resource is read-only.
- Remove: the `prune-admin-log` job (`services/jobs.ts`) once `retentionDays` is set. Keep `logRecordData: false`,
  `sweep-admin-ips` (the plugin does not clear IP addresses of rows it keeps) and not searching admins by email
  (`admin/resources/admins.ts`) unless `hashFields` covers what Gamnoid needs.

### #46 LoggingPlugin: no index on `log.timestamp` — **fixed**

- 5.0: the `Log` entity declares the `timestamp` index (and `resource, timestamp`, `operation, timestamp`); the
  plugin's migration `Migration20261221000001AddLogTimestampIndex` adds it on SQL.
- Keep: Gamnoid's own migration that creates the index; with the plugin's `migrations` listed (#33), check the schema
  test agrees with the entity.

### #47 LoggingPlugin: `logError` stores message and stack — **fixed**

- 5.0: `logErrors: 'full' | 'code-only'` and `redactError(error, ctx)`; error rows use the operation `error` (the
  failed operation is in `data.operation`).
- Keep: fixed-message refusals (`services/errors.ts`) and the C11 test in `admin/part-c.pg.test.ts`; add `logErrors:
'code-only'` to back them up, and update queries that read error rows by the failed operation's name.

## Deferred to 5.1

### #2 OAuth 2.0 authorization server with PKCE — **deferred to 5.1**

- Keep: Gamnoid's api implements the flow. 5.1 plans it on the token guard and the auth store.

### #9 Temporary reveal of a masked field — **deferred to 5.1**

- Keep: the `revealEmail` row action in `apps/backend/src/admin/resources/support.ts`. 5.1
  needs masking in forms, exports, search, relations and logs first.

### #15 No background jobs — **fixed in 5.2**

KratosJs 5.2 has durable jobs and schedules (`docs/jobs/overview.md`, `docs/jobs/drivers.md`). Gamnoid's worker
(`apps/backend/src/services/jobs.ts`) is a list of sweeps run every 30 s, plus `daily()`/`hourly()` gates on
`platform_settings` rows under an advisory lock. It maps onto schedules, one per entry, with no change to the
service functions. Moving is optional: the current worker keeps working on 5.2.

| Gamnoid today                                                  | On 5.2                                                                                                                                                |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{ name, run }` in `JOBS`, every pass (30 s)                   | `schedule(name, defineJob({ name, attempts: 1, handle: (_, ctx) => run(ctxOf(ctx)) })).every('30s')`                                                  |
| `daily(name, run)` / `hourly(name, run)` (`platform_settings`) | `.every('1d')` / `.every('1h')` (or `.cron('0 4 * * *', { tz: 'Europe/Tirane' })`): the store decides once per tick, no advisory lock or settings row |
| a failed `daily` waits a day                                   | `attempts: 1` keeps that; `attempts: 3` retries after 1 and 4 minutes instead                                                                         |
| every job runs even when one fails                             | each schedule is its own job                                                                                                                          |
| a pass never overlaps the next                                 | `overlap: false` (the default) per schedule                                                                                                           |
| `hold-release` before `prices` (order matters)                 | one job that runs both in order: `handle: async (_, c) => { await releaseDueHolds(x(c)); await applyDuePrices(x(c), makeFree) }`                      |
| `restorePending()` pauses the whole worker                     | a guard at the top of a shared wrapper: `if (await restorePending(ctx.em)) return` (or `ctx.retryLater('1m')`)                                        |
| `{ ...deps, em: deps.orm.em.fork() }`                          | `ctx.em` is that fork; close over `deps` for the rest: `const ctxOf = (ctx) => ({ ...deps, em: ctx.em })`                                             |
| errors logged by name only                                     | the same in KratosJs's logs; add `jobs({ storeErrorMessages: false })` so the `kratos_jobs` table keeps names only too                                |
| `node src/main.ts worker` → `startWorker(deps)`                | the same command calls `panel.work({ concurrency: 4 })`; the web processes run `jobs({ runInProcess: false })`                                        |
| the worker's own database role                                 | works: the worker needs read/write on `kratos_jobs`, `kratos_job_schedules`, `kratos_job_workers` and what its jobs touch                             |
| the mail outbox (`sendOutbox`, `services/mail.ts`)             | keep it as a 30 s schedule; later, a `sendMail` job dispatched inside the same transaction does the same per mail (rolled back with it)               |
| the report (`counts`)                                          | the Jobs page (state, tries, start and finish times) and `getJobs().on('job.completed', …)`                                                           |

Steps:

1. Upgrade to 5.2; the database driver needs nothing new. With KratosJs's migrations on, the three tables come
   with them; with your own (`migrate: false`), add `jobsMigrations('database')` to the list (start checks the
   tables exist and runs no DDL).
2. `panel.jobs({ jobs, schedules, runInProcess: false, storeErrorMessages: false, admin: { access: isOwner } })`
   (or grant `kratos-jobs` and friends through the permissions plugin), then `panel.work()` in the worker command.
3. Move entries one at a time: an entry moved to a schedule is deleted from `JOBS`. Both workers can run side by
   side meanwhile (Gamnoid's entries are safe to run twice).
4. The `job:<name>` rows in `platform_settings` can go once their entries moved.

What 5.2 does not do that Gamnoid's lessons asked about: nothing open. A crash counts as a try, two workers never
run one job at once or spend each other's tries, a slow job keeps its lease, an outage spends no tries on waiting jobs (jobs running then are retried like a crash), one failing
job blocks no other, a dispatch in a rolled-back transaction is dropped, and web processes can only queue
(`runInProcess: false`) while separate workers run under another role.
