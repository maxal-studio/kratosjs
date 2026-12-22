# KratosJs 5.0: plan for the Gamnoid issues and the guard-based auth redesign

Date: 2026-12-21. Status: **reviewed** (architecture review and security review, both on
2026-12-21; their findings are folded in below and listed in section 5).
Source: Gamnoid's `docs/vendor/kratosjs-issues.md` (read-only; maxal-studio/gamnoid). It held
**47** entries when this plan was written (the "48" counted the template heading inside its code block); the Gamnoid
session added #48 and #49 the same day, so it holds **49**. Each was checked
against this repo at `0b6e654` (4.0.0 + agent docs) and the plugin repos at their 4.0.0 heads.

The owner approved breaking changes as **5.0.0**, including replacing JWT with guards, on
2026-12-21 (relayed by the Gamnoid session): every fix and feature needs tests, the whole suite
must be green, and **every HTTP adapter must work** (Express, Fastify, Hapi, Koa, NestJS, plus
the in-memory test adapter), auth guards included. Nothing is pushed, tagged or published until
the owner has seen the result.

Module docs referenced below: `docs/modules/*.md` (see `docs/README.md` → Module map).

---

## 1. Verdicts, all 49 entries

Legend. **Verdict**: C = confirmed in code, P = partly (works in part / works as designed but
unsafe default or undocumented), M = missing feature (confirmed absent), D = docs/skill only.
**Sev**: H high (security or data exposure), M medium (wrong behaviour, a workaround exists),
L low (ergonomics). **Brk**: does the planned fix break 4.x apps? **Theme**: section 2.

| #   | Entry                                                              | Verdict and evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Sev                       | Brk                                                                                           | Theme                                                                                          |
| --- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 1   | Email-code (passwordless) sign-in                                  | M: providers are `EmailAuthProvider` and `GitHubAuthProvider` only (`src/auth/providers/`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | M                         | no (new)                                                                                      | G2                                                                                             |
| 2   | OAuth 2.0 authorization server with PKCE                           | M: core is an OAuth _client_ only (`AuthManager.ts:860-1025`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | M                         | no (new)                                                                                      | 5.1                                                                                            |
| 3   | Google provider; link by `sub`                                     | M (no Google provider) + P: GitHub hands `{id,email,…}` to the app's `findUser` and core links nothing (`GitHubAuthProvider.ts:139-167`); no identity table, no ID-token checks                                                                                                                                                                                                                                                                                                                                                                                                  | H                         | yes                                                                                           | G2                                                                                             |
| 4   | Stateless refresh, no rotation/reuse detection                     | C: refresh is signature-only + `sv` (`AuthManager.ts:516-536`); old refresh token stays valid after refresh and after plain logout                                                                                                                                                                                                                                                                                                                                                                                                                                               | H                         | yes                                                                                           | G1b                                                                                            |
| 5   | FormBlock submit returning a result with actions                   | C/D: no core route handles FormBlock's default `POST …/submit` (`FormBlockRenderer.tsx:96`); no validation; undocumented                                                                                                                                                                                                                                                                                                                                                                                                                                                         | L                         | no                                                                                            | C                                                                                              |
| 6   | Actions cannot return a file download                              | C: `ActionResponse` is `{redirect,success,message,data,refreshBadges}` (`src/panel/types.ts:12-19`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | M                         | no                                                                                            | C (inline bytes; signed-URL mode 5.1)                                                          |
| 7   | Per-record action visibility                                       | C: `Action` has no visible/disabled callback (`src/tablebuilder/table/actions/Action.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | M                         | no                                                                                            | C                                                                                              |
| 8   | Step-up re-auth (TOTP) for chosen actions                          | M: no "fresh auth" concept; plugin-2fa has no public verify (`TwoFactorPlugin.ts:423` private `useCode`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | H                         | no (new)                                                                                      | G2                                                                                             |
| 9   | Temporary reveal of a masked field                                 | M                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | L                         | no                                                                                            | 5.1 (needs masking in form, export, search, relations and logs first)                          |
| 10  | StatsWidget colour from the value                                  | C: `Widget.color(color: string)` (`src/widgets/Widget.ts:46`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | L                         | no                                                                                            | C                                                                                              |
| 11  | LoggingPlugin: sign-in and 2FA events                              | C: plugin registers resource/media hooks only (`kratosjs-plugin-logging/src/LoggingPlugin.ts`); core auth hooks exist (`registerAuthHook`) but the plugin does not use them                                                                                                                                                                                                                                                                                                                                                                                                      | M                         | no                                                                                            | E                                                                                              |
| 12  | CSV export per role and per table                                  | P: per table works: the plugin honours `table().exportable(false)` (`kratosjs-plugin-csv-export/src/CsvExportPlugin.ts:26`, applied after `table()` by `src/panel/applyGlobalConfiguration.ts:31`); per role there is no `export` permission: selected-row export goes through `authorizeRecordIds(…,'update')` (`CrudController.ts:721`)                                                                                                                                                                                                                                        | M                         | yes (new op)                                                                                  | B                                                                                              |
| 13  | Views: urlencoded `_csrf`; token not bound to a session            | C: `csrfProtection` reads `req.body._csrf` (`src/views/middleware.ts:75`); adapters disagree: Fastify parses JSON only (`FastifyAdapter.ts:134`, urlencoded → 415), Express `express.json` only (`ExpressAdapter.ts:177`, body undefined), Koa parses forms by default with bodyparser's 56 kB limit instead of the panel's (`KoaAdapter.ts:232` sets `jsonLimit` only), Hapi parses forms through subtext; the token is a readable double-submit cookie (`src/views/protocol.ts:30-36`); `views({csrf:false})` does not turn `csrfProtection` off (`views/middleware.ts:68-83`) | M                         | yes (token model; Koa/Hapi stop parsing forms on API routes)                                  | D, G                                                                                           |
| 14  | 2FA key derived from the JWT secret                                | C: `encryptionKey` defaults to `panel.deriveKey('2fa-secrets')` (`TwoFactorPlugin.ts:277-281`); missing key fails only at first use; pending recovery codes never re-encrypted                                                                                                                                                                                                                                                                                                                                                                                                   | H                         | yes                                                                                           | E                                                                                              |
| 15  | No background jobs                                                 | M                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | M                         | no (new)                                                                                      | 5.1                                                                                            |
| 16  | Account linking by verified email                                  | P: core passes the verified email to the app's `findUser`, which decides (`GitHubAuthProvider.ts:139-167`); the docs/skill show linking by email, with no subject identity and no warning                                                                                                                                                                                                                                                                                                                                                                                        | H                         | yes                                                                                           | G2                                                                                             |
| 17  | Exact-match search; lists that refuse without a search             | P: search is a substring `$like` and terms are escaped (`MikroOrmAdapter.ts:24,288`), but SQLite has no default LIKE escape character (a literal `%`/`_` still matches anything) and `$like` is case-sensitive on Postgres; MikroORM has no ESCAPE option, so the fix needs per-dialect raw fragments; no exact mode, no `requireSearch`, no global-search opt-out beyond empty `globallySearchableAttributes`                                                                                                                                                                   | M                         | no                                                                                            | B                                                                                              |
| 18  | 2FA reset has no admin action                                      | C: only `plugin.reset(userId)` (`TwoFactorPlugin.ts:263`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | M                         | no                                                                                            | E                                                                                              |
| 19  | No IP allowlist                                                    | M                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | L                         | no                                                                                            | D                                                                                              |
| 20  | Views: no documented security headers                              | P: `panel.http({securityHeaders})` exists, defaults `X-Frame-Options: SAMEORIGIN`, CSP `frame-ancestors 'self'` (`src/http/securityHeaders.ts:39-41`); views pages get them only on framework responses; undocumented for views                                                                                                                                                                                                                                                                                                                                                  | M                         | yes (stricter default)                                                                        | D                                                                                              |
| 21  | LoggingPlugin: no retention, no redaction                          | C: no retention code; only `scrubSecrets`; list `params` (search text) stored even with `logRecordData:false`                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | M                         | no                                                                                            | E                                                                                              |
| 22  | Skill entity example uses `as any`                                 | C: `packages/kratosjs-skill/skill/kratosjs/references/entities.md:33,69`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | L                         | no                                                                                            | A                                                                                              |
| 23  | Native inserts skip `onCreate`                                     | P: core creates through `em.create` + flush (`MikroOrmAdapter.ts:185-187`), so KratosJs paths are fine; the CLI's `--id uuid` emits `onCreate` only (`packages/kratosjs-cli/src/…/ids.ts:26-31`), which breaks the app's own `em.insert`                                                                                                                                                                                                                                                                                                                                         | L                         | no                                                                                            | A                                                                                              |
| 24  | Read-only resources                                                | P: `canCreate/canEdit/canDelete` exist (`src/BaseResource.ts:127-141`), no single switch; bulk delete, row actions and DB errors (42501) not covered as one                                                                                                                                                                                                                                                                                                                                                                                                                      | L                         | no                                                                                            | B                                                                                              |
| 25  | Resource writes inside the app's transactions/locks                | M: create/update/delete always go to the adapter (`Resource.ts` → `MikroOrmAdapter.create/update/delete`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | M                         | no                                                                                            | B                                                                                              |
| 26  | Core index requires the optional S3 SDK                            | C: static `import … from '@aws-sdk/client-s3'` (`src/adapters/media/S3MediaAdapter.ts:3-10`), re-exported from `src/index.ts:156`; and `@aws-sdk/*` are listed in **both** `dependencies` (`^3.0.0`) and optional peers (`package.json`), so npm installs them but pnpm does not                                                                                                                                                                                                                                                                                                 | H (crash)                 | yes (S3 users add the two packages; `getClient()` becomes async, `S3MediaAdapter.ts:134,318`) | A                                                                                              |
| 27  | Access tokens outlive `revokeSessions`                             | C: `getCurrentUser` = signature check only (`AuthManager.ts:508-510`), `sv` checked on refresh only (`:525-528`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | H                         | yes                                                                                           | G1b                                                                                            |
| 28  | Default email sign-in ignores a lazy password                      | C: `em.findOne(...)` with no `populate` (`EmailAuthProvider.ts:52`); also lowercases the input but not the column                                                                                                                                                                                                                                                                                                                                                                                                                                                                | M                         | no                                                                                            | G1b (`password()`)                                                                             |
| 29  | PermissionsPlugin needs `role` on the serialized user              | C: the plugin registers no `extendUser`; core `defaultSerializeUser` has no role (`src/auth/serializeUser.ts:10-23`); `Panel.ts:2152` comment says the plugin adds it                                                                                                                                                                                                                                                                                                                                                                                                            | H (locks out)             | no                                                                                            | E                                                                                              |
| 30  | Permissions: fields/columns denied unless named                    | C/D: deny-by-default undocumented; `'readonly'`/`'editable'` shorthands undocumented and shown as hidden by the editor                                                                                                                                                                                                                                                                                                                                                                                                                                                           | M                         | no                                                                                            | E                                                                                              |
| 31  | Row actions need `update`                                          | C: `authorizeRecordIds(…, 'update')` for action records (`CrudController.ts:721-727`); `DataOperation` has no `action` (`src/panel/PanelHooks.ts:4`)                                                                                                                                                                                                                                                                                                                                                                                                                             | M                         | yes (dataFilter op)                                                                           | B                                                                                              |
| 32  | A resource without a form loses fields in `findById`               | C: `filterFields(formSchema, …)` runs before `afterFindById` (`Resource.ts:313-320`); `dataFilter` also sees trimmed records (`recordAccess.ts:81`)                                                                                                                                                                                                                                                                                                                                                                                                                              | M                         | yes (hook input)                                                                              | B                                                                                              |
| 33  | Logging and permissions do not export migrations                   | P: both plugins have SQL migrations and register them (`kratosjs-plugin-permissions/src/PermissionsPlugin.ts:197`, `kratosjs-plugin-logging/src/migrations/sql`), but do not export them (or their entities) from `index.ts`, and there is no migration factory for the `role` column on the app's user table                                                                                                                                                                                                                                                                    | M                         | no                                                                                            | E                                                                                              |
| 34  | Admin client production build needs vite in the app                | C: bundle looked up at `process.cwd()/dist/admin-client` (`src/http/adminSpa.ts:72`); `kratosAdminVite` needs the app's vite; `optimizeDeps.include` resolved from the app and shallow-merged with user options (`vite/index.mjs:102,112,114-125`). A prebuilt client cannot help apps with plugins (`virtual:kratos-client` composes plugin clients at build time), but core already depends on `vite` and `@vitejs/plugin-react`                                                                                                                                               | M                         | no                                                                                            | A                                                                                              |
| 35  | Views-only mount still registers the panel API and cookies         | C: framework routes and the SPA catch-all are always registered (`Panel.ts:2876-2901`, `src/http/pipeline.ts:207-351`); every view page carries the JSON payload script                                                                                                                                                                                                                                                                                                                                                                                                          | M                         | no (new mode)                                                                                 | D                                                                                              |
| 36  | Permissions editor save skips resource hooks                       | C: the save (`permissionsController.ts:144-188`) writes with `em.assign`+`flush`, trusts the body's role, creates unknown roles, and builds a redirect with the role unencoded                                                                                                                                                                                                                                                                                                                                                                                                   | H                         | no                                                                                            | E                                                                                              |
| 37  | `admin-roles` lets the super admin create/delete/rename roles      | C: slug re-derived on rename (`adminPermissionsHooks.ts:20-23,58-61`); `admin` slug hard-coded in places (`AdminPermissionsResource.ts:86,216`)                                                                                                                                                                                                                                                                                                                                                                                                                                  | M                         | no                                                                                            | E                                                                                              |
| 38  | Step-up verify has no attempt limit outside sign-in                | C: there is no public verify; Gamnoid calls the challenge's verify directly, which is unlimited outside the sign-in route                                                                                                                                                                                                                                                                                                                                                                                                                                                        | H                         | no                                                                                            | G2, E                                                                                          |
| 39  | `panel.use` does not reach the admin SPA; CSP only frame-ancestors | C: SPA shell and assets come from the adapter's static/not-found handlers; inline settings `<script>` with no nonce/hash and unescaped title/favicon/paths (`src/http/adminSpa.ts:250-292`)                                                                                                                                                                                                                                                                                                                                                                                      | H (XSS sink via title)    | yes (stricter default)                                                                        | D                                                                                              |
| 40  | An empty list in a filter drops the filter                         | C: `if (value.length > 0)` (`MikroOrmAdapter.ts:343`), `''`/`null`/`undefined` skipped (`:314`), empty ranges skipped (`:326-337`), `mergeWhere` skips an empty part (`:769`), unresolvable `->` filters dropped with a warning                                                                                                                                                                                                                                                                                                                                                  | H (fail-open)             | yes (empty array now matches nothing)                                                         | B                                                                                              |
| 41  | Permissions: widgets denied unless named, silently                 | C: `hasWidgetAccess` with no `widgets` → `200 {widgets:{}}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | M                         | no                                                                                            | E                                                                                              |
| 42  | No "record was read" hook                                          | M: no `onRead`; `beforeList` also runs for widgets "settle" and global search                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | M                         | no                                                                                            | B                                                                                              |
| 43  | SelectFilter options fixed at build                                | C: `options(Record<string,string>)` (`src/tablebuilder/table/filters/SelectFilter.ts:15`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | L                         | no                                                                                            | C                                                                                              |
| 44  | `findManyById` turns a hook refusal into "missing"                 | C: `try { findById } catch { return null }` (`Resource.ts:365-369`); the adapter's `findById` also returns null on any DB error (`MikroOrmAdapter.ts:202`)                                                                                                                                                                                                                                                                                                                                                                                                                       | M                         | no                                                                                            | B                                                                                              |
| 45  | Relation lists skip the related resource's list hooks              | C: `listRelated` runs `beforeListRelated`/`afterListRelated` only (`Resource.ts:449-457`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | H (scope bypass)          | yes (hooks now run)                                                                           | B                                                                                              |
| 46  | LoggingPlugin: no index on `log.timestamp`                         | C: indexes only in the SQL migration, not on the entity                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | L                         | no                                                                                            | E                                                                                              |
| 47  | LoggingPlugin: `logError` stores message and stack                 | C: `error.message` + stack through `scrubSecrets` only; error rows store the op name, not `error` (`LoggingPlugin.ts:295`)                                                                                                                                                                                                                                                                                                                                                                                                                                                       | M                         | no                                                                                            | E                                                                                              |
| 48  | A second panel in one process fails entity discovery               | to check in G1a: plugins build a fresh `EntitySchema` per `register`; MikroORM 7 keeps metadata process-wide (`EntitySchema.REGISTRY`, `MetadataStorage` on `globalThis`)                                                                                                                                                                                                                                                                                                                                                                                                        | M (no in-process restart) | no                                                                                            | G1a (`OrmManager`)                                                                             |
| 49  | No auth event for a 2FA enrolment or a failed challenge step       | C: `AuthManager.registerHook` has `onLoginSuccess`/`onLoginFailure(error, ctx)` only; the 2FA settings routes raise nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                      | M (audit gaps)            | no (5.0 events are new)                                                                       | G1b (events carry challenge type, user id, step), E2 (2FA settings routes emit `two_factor.*`) |

Counts: 39 confirmed (fully or in part, docs included), 8 missing features (#1, #2, #8, #9, #15,
#19, #25, #42), none "already fixed" or "not reproducible". Works as designed but unsafe: #16
(linking left to the app), #23 (core is fine; the CLI scaffold is not), #12 (per table works).
Deferred to 5.1 with reasons (section 2): #2, #9, #15 (Gamnoid has its own for each).

**Found while documenting (not Gamnoid entries, fixed in the same themes):** hooks registered
twice when two plugins hook one resource (`Panel.ts:2578-2587`, B); list `total` wrong after
`dataFilter` removes rows (`CrudController.ts:222-238`, B); actions check `canView` only and a
handler returning `undefined` gives 500 (`CrudController.ts:678,757`, C); `getLabel()` drops the
slug's last letter (`BaseResource.ts:253`, C); `visible(fn)`/`enabled(fn)` serialize a closure
over `condition` that never works (`CanBeHidden.ts:15-21`, `CanBeDisabled.ts:15-21`, C);
`required` dropped on update (`SchemaValidator.ts:450,465`, B); `NestAdapter.close()` closes a
Fastify instance Nest owns (`NestAdapter.ts:78-83`, D); NestJS does not run the shared HTTP
contract suite (D); framework routes open when `auth()` is not configured
(`src/http/pipeline.ts:157`, G1b); `logout {everywhere}` with an expired access token revokes
nothing (`AuthManager.ts:849`, G1b); `afterAuthenticate` changes lost across a challenge
(`AuthManager.ts:445`, G1b); `POST /auth/2fa/setup` needs no code while 2FA is off, so a stolen
session can enrol its own authenticator (plugin-2fa, E + G2).

---

## 2. Themes and order

At most two build agents run at once, each in its own git worktree (`.claude/worktrees/<branch>`,
node_modules linked so `@maxal_studio/*` resolve inside the worktree), each followed by an
adversarial review agent that fixes what it finds; then a local merge into `main`. Every fix has
a test that fails before it.

| Wave | Parallel work                                                                                                                                                                          | Why                                                                                        |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 0    | (main session) `src/auth/store/types.ts` with the `AuthStore` interface of section 3, committed to main                                                                                | lets G1a and G1b run in parallel on disjoint files                                         |
| 1    | **A** packaging ‖ **B** resources and data                                                                                                                                             | A unblocks Gamnoid's install; B is the fail-open security work                             |
| 2    | **C** actions, blocks, widgets ‖ **D** HTTP and admin security                                                                                                                         | C builds on B's controllers; D changes adapters and the shell before G touches credentials |
| 3    | **G1a** auth store (entities, migrations, Mongo, prune) ‖ **G1b** guards, password sign-in, challenges, CSRF, pipeline, test client, contract suite, React client on `MemoryAuthStore` | disjoint files; G1b is fully testable without a database                                   |
| 4    | **G2** sign-in methods and step-up ‖ **E1** plugin-permissions + plugin-csv-export                                                                                                     | permissions needs G1's user-source API (#29) and B's operations; separate repos            |
| 5    | **E2** plugin-2fa + plugin-logging + plugin-profile                                                                                                                                    | need G2's confirm API and auth events                                                      |
| 6    | (main session) compose CHANGELOG from fragments, migration guides, `version.mjs 5.0.0`, full suite on every adapter, Gamnoid migration doc                                             |                                                                                            |

Shared files: each theme writes its CHANGELOG lines to `changes/<theme>.md` (composed in wave 6)
instead of editing `CHANGELOG.md`, so parallel branches do not conflict. `docs/modules/*.md`
edits stay with the module's owner theme.

Sizes: S < 1 day of agent work, M 1–2, L 3+, XL split.

### Theme A: packaging and scaffolding (M; breaking for S3 users)

Issues: #26, #34, #22, #23. Owns: `src/adapters/media/S3MediaAdapter.ts`, `package.json`
(dependencies), `vite/`, `packages/kratosjs-cli/`, `packages/kratosjs-skill/references/entities.md`
and `cli.md`, `src/http/adminSpa.ts` (distDir). **Does not touch** `src/Panel.ts` except the
`adminClient({ distDir })` option block.

- **#26** Remove `@aws-sdk/*` from `dependencies` (optional peers only). `S3MediaAdapter` loads
  them with a cached `await import()` on first use, `import type` for types; `getClient()` becomes
  async (breaking, documented); a missing SDK rejects with a message naming both packages. Test:
  `test/optionalPeers.test.ts` imports `dist/index.js` in a child process whose loader makes
  `@aws-sdk/*` unresolvable: import succeeds, `upload()` rejects with that message (fails today).
- **#34** `panel.adminClient({ distDir })` (default stays `process.cwd()/dist/admin-client`), and a
  `kratosjs build-admin` CLI command (and `npx kratosjs-build-admin` bin in core) that builds the
  admin client with **core's own** vite and plugin-react, composing installed plugin clients
  exactly as `virtual:kratos-client` does; `kratosAdminVite` deep-merges `optimizeDeps.include`
  and resolves its ids from KratosJs's package directory. No prebuilt bundle (it cannot include
  plugin clients). Tests: build-admin in a temp app (sqlite example fixture) produces
  `dist/admin-client/index.html`; vite plugin keeps defaults when the user passes `include`.
- **#22** skill `references/entities.md`: typed `EntitySchema<Row>` examples without `as any`;
  the self-reference annotation documented. Test: a script test that no skill reference contains
  `as any` without a `// why:` comment.
- **#23** CLI `--id uuid` emits `defaultRaw` per driver (`gen_random_uuid()` pg, `(UUID())`
  mysql/mariadb, none for sqlite/mongo) as well as `onCreate`; `make resource --id uuid` on a Mongo
  app refuses like `new` does; skill notes that `em.insert`/`insertMany` skip `onCreate`. Tests in
  `packages/kratosjs-cli`.

### Theme B: resources and data, fail closed (L; breaking in behaviour)

Issues: #40, #44, #45, #32, #31, #12 (core part), #42, #17, #24, #25; plus the double hook merge,
the list total, `required` on update. Owns: `src/adapters/database/MikroOrmAdapter.ts`,
`src/Resource.ts`, `src/BaseResource.ts` (resource statics), `src/panel/{recordAccess,PanelHooks,
listQuery}.ts`, `src/panel/controllers/{CrudController,RelationController,SearchController}.ts`,
`src/tablebuilder/table/TableBuilder.ts` + text column search options,
`src/validators/SchemaValidator.ts`, `src/Panel.ts` (`registerResourceHooks` only), react table
(`needsSearch` state).

- **#40 Filters fail closed, by normalising at the edge.** (1) Client input is normalised where it
  is parsed (`listQuery.ts`, `CrudController.buildListParams`): empty strings, empty arrays and
  half-empty ranges from the **client** are removed **before any hook runs**, so hooks never see
  them. (2) After hooks, the adapter is strict: it skips only `undefined`; an empty array is
  `{ $in: [] }` (matches nothing), `null` is `IS NULL`, an empty range part is ignored but a range
  with both ends empty from a hook throws; `mergeWhere` no longer drops an empty part (it becomes
  "match nothing"); a `->` relation filter that cannot be resolved throws (500, logged). (3) A
  dedicated scoping channel: `ctx.scope` (a MikroORM `FilterQuery`) that hooks AND into every read
  of the operation (list, count, findById, findManyById, relation lists, search, export), that the
  client cannot address, documented as **the** way to scope rows. Tests: a `beforeList` that sets
  `filters.user = []` lists nothing; `filters.user ??= ids` with a client-sent `[]` still scopes;
  in-place `push`; unknown relation path → 500; `ctx.scope` applies to all seven reads.
- **#44** `findManyById` rethrows `HttpError`s (403/429 reach the client) and any error other than
  "not found"; the adapter's `findById` rethrows DB errors. Test: hook throws 429 → bulk action 429.
- **#45** `listRelated` runs the related resource's `beforeList`/`afterList` (and `ctx.scope`) with
  `ctx.operation = 'listRelated'`, then the relation hooks. Test: scoping applies to
  `/relations/:name/list`.
- **#32** Hooks and `dataFilter` see stored rows; the form/table field filter runs after them, just
  before the response. Breaking: hooks see more fields, never fewer.
- **#31 / #12** New `DataOperation`s `'action'` (with `ctx.action` = name) and `'export'`. Action
  records are authorized with `'action'`, exports with `'export'`. Breaking: exhaustive switches over
  `DataOperation` stop compiling; documented.
- **#42** `onRead({ operation: 'list'|'view'|'search'|'export'|'relation', records, user })`, once
  per request after rows are read, before they are sent; never for widget settle or action loading.
- **#17** `TextColumn.searchable({ mode: 'contains'|'exact'|'prefix' })` with per-dialect raw
  fragments: `LIKE ? ESCAPE '\'` (sqlite, mysql, mariadb), `ILIKE ? ESCAPE '\'` (postgres), regex
  with escaped input (mongo); `TableBuilder.requireSearch()` answers
  `{ data: [], total: 0, needsSearch: true }` until a search is given; resource
  `static globallySearchable = false` leaves it out of global search and relation pickers.
- **#24** `static readOnly = true`: no create/update/delete/bulk-delete routes, controls hidden,
  actions allowed; a DB permission error (pg 42501, mysql 1142) on a write maps to 403 `read_only`.
- **#25** `static handlers = { create?, update?, delete? }`: the controller calls the app's function
  (validated data, user, a forked `em` inside `em.transactional`) instead of the adapter write;
  hooks still run around it; documented with an advisory-lock example.
- Also: `registerResourceHooks` merges each call once; the list `total` stays the stored count and
  the response adds `totalIsApproximate: true` when `dataFilter` removed rows (scoping belongs in
  `ctx.scope`; `dataFilter` cannot be pushed into SQL); `required` kept on update for fields present
  in the payload.

Tests: `test/failClosedFilters.test.ts`, `test/scopeChannel.test.ts`, `test/findManyErrors.test.ts`,
`test/relationListHooks.test.ts`, `test/hooksSeeStoredRows.test.ts`, `test/dataOperations.test.ts`,
`test/onReadHook.test.ts`, `test/searchModes.test.ts` (sqlite + mongo), `test/readOnlyResource.test.ts`,
`test/resourceHandlers.test.ts`, `test/hookMergeOnce.test.ts`.

### Theme C: actions, blocks, widgets (L, non-breaking)

Issues: #5, #6 (inline), #7, #10, #43; plus actions' `canEdit`, `undefined` results, `getLabel`,
`visible(fn)`/`enabled(fn)`. Owns: `src/tablebuilder/table/{actions,filters}/`, `src/widgets/`,
`src/blocks/`, `src/panel/types.ts`, `src/panel/controllers/{PageController}.ts`, the action
execution part of `CrudController.ts` (after B is merged), **the new route entries in
`src/http/pipeline.ts`**, `src/formbuilder/concerns/{CanBeHidden,CanBeDisabled}.ts`,
`BaseResource.getLabel`, the react action runner, FormBlockRenderer, StatsWidget.

- **#6** `ActionResponse.download = { filename, contentType?, body: Buffer | string }` (≤ 10 MB,
  base64 in the JSON answer). Server: filename sanitized; content type from an allowlist (csv, json,
  txt, pdf, zip, png) else `application/octet-stream`. Client: decodes into a Blob **typed
  `application/octet-stream`** and saves through a temporary `<a download>`; never navigates to
  the blob URL (an HTML blob would run in the admin origin). The signed one-time `{ url }` mode is
  5.1 (it needs shared server state). Tests: server shape and sanitizing; client never sets a
  non-octet type.
- **#7** `Action.visible(({ record, user }) => boolean)` and `.disabled(…)`, evaluated on the
  server per row (`actionsState` per row in list answers) **and enforced** on execution (403).
- **#10** `Widget.color(string | (value, ctx) => string)`, resolved with the data.
- **#43** `SelectFilter.options(async ({ user, em }) => …)` and the same for action-form selects,
  resolved per request in the schema endpoint.
- **#5** `FormBlock.onSubmit(async ({ data, user, em }) => ({ message?, redirect?, blocks? }))`:
  core registers `POST <api>/pages/:page/blocks/:block/submit` (auth, CSRF, page access), validates
  with the block's form, and the client renders returned `blocks` (e.g. a `TableBlock` whose row
  actions run normally). Documented.
- Also: an action declaring `.writes()` needs `canEdit` (default stays `canView`, documented); a
  handler returning nothing answers `{ success: true }`; `getLabel` fixed; `visible(fn)` and
  `enabled(fn)` fixed.

### Theme D: HTTP, admin and views security (L; breaking defaults)

Issues: #13 (body part), #19, #20, #35, #39; plus Nest `close()`, Hapi preflight, Nest in the
contract suite, views caching. Owns: `src/http/{securityHeaders,adminSpa(shell),staticFiles,
bodyLimits,clientIp,types}.ts`, `src/http/testing/contractSuite.ts` (sections other than auth),
`packages/kratosjs-{express,fastify,hapi,koa,nestjs}/src`, react settings reader,
`src/views/ViewService.ts` (headers), `src/Panel.ts` (`viewsOnly`, `allowIps`, header options).
`viewsOnly` is a **filter over the route table** built in `pipeline.ts` (C owns new entries).

- **#13 bodies, made consistent and narrow.** The panel API and `/auth/*` accept JSON only (415
  `unsupported_media_type` otherwise) on **every** adapter — Koa and Hapi stop parsing forms there.
  `panel.route(…, { body: 'form' })` opts a route into `application/x-www-form-urlencoded`
  (flat key → string values, no nested objects, prototype-safe, the route's body limit). CSRF for
  those routes comes with G1b. Contract-suite tests on all adapters.
- **#39 / #20** Shell: settings in `<script type="application/json" id="kratos-settings">`
  (escaped JSON), read by the client; no inline executable script; title, favicon and paths
  escaped. Security headers on **every** response the panel serves — shell, static assets, 404s,
  API, views — applied by each adapter's static and not-found handlers too: `X-Frame-Options:
DENY`; CSP for API answers `default-src 'none'; frame-ancestors 'none'`; for the shell and views
  `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:
blob: <media origins from the media adapters>; connect-src 'self'; frame-ancestors 'none';
base-uri 'none'; form-action 'self'`; `Referrer-Policy: same-origin`; `X-Content-Type-Options:
nosniff`; `Cache-Control: no-store` on API answers and on views that carry `auth.user` or a CSRF
  token (with `Vary: Cookie`; today `private, no-cache`, `ViewService.ts:64-75`). Options:
  `securityHeaders.adminCsp(base) => string` and per-route overrides; a dev-mode exemption for
  Vite HMR (inline + ws) when `NODE_ENV=development`. Documented: `panel.use` reaches API and
  `panel.route` answers only; OAuth sign-in starts with a GET link (`form-action 'self'`).
- **#35** `Panel.make('web').viewsOnly()`: views, app routes and (when a guard for views exists)
  `/auth/*` only; no resource API, no SPA, no catch-all. `printRoutes()` test. (`hydrate: false`
  is 5.1: Gamnoid does not mount KratosJs on its website.)
- **#19** `panel.http({ allowIps: [cidr…] })` on every route the panel serves (`/auth/*`, static,
  not-found included), checked on the resolved client IP; `start()` refuses `allowIps` together
  with `trustProxy: true` (left-most `X-Forwarded-For` is client-controlled, `clientIp.ts:27`) and
  requires a hop count or a trusted-proxy CIDR list. Docs recommend a proxy or VPN.
- Also: `NestAdapter.close()` leaves a Nest-owned server alone; Hapi answers CORS preflight;
  `packages/kratosjs-nestjs` runs the shared contract suite (Express and Fastify platforms).

### Theme E: plugins (separate repos; E1 in wave 4, E2 in wave 5)

Each plugin becomes 5.0.0, `peerDependencies` on `@maxal_studio/kratosjs` **and**
`@maxal_studio/kratosjs-react` `^5.0.0`. During development, test against this repo's build by
`npm pack` of core and react and `npm install --no-save <tgz>` in the plugin (never `file:`: it
symlinks core and gives two copies of `@mikro-orm/core`); never commit the tarballs or lockfile
churn. `AuthChallengeProps` (react `auth/types.ts:90`) stays unchanged so 2fa's client components
keep working.

- **E1 plugin-permissions** (#29, #30, #33, #36, #37, #41): registers its own `extendUser` merge
  (`role` id) through G1's user-source API and warns at start when the serialized user has no role
  (fix the contrary comment at core `Panel.ts:2152`); documents deny-by-default for fields, columns
  and widgets; accepts and documents `'all' | 'readonly' | 'editable'`, shown correctly by the
  editor; the editor save goes through the `admin-roles` resource update (hooks run), refuses
  unknown roles, encodes the role in redirects, requires fresh auth (G2) when configured;
  `fixedRoles: true` (no create, delete, rename) and slugs never change after create; a role still
  referenced by users cannot be deleted; super admin by id everywhere (no `admin` literal at
  `AdminPermissionsResource.ts:86,216`); widget denial answers 403 `widget_denied`; grants for the
  `action` and `export` operations; exports `entities`, `migrations` and a `roleColumnMigration`
  factory for the app's user table.
- **E1 plugin-csv-export** (#12): requires the `export` grant; tests for `exportable(false)`.
- **E2 plugin-2fa** (#14, #18, #38): `encryptionKey` required unless `NODE_ENV` is `development`
  or `test`, refused at `register()`. Because core's `deriveKey` stays byte-identical on the new
  `secret`, the plugin defaults `previousEncryptionKeys` to `[panel.deriveKey('2fa-secrets')]` with
  a warning, so 4.x data still decrypts; `plugin.reencryptAll()` (+ CLI) re-wraps every secret and
  pending recovery code. Registers a TOTP **confirm method** with core (G2): one attempt budget per
  user per factor shared by sign-in, confirm and the manage routes; codes go through `useCode`
  (replay-safe); recovery codes refused for step-up. `setup` requires fresh auth. Optional
  `resetAction({ reason: true })` on the user resource: super admin only, fresh auth, reason
  required, `revokeSessions`, auth event.
- **E2 plugin-logging** (#11, #21, #33, #46, #47): subscribes to core auth events (sign-in, failure
  with reason code and `HMAC(identifier)`, sign-out, challenge passed/failed, 2FA enrol/reset,
  fresh-auth, identity linked/unlinked, session revoked, token created/revoked — actor and subject
  separately, token ids only, never secrets); `retentionDays` with a batched prune at start and every
  24 h (in-process timer); `redact: { fields, params: true }`, `hashFields`; `logErrors: 'full' |
'code-only'` and `redactError(error, ctx)`; error rows use action `error`; `code`, `payload` and
  the `kjs_` prefix added to `scrubSecrets`; `Log` entity declares the `timestamp` index; exports
  `entities` and `migrations`; hooks attach to resources registered after the plugin too; log
  resource `readOnly` (B). IP and user agent documented as personal data.
- **E2 plugin-profile**: moves to the guard session API (password change rotates this session and
  ends the others and the user's tokens); lists the user's sessions and tokens with "sign out other
  sessions" and "revoke".

### Theme G: guard-based auth (XL, breaking) — see section 3 for the design

- **G1a** (L): #48 (a second `Panel` in one process: core and plugin entities must not collide in
  MikroORM's process-wide metadata; test: two panels started and stopped in one process), `src/auth/store/mikroOrm/` (entities per driver, per-dialect SQL migrations through
  `sqlDialect`, stable unique migration class names, Mongo collections with unique and TTL indexes
  always ensured), registration rules (below), `prune()` timer. Tests: `test/authStore.sqlite.test.ts`,
  `test/authStore.mongo.test.ts` (shared store contract from `src/auth/store/contract.ts`),
  `test/authStoreRegistration.test.ts`.
- **G1b** (XL): `src/auth/{guards,users,signin/password.ts,challenges,csrf}`, `MemoryAuthStore`,
  `Panel.auth()` and the 4.x shim, `src/http/{credentials,pipeline(auth steps),routeMiddleware,
crossSite,context,routeRateLimit}.ts`, `src/views/{middleware,csrf,ViewService(auth props),
pipeline}.ts`, `src/http/testing/{contractSuite(auth section),testClient}.ts`, adapters'
  `hasAuthCredentials` use, `packages/kratosjs-react/src/{auth,api}` (no refresh, CSRF header,
  401 → sign-in), CLI template and the three examples, removes `jsonwebtoken`. Tests:
  `test/guards.session.test.ts`, `test/guards.token.test.ts`, `test/authShim.test.ts`,
  `test/csrfSession.test.ts`, `test/challengesPending.test.ts`, contract auth section on all
  adapters, React auth tests rewritten.
- **G2** (L): `src/auth/signin/{emailCode,passwordReset,oauth/{github,google,pkce,jwks,flow}}.ts`,
  identities and linking, `/auth/confirm` and `requireFreshAuth`, React confirm dialog (reusing
  `AuthChallengeProps`). Tests: `test/emailCode.test.ts`, `test/passwordReset.test.ts`,
  `test/oauthGoogle.test.ts` (local JWKS and stub endpoints), `test/oauthGithub.test.ts`,
  `test/identityLinking.test.ts` (incl. link-CSRF), `test/freshAuth.test.ts`, contract tests for
  the confirm flow.

    5.1 follow-ups, each its own design: #2 OAuth authorization server (on the token guard and store),
    #15 background jobs, #9 masked reveal, #6 signed one-time download URLs, `hydrate: false` views,
    `oauth.generic`.

---

## 3. Guard-based auth design

### Why drop JWT

JWT access tokens cannot be revoked (#27), stateless refresh cannot detect reuse (#4), the token
carries a stale copy of the user and role, one secret derives every other key (#14), and challenge
state lives in a client-held token (so `afterAuthenticate` changes are lost). The 4.0 design chose
statelessness to survive restarts; this design keeps its state in the **database**, never in
process memory (an in-memory refresh-rotation store was removed in July 2026 for logging everyone
out on restart).

### Concepts (Laravel-Sanctum-like)

- **User sources** (`users`): where a kind of user lives — `entityUsers({ entity, fields,
canSignIn, serializeUser, extendUser, findById? })`. Several are allowed (`admins`, `players`).
  A user is always addressed as `(userSource, userId)`.
- **Guards**, each bound to one user source:
    - `sessionGuard({ users, cookie?, idle: '2h', absolute: '12h', sameSite })`: opaque 32-byte
      random session id (base64url) in an HttpOnly cookie, `__Host-` + `Secure` in production
      (`Secure` decided from the request protocol under `trustProxy`), `Path=/`. `SameSite=Strict`
      for the panel guard, `Lax` default for others. `__Host-` with a cookie `domain` is refused.
    - `tokenGuard({ users, prefix: 'kjs', maxLifetime: '90d' })`: personal access tokens
      `kjs_<random id>_<40 random base62>`, shown once, sent as `Authorization: Bearer`.
    - The **admin panel uses its own session guard by default** (`admin`, cookie
      `kratos_admin_session`). Apps add `web` (session, players) and `api` (tokens).
- **Sign-in methods**: `password()`, `emailCode({ send })`, `passwordReset({ send })`,
  `oauth.github()`, `oauth.google()`, and `defineSignInMethod()` for custom ones. A method declares
  the guards it signs into. **Every method runs the guard's challenges** (2FA); a method cannot
  opt out.
- **Challenges** as in 4.x (`registerAuthChallenge`, same `AuthChallengeProvider` contract), but the
  pending sign-in is a **pending session row** referenced by its own short-lived HttpOnly cookie;
  `afterAuthenticate` output is kept on the row.
- **Auth store** (`AuthStore`), MikroORM implementation by default, `MemoryAuthStore` for tests
  (refused at `start()` unless `NODE_ENV` is `development` or `test`).

### Store interface (`src/auth/store/types.ts`, committed in wave 0)

```ts
export type SessionStage = 'active' | 'pending' | 'flow'; // pending = challenge; flow = OAuth/link
export interface StoredSession {
	idHash: string; // HMAC(deriveKey('auth:sessions'), id)
	guard: string;
	userSource: string;
	userId: string | null; // null for an OAuth sign-in flow
	stage: SessionStage;
	createdAt: Date;
	lastSeenAt: Date;
	expiresAt: Date;
	absoluteExpiresAt: Date;
	confirmations: Record<string, number>; // method -> epoch ms of the last fresh-auth
	ip?: string;
	userAgent?: string;
	data: Record<string, unknown>; // pending challenges, afterAuthenticate output, flow state
}
export interface StoredToken {
	id: string; // random, public part of the token
	guard: string;
	userSource: string;
	userId: string;
	name: string;
	secretHash: string; // HMAC(deriveKey('auth:tokens'), secret)
	abilities: string[]; // default []
	createdAt: Date;
	lastUsedAt: Date | null;
	expiresAt: Date | null;
}
export interface StoredIdentity {
	userSource: string;
	provider: string;
	subject: string; // unique (userSource, provider, subject)
	userId: string;
	emailAtLink: string | null;
	createdAt: Date;
}
export type CodeResult = 'ok' | 'wrong' | 'expired' | 'locked' | 'missing';
export interface AuthStore {
	sessions: {
		create(s: StoredSession): Promise<void>;
		find(idHash: string): Promise<StoredSession | null>;
		touch(idHash: string, now: Date, expiresAt: Date): Promise<void>; // conditional: only if lastSeenAt < now - 60s
		update(idHash: string, patch: Partial<StoredSession>): Promise<void>;
		rotate(oldIdHash: string, next: StoredSession, graceMs: number): Promise<void>; // keeps absoluteExpiresAt, confirmations
		delete(idHash: string): Promise<void>;
		deleteForUser(
			userSource: string,
			userId: string,
			opts?: { guard?: string; exceptIdHash?: string },
		): Promise<number>;
		listForUser(userSource: string, userId: string): Promise<StoredSession[]>;
	};
	tokens: {
		create(t: StoredToken): Promise<void>;
		find(id: string): Promise<StoredToken | null>;
		touch(id: string, now: Date): Promise<void>; // conditional, at most once a minute
		delete(id: string): Promise<void>;
		deleteForUser(userSource: string, userId: string, opts?: { guard?: string }): Promise<number>;
		listForUser(userSource: string, userId: string): Promise<StoredToken[]>;
		countForUser(userSource: string, userId: string): Promise<number>;
	};
	identities: {
		find(userSource: string, provider: string, subject: string): Promise<StoredIdentity | null>;
		create(i: StoredIdentity): Promise<void>; // throws on duplicate
		listForUser(userSource: string, userId: string): Promise<StoredIdentity[]>;
		delete(userSource: string, provider: string, subject: string): Promise<void>;
		deleteForUser(userSource: string, userId: string): Promise<number>;
	};
	codes: {
		put(c: {
			purpose: string;
			keyHash: string;
			codeHash: string;
			expiresAt: Date;
			maxAttempts: number;
		}): Promise<void>; // replaces, keeps the cumulative failure count
		consume(purpose: string, keyHash: string, codeHash: string, now: Date): Promise<CodeResult>; // atomic
	};
	counters: RateLimitStore; // database-backed: auth-critical limits survive restarts and instances
	prune(now: Date): Promise<{ sessions: number; tokens: number; codes: number }>;
}
```

SQL tables `kratos_sessions` (PK `id_hash`; indexes `(user_source, user_id)`, `expires_at`),
`kratos_access_tokens` (PK `id`; index `(user_source, user_id)`), `kratos_identities` (unique
`(user_source, provider, subject)`; index `(user_source, user_id)`), `kratos_auth_codes` (unique
`(purpose, key_hash)`), `kratos_auth_counters` (PK `key`, `expires_at`). Mongo: same collections,
unique indexes and a TTL index on `expires_at`, ensured at start whatever `updateSchema` says.

### How core's tables reach the app's database (G1a)

- `panel.orm({ … })` built by KratosJs: core registers its auth entities like a plugin; its
  migrations are registered only when `@mikro-orm/migrations` resolves, otherwise start requires
  `updateSchema` and says so.
- `panel.orm(existingMikroOrm)`: core cannot add entities (`OrmManager.ts:72,186-201`); export
  `authEntities(driverKind)` and check `orm.getMetadata()` at start, failing with a clear message.
- Apps that run their own migrations (`migrate: false, updateSchema: false`, as Gamnoid does under
  a separate owner role): export `authMigrations` (per dialect) to include; start checks the tables
  and columns exist and **runs no DDL**.
- `prune()` at start and every 24 h, in batches of 5000.

### Request rules

- **Which credential wins.** An `Authorization` header present → only token guards are consulted,
  cookies are ignored, an invalid or revoked token is 401 (no cookie fallback). Otherwise the
  route's session guard cookie. `hasAuthCredentials` checks only the guards the route accepts.
- **The panel API accepts only `panelGuard`** (session) in 5.0. A token never reaches the admin
  API. App routes choose: `panel.route('post', '/api/scores', h, { guard: 'api', abilities:
['scores:write'] })`.
- **Per request**: find the session (by HMAC of the cookie), reject `pending`/`flow` rows, check
  `expiresAt` and `absoluteExpiresAt` against the store clock (5 s skew), load the user through its
  source, check `canSignIn`, serialize (`serializeUser` + `extendUser`) — `cacheMs` (default **0**;
  when set, caches session + serialized user per process and drops the entry on same-process
  logout or revoke; documented that other instances may lag by `cacheMs`) — then a conditional
  `touch`. `req.auth = { guard, userSource, user, session?, token?, can(ability) }`, and
  `req.authUser` stays as an alias of `req.auth.user`.
- **Tokens**: `canSignIn` checked on every request; abilities default `[]`; `*` only by explicit
  grant; `tokens.create` needs fresh auth, is rate limited, capped per user (default 20), may only
  grant abilities the creating user holds, and requires an expiry unless the guard allows none.
  Tokens never satisfy `requireFreshAuth`.
- **CSRF** for cookie sessions, on every unsafe request (panel API included): Origin /
  `Sec-Fetch-Site` check (`src/http/crossSite.ts`; requests with neither header are refused for
  cookie sessions) **and** a synchronizer token `HMAC(deriveKey('auth:csrf'), raw session id +
guard)` from `X-Kratos-CSRF` or a `_csrf` field on `{ body: 'form' }` routes. Login CSRF: the
  sign-in routes (`/auth/login`, `/auth/email-code`, `/auth/confirm`, OAuth start) run the Origin
  check whether or not a cookie is present and need a pre-session token bound to a flow cookie.
  `/auth/login` and `/auth/me` return `csrfToken`; it rotates with the session; the client
  re-fetches once on 419. `views({ csrf: false })` is honoured. No readable CSRF cookie.
- **Session lifecycle**: id rotates on sign-in, after a challenge, on privilege change
  (`rotateSession`) and on fresh auth; `rotate` keeps `absoluteExpiresAt` and `confirmations`;
  the old id stays valid for 10 s (parallel SPA requests). Pending rows have their own attempt
  count, never authenticate, and are promoted under a new id. Logout is POST + CSRF and deletes the
  session and its pending rows; `logout { everywhere: true }` deletes all the user's sessions in that
  source.
- **Revocation**: `panel.auth().revokeSessions({ users: 'admins', id }, { tokens: true })` deletes
  every session (all guards of that source) and, by default, every token. Deleting a user through
  its resource (or `panel.auth().forgetUser(…)` for app deletes) removes sessions, tokens and
  identities in one transaction (ids can be reused on sqlite/mysql).
- **Keys and rotation**: `auth({ secret })` accepts `[current, ...previous]`. `deriveKey(purpose)`
  is byte-identical to 4.x for the current secret (so existing derived keys, e.g. 2FA's, still
  match). HMAC verification of session ids, token secrets, CSRF and signed media URLs tries the
  previous secrets too. Peppered hashes mean a database write alone cannot mint a session.
- **Passwords**: bcrypt cost 12, rehash on sign-in when the stored cost is lower, input over 72
  bytes refused, dummy-hash verify for unknown users; the password field is populated even when
  `lazy: true` (#28) and the email compared case-insensitively.
- **Auth-critical counters** (password, TOTP, codes, confirm, token creation) live in
  `store.counters` (database), so a memory rate-limit store or a Redis outage never multiplies or
  disables them; general route limits stay in `panel.http({ rateLimitStore })`.

### Sign-in methods and step-up (G2)

- **#1 `emailCode({ send, length: 6, ttl: '10m' })`**: code `HMAC`-hashed in `kratos_auth_codes`
  keyed by `HMAC(NFKC-lowercased address)`, consumed atomically; 5 tries per code and a cumulative
  cap (10 failures per address per day, 50 per IP) that a new code does not reset; send caps per
  address and per IP; the same answer and timing for known and unknown addresses (mail sent after
  the response); then the guard's challenges.
- **`passwordReset({ send })`**: single-use token, ttl ≤ 30 min, same answer for unknown
  addresses, revokes every session and token on success, never signs in past 2FA, notifies the
  account. Email change confirms on the new address and notifies the old one.
- **#3 / #16 OAuth and linking.** Sign-in finds `(userSource, provider, subject)` only. An unknown
  subject follows `link`: `'never'` (default; `onNewIdentity` creates a user or refuses), or
  `'verifiedEmail'`, allowed only for OIDC providers with `email_verified === true` (refused for
  GitHub), never for the panel guard's users, super admins or users with 2FA unless
  `allowPrivileged: true`. **Linking an identity to an existing account is its own flow**:
  `POST /auth/identities/:provider/link` (session + CSRF + fresh auth) creates a `flow` row holding
  state, nonce, the PKCE verifier, the intent `link` and the initiating session's id hash; the
  callback refuses a link whose flow session differs from the current cookie, and a sign-in-intent
  callback never links because a session happens to exist (prevents link-CSRF account takeover).
  A link notifies the account and emits `identity.linked`.
- **OAuth/OIDC details**: PKCE S256, `state`, `nonce`, flow state server-side; state bound to the
  provider name; Google ID token pinned to RS256 (reject `none`/`HS*`), key by `kid` from the JWKS
  (honour `Cache-Control`, refetch on an unknown `kid` at most once a minute), `iss` ∈
  {`https://accounts.google.com`, `accounts.google.com`}, `aud` = client id, `azp` checked when
  `aud` has several values, `exp`/`iat` with 60 s skew, `email_verified`; RFC 9207 `iss` response
  parameter checked when present; GitHub links by numeric id and uses PKCE. Callback failures
  redirect to the sign-in page with an error code (not JSON); redirect targets limited to
  `oauthRedirectOrigins` and same-origin paths.
- **#8 / #38 step-up**: `requireFreshAuth({ within: '5m', methods: ['totp'] })` on routes and
  actions; answers 403 `fresh_auth_required` with the allowed methods; a TOTP requirement for a user
  without 2FA answers `enrolment_required` (never passes); `POST /auth/confirm { method, payload }`
  verifies a password or a registered confirm method, one budget per user per factor
  (`factor:<method>:<source>:<id>`) shared with sign-in and the 2FA manage routes; stamps
  `confirmations[method]` and rotates the session. OAuth-only users confirm by re-authenticating
  with the provider (`prompt=login`, `max_age=0`, checking `auth_time`) or by an email code.
  Default fresh-auth list (overridable): token creation, identity link/unlink, password and email
  change, 2FA setup/disable/regenerate, permissions save, another user's 2FA reset.

### Every HTTP adapter

Guards live in core; adapters move headers and cookies. The contract suite
(`src/http/testing/contractSuite.ts`) gets an **auth section** with a real `Panel` fixture,
`MemoryAuthStore` and a DB-less `memoryUsers([...])` user source, both exported from
`@maxal_studio/kratosjs/testing` (adapter packages need no database). It runs on Express, Fastify,
Hapi, Koa, NestJS (Express and Fastify platforms) and the in-memory adapter: cookie flags; sign-in,
`/me`, logout; revocation effective on the next request; rotation on sign-in; CSRF required on
cookie writes (header, and `_csrf` on a form route), refused without Origin; bearer token with
abilities (403 missing ability, 401 revoked/expired, no cookie fallback); two session guards with
two user sources isolated (same user id in both); challenge flow; fresh-auth flow; OAuth callback
against a stub provider; JSON-only API (415). The test client gains automatic `X-Kratos-CSRF`,
`actingAs(user, { guard })`, `withToken(token)`, and a jar that keeps `Secure`/`__Host-` cookies
over http in tests.

### Migration path from 4.x, and the compatibility shim

The shim keeps real 4.x configs starting (every 4.x app passes `jwt`: CLI template, the three
examples, Arka):

| 4.x                                                                                                     | 5.0                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `auth({ jwt: { secret, accessTokenExpiry, refreshTokenExpiry, cookie } })`                              | `secret` taken from `jwt.secret` with a one-time warning; expiries ignored with a warning; `cookie` options mapped where they still apply |
| `userEntity`, `userFields`, `canSignIn`, `serializeUser`, `extendUser`, `getUserById`, `verifyPassword` | mapped onto `users.default = entityUsers(…)` (`getUserById` → `findById`)                                                                 |
| `providers: [new EmailAuthProvider(…)]`                                                                 | `password()`                                                                                                                              |
| `providers: [new GitHubAuthProvider({ findUser })]`                                                     | **throws** with a pointer to `oauth.github({ link, onNewIdentity })` (linking semantics change on purpose)                                |
| `loginAttempts`, `challengeAttempts`, `oauthRedirectOrigins`                                            | same names on `auth()`                                                                                                                    |
| `userFields.sessionVersion`                                                                             | **throws** (sessions are deleted instead; drop the column when ready)                                                                     |
| default guard                                                                                           | `guards.admin = sessionGuard({ users: 'default' })`, `panelGuard: 'admin'`                                                                |

Steps for apps: run the auth migrations (or `updateSchema`); everyone signs in once (old JWT
cookies are ignored and cleared on the first response); remove `sessionVersion`; move GitHub to
`oauth.github` (existing GitHub users: a documented SQL snippet inserts identities from GitHub ids
the app already stores); set 2FA's `encryptionKey` (the derived 4.x key keeps working as a previous
key; run `reencryptAll`); custom clients drop refresh handling and send `X-Kratos-CSRF`; API clients
that used the access JWT as a bearer switch to personal access tokens; custom adapters rerun the
contract suite.

### Breaking-change inventory (5.0)

- **Auth config**: `jwt.*` (shimmed), `providers` with `GitHubAuthProvider` (throws),
  `userFields.sessionVersion` (throws), `canSignIn` moves into the user source (shimmed).
- **Exports removed or changed** (`src/auth/index.ts`): `AuthProvider` (→ `defineSignInMethod`),
  `AuthManager` and `panel.getAuthManager()` (→ `panel.auth()` API object), `authMiddleware`,
  `optionalAuthMiddleware` (→ `requireAuth`/`optionalAuth` with a guard), `generateAccessToken`,
  `generateRefreshToken`, `verifyAccessToken`, `verifyRefreshToken`, `generateChallengeToken`,
  `verifyChallengeToken`, `getTokenExpiration` (removed; `parseDuration` kept), types `AuthTokens`,
  `JWTConfig`, `LoginResult` (changed), `AuthChallengeProvider` (kept), `hasSessionVersions`,
  `renewSession` (→ `rotateSession`), `ACCESS_TOKEN_COOKIE` (→ per-guard cookie names).
- **Views/CSRF exports**: `mintCsrfToken`, `verifyCsrfToken`, `csrfCookieName`, `getCsrfSecret`
  (→ session-bound token helpers).
- **HTTP**: `/auth/refresh` removed; login/challenge answer shapes (`csrfToken`, no `tokens`);
  Bearer JWT on the panel API removed; non-JSON bodies on the API → 415 (Koa, Hapi).
- **Test client**: `login()` keeps its signature but returns the session; new `actingAs`.
- **React**: `authApiClient` (no `refreshToken`), `AuthContext` (no refresh timer).
- **Other themes**: `@aws-sdk/*` no longer installed by core; `S3MediaAdapter.getClient()` async;
  `DataOperation` gains `action`/`export`; hooks see stored rows; empty filter arrays match nothing;
  relation lists run list hooks; `X-Frame-Options: DENY` and the shell CSP (iframe embeds and
  third-party images need `securityHeaders` options); `start()` refuses production without
  `auth()` unless `panel.auth(false)`.
- **Consumers to update in this repo**: CLI template `templates/app/src/panel.ts.tmpl`,
  `examples/{app,sql-app,nestjs-app}`, skill `references/{auth,getting-started,plugins}.md`,
  docs `docs/authentication/*`, `examples/docs/migration-v5.md` (new). Outside: Arka
  (`nodejs-arka/src/app.ts:302` uses `jwt`, `getUserById`, `serializeUser`, `providers`), Gamnoid.

### Impact on existing users

All apps: config through the shim (or the new form), one forced sign-in, five new tables. Apps
calling JWT helpers or `AuthManager` directly: rewrite against guards and the `panel.auth()` API.
Mobile/API clients on the access JWT: personal access tokens. Plugins: 2fa, profile, permissions,
logging, csv-export need their 5.0 versions. Cost: two indexed reads per authenticated request
(session, user) plus serialization, one conditional write a minute; `cacheMs` trades revocation
latency for fewer reads. Same-origin note: with the default `panelPath: '/'`, a public views site
and the admin share an origin and an XSS on a player page could call the admin API; the docs
recommend a separate host for the admin in production and `start()` warns when a non-panel
session guard serves views on the panel's host.

---

## 4. Status table

Composed 2026-12-22 on `main` at `1dd0af5` (every theme built and merged; plugins on their `v5` branches). "Where" is
the theme (section 2) or the plugin repo; core commits are this repo's, plugin commits their repo's `v5` branch.
Evidence names the line in `CHANGELOG.md` → 5.0.0 (or the plugin's own CHANGELOG 5.0.0) that carries the issue
number. Gamnoid's workaround removals: `docs/migration-for-gamnoid.md`.

Counts: **45 fixed**, **1 partly** (#35), **3 deferred to 5.1** (#2, #9, #15), 0 won't fix; every entry has a
status. "Fixed" means the entry's "Expected" is met; follow-ups found in review are listed under "5.1 candidates" in
section 5.

| #   | Entry (Gamnoid `docs/vendor/kratosjs-issues.md`)                                           | Status          | Version     | Where                                        | Evidence (CHANGELOG 5.0.0 line, commit, test)                                                                                                                                                                                                                                                                                                          |
| --- | ------------------------------------------------------------------------------------------ | --------------- | ----------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| 1   | Email-code (passwordless) sign-in provider                                                 | fixed           | 5.0.0       | G2                                           | Added `emailCode({ send })` and the code limits; core 0a9a157                                                                                                                                                                                                                                                                                          |
| 2   | OAuth 2.0 authorization server with PKCE                                                   | deferred to 5.1 | 5.1         | —                                            | plan section 2 (Gamnoid has its own); not in the CHANGELOG                                                                                                                                                                                                                                                                                             |
| 3   | Google provider: confirm it exists; link by `sub`, not by email                            | fixed           | 5.0.0       | G2, W6                                       | Action needed "GitHub sign-in is `oauth.github()`"; Added `oauth.github()`/`oauth.google()`, linked identities, Google confirm method, `redirectUri` warning; Security open redirect, OAuth timeouts; core 0a9a157, 5ed914e, b545749                                                                                                                   |
| 4   | Stateless refresh tokens; no rotation with reuse detection                                 | fixed           | 5.0.0       | G1b                                          | Action needed "Sign-in is session and token guards"; Security "A refresh token stayed valid…"; core 10a17d0                                                                                                                                                                                                                                            |
| 5   | FormBlock submit that returns a result with actions                                        | fixed           | 5.0.0       | C                                            | Added `FormBlock…onSubmit()`, `TableBlock.forResource()`; core 628d85d                                                                                                                                                                                                                                                                                 |
| 6   | Actions cannot return a file download                                                      | fixed           | 5.0.0       | C                                            | Added "Actions can return a file" (inline bytes; signed URLs are a 5.1 option, not needed for the entry); core 628d85d                                                                                                                                                                                                                                 |
| 7   | Per-record action visibility                                                               | fixed           | 5.0.0       | C, W6                                        | Added per-record action visibility; Action needed "Row and bulk actions need records"; core 628d85d, 58903eb, b545749                                                                                                                                                                                                                                  |
| 8   | Step-up re-authentication (TOTP) for chosen actions                                        | fixed           | 5.0.0       | G2, W6, plugin-2fa                           | Added step-up (`requireFreshAuth`, `POST /auth/confirm`), Google confirm method; 2fa CHANGELOG "The `totp` confirm method"; core 0a9a157, b545749; 2fa 897f79b                                                                                                                                                                                         |
| 9   | Temporary reveal of a masked field                                                         | deferred to 5.1 | 5.1         | —                                            | plan section 1/2 (needs masking everywhere first, security review M7); not in the CHANGELOG                                                                                                                                                                                                                                                            |
| 10  | StatsWidget colour cannot depend on the value                                              | fixed           | 5.0.0       | C                                            | Added `Widget.color()` function; core 628d85d                                                                                                                                                                                                                                                                                                          |
| 11  | LoggingPlugin: admin sign-in and 2FA events                                                | fixed           | 5.0.0       | plugin-logging (E2)                          | logging CHANGELOG "Auth events are logged by default"; logging 956dc2e                                                                                                                                                                                                                                                                                 |
| 12  | CSV export: limit per role and per table                                                   | fixed           | 5.0.0       | B, W6, plugin-csv-export, plugin-permissions | Action needed `DataOperation` `export`, "An export must name its export action", "`exportable(false)` is refused by core"; csv-export CHANGELOG Security; permissions "Exports need `export: true`"; core 712527b, b545749; csv 7abce15                                                                                                                |
| 13  | Views: plain HTML form posts and CSRF                                                      | fixed           | 5.0.0       | D, G1b                                       | Action needed "Panel routes take JSON only", "CSRF is bound to the session"; Added `{ body: 'form' }`; core 48f3897, 10a17d0                                                                                                                                                                                                                           |
| 14  | Two-factor plugin: encryption key defaults to one derived from the JWT secret              | fixed           | 5.0.0       | plugin-2fa (E2)                              | 2fa CHANGELOG "`encryptionKey` is required in production", `reencryptAll`; 2fa 897f79b                                                                                                                                                                                                                                                                 |
| 15  | No background jobs                                                                         | deferred to 5.1 | 5.1         | —                                            | plan section 2 (Gamnoid has its own worker); not in the CHANGELOG                                                                                                                                                                                                                                                                                      |
| 16  | Account linking by verified email (suspected security issue)                               | fixed           | 5.0.0       | G2, W6                                       | Added linked identities (`link: 'never'                                                                                                                                                                                                                                                                                                                | 'verifiedEmail'`); Security Google `verifiedEmail` authority; Fixed JWKS double fetch; core 0a9a157, 5ed914e, b545749 |
| 17  | Exact-match search, and lists that refuse to answer without one                            | fixed           | 5.0.0       | B                                            | Added search modes, `requireSearch()`, `globallySearchable`; Fixed SQLite/PostgreSQL search; core 712527b                                                                                                                                                                                                                                              |
| 18  | Two-factor reset has no admin action                                                       | fixed           | 5.0.0       | plugin-2fa (E2)                              | 2fa CHANGELOG `resetAction()`; 2fa 897f79b, 20f54ee                                                                                                                                                                                                                                                                                                    |
| 19  | No IP allowlist for the panel                                                              | fixed           | 5.0.0       | D                                            | Added `panel.http({ allowIps })`; core 48f3897                                                                                                                                                                                                                                                                                                         |
| 20  | Views: no documented security headers                                                      | fixed           | 5.0.0       | D                                            | Action needed "Stricter security headers by default", `no-store`; core 48f3897, 5b5e5a8                                                                                                                                                                                                                                                                |
| 21  | LoggingPlugin: no retention and no field redaction                                         | fixed           | 5.0.0       | plugin-logging (E2)                          | logging CHANGELOG `retentionDays`, `redact`/`hashFields`; logging 956dc2e                                                                                                                                                                                                                                                                              |
| 22  | Skill entity example uses `as any` on properties                                           | fixed           | 5.0.0       | A                                            | Fixed "The skill's entity examples…"; core 5d37d79                                                                                                                                                                                                                                                                                                     |
| 23  | Native inserts skip onCreate (uuid ids end up null)                                        | fixed           | 5.0.0       | A                                            | Added `--id uuid` database default; Fixed `make resource --id uuid` on MongoDB; core 5d37d79, 572792c (core inserts worked as designed)                                                                                                                                                                                                                |
| 24  | Read-only resources for append-only tables                                                 | fixed           | 5.0.0       | B                                            | Added `static readOnly`; core 712527b                                                                                                                                                                                                                                                                                                                  |
| 25  | Resource writes cannot take the services' transactions and locks                           | fixed           | 5.0.0       | B                                            | Added `static handlers`; core 712527b                                                                                                                                                                                                                                                                                                                  |
| 26  | Core index requires the optional S3 SDK                                                    | fixed           | 5.0.0       | A                                            | Action needed S3 lines; Fixed barrel import; `test/optionalPeers.test.ts`; core 5d37d79, 572792c                                                                                                                                                                                                                                                       |
| 27  | Access tokens outlive revokeSessions                                                       | fixed           | 5.0.0       | G1b                                          | Action needed "Sign-in is session and token guards"; Security "A refresh token stayed valid…"; core 10a17d0                                                                                                                                                                                                                                            |
| 28  | Default email sign-in ignores a lazy password                                              | fixed           | 5.0.0       | G1b                                          | Fixed "The default email sign-in failed for a `lazy` password column…"; core 10a17d0                                                                                                                                                                                                                                                                   |
| 29  | PermissionsPlugin needs `role` on the serialized user, and denies silently without it      | fixed           | 5.0.0       | plugin-permissions (E1), W6                  | permissions CHANGELOG Added "The signed-in user gets `role`"; core Fixed stale role comments; permissions fb5c29e; core b545749                                                                                                                                                                                                                        |
| 30  | PermissionsPlugin: fields and columns are denied unless named                              | fixed           | 5.0.0       | plugin-permissions (E1), W6                  | permissions CHANGELOG field levels; core Security global-search title; permissions fb5c29e; core b545749                                                                                                                                                                                                                                               |
| 31  | Row actions need `update` permission                                                       | fixed           | 5.0.0       | B, plugin-permissions (E1)                   | Action needed `DataOperation` adds `'action'`; permissions "Row and bulk actions need only `read` and the action"; core 712527b; permissions fb5c29e                                                                                                                                                                                                   |
| 32  | A resource without a form loses every field in findById and in action records              | fixed           | 5.0.0       | B                                            | Action needed "Hooks and `dataFilter` see stored rows"; Fixed relation create `localKey`; core 712527b                                                                                                                                                                                                                                                 |
| 33  | Logging and permissions plugins do not export their migrations                             | fixed           | 5.0.0       | plugin-permissions (E1), plugin-logging (E2) | permissions `entities`/`migrations`/`roleColumnMigration()`; logging `entities`/`migrations`; permissions fb5c29e; logging 956dc2e                                                                                                                                                                                                                     |
| 34  | The admin client's production build needs vite in the app                                  | fixed           | 5.0.0       | A                                            | Added `kratosjs build-admin`, `adminClient({ distDir })`, `kratosAdminVite({ root })`; Fixed `optimizeDeps.include`; core 5d37d79                                                                                                                                                                                                                      |
| 35  | Public website: routes and cookies registered with only views mounted                      | partly          | 5.0.0 + 5.1 | D, G1b                                       | Added `viewsOnly()`, `printRoutes()`; session-bound CSRF, no readable CSRF cookie (G1b); still open: no-hydration views (`hydrate: false`, 5.1); core 48f3897, 10a17d0                                                                                                                                                                                 |
| 36  | The permissions editor's save route skips resource hooks                                   | fixed           | 5.0.0       | plugin-permissions (E1, E2)                  | permissions Fixed editor save through the resource; Added fresh auth for the save; permissions fb5c29e, 5996fd2, 56ea55a                                                                                                                                                                                                                               |
| 37  | The `admin-roles` resource lets the super admin create, delete and rename roles            | fixed           | 5.0.0       | plugin-permissions (E1)                      | permissions `fixedRoles`, fixed slugs, role in use; permissions fb5c29e                                                                                                                                                                                                                                                                                |
| 38  | Step-up verify has no attempt limit outside sign-in                                        | fixed           | 5.0.0       | G2, W6, W7, plugin-2fa                       | Action needed "Wrong answers count per user and per factor", "A `ConfirmMethod` whose `verify` throws…"; Security parallel guesses (`test/factorBudgetRace.test.ts`), unknown email budget; 2fa "One attempt budget per user"; core 0a9a157, b545749, a869dce, 1dd0af5; 2fa 897f79b, b7e23a2 (settings routes reserve first), 0e45363; profile 3dcbff4 |
| 39  | `panel.use` does not reach the admin client, and the default CSP only sets frame-ancestors | fixed           | 5.0.0       | D                                            | Action needed "The admin shell carries its settings as JSON"; Security shell escaping; core 48f3897                                                                                                                                                                                                                                                    |
| 40  | An empty list in a filter drops the filter                                                 | fixed           | 5.0.0       | B                                            | Action needed "List filters fail closed"; Added `scope` hook, `ctx.scope`; Fixed `registerResourceHooks`; core 712527b, f435e62                                                                                                                                                                                                                        |
| 41  | PermissionsPlugin: resource widgets are denied unless named, silently                      | fixed           | 5.0.0       | plugin-permissions (E1), W6                  | permissions Fixed "Denied widgets…`403`"; core Action needed "Page widget blocks follow the access of their resource"; permissions fb5c29e; core b545749                                                                                                                                                                                               |
| 42  | No hook for "a record was read" (metering and auditing views)                              | fixed           | 5.0.0       | B                                            | Added `onRead`; core 712527b                                                                                                                                                                                                                                                                                                                           |
| 43  | SelectFilter options are fixed when the table is built                                     | fixed           | 5.0.0       | C                                            | Added per-request select options; core 628d85d, 58903eb                                                                                                                                                                                                                                                                                                |
| 44  | `findManyById` turns a find hook's refusal into "record missing"                           | fixed           | 5.0.0       | B                                            | Action needed "`Resource.findManyById` rethrows"; Fixed single-record read; core 712527b                                                                                                                                                                                                                                                               |
| 45  | A resource reached as a relation skips its list hooks                                      | fixed           | 5.0.0       | B                                            | Action needed "Relation lists run the list hooks"; core 712527b                                                                                                                                                                                                                                                                                        |
| 46  | LoggingPlugin: no index on `log.timestamp`                                                 | fixed           | 5.0.0       | plugin-logging (E2)                          | logging Action needed timestamp index migration; logging 956dc2e                                                                                                                                                                                                                                                                                       |
| 47  | LoggingPlugin: `logError` stores the error message and stack with no redaction hook        | fixed           | 5.0.0       | plugin-logging (E2)                          | logging "Error rows use the operation `error`", `logErrors`/`redactError`; logging 956dc2e                                                                                                                                                                                                                                                             |
| 48  | A second panel in one process fails entity discovery                                       | fixed           | 5.0.0       | G1a                                          | Fixed "A second `Panel` in one process…"; `test/secondPanelEntities.test.ts`; core bfe33af                                                                                                                                                                                                                                                             |
| 49  | Auth hooks carry no event for a two-factor enrolment, and no step for a failure            | fixed           | 5.0.0       | G1b, plugin-2fa (E2)                         | Added auth events; Fixed "No auth event for a failed challenge step…"; 2fa `two_factor_*` events; core 10a17d0; 2fa 897f79b                                                                                                                                                                                                                            |

## 5. Review record (2026-12-21)

Architecture review: blockers B1 (user source in rows), B2 (G1 untestable without password
sign-in → moved into G1b), B3 (how core's tables reach the database), B4 (contract suite needs
DB-less fixtures); should-fix S1–S12 (breaking inventory, a shim that covers real 4.x apps,
per-request cost, credential precedence, store details, test client, file overlaps → changelog
fragments and route-table ownership, simpler #40, sizes and G1 split, plugin coupling via npm pack,
CSP options, infeasible `total` fix); evidence corrections #13, #17, #26, #33, #34, #36; deferrals
#9, #6 URL mode, `oauth.generic`, backfill CLI, `hydrate: false`, #2, #15. All applied.

Security review: critical C1 (link-CSRF through `link: 'confirm'` → separate link flow), C2
(hook-set vs client-set marking fails open → normalise client input before hooks + `ctx.scope`);
high H1 user-source collisions, H2 urlencoded widens CSRF (→ opt-in form routes, JSON-only API,
synchronizer token on the API too), H3 guard selection and token scope, H4 split step-up budgets
and fail-open methods, H5 `allowIps` with `trustProxy: true`, H6 challenges for every method, H7
password reset, H8 `verifiedEmail` limits; medium M1–M13 (email-code brute force, peppered hashes
and secret rotation, session lifecycle, `cacheMs`, multi-instance counters, downloads, reveal,
same-origin XSS, views caching, login CSRF, OIDC details, 2FA re-encryption, user deletion); low
items (cookie flags, bcrypt limits, logging fields, session list UI, clock skew, CSP form-action,
views-only auth, role deletion). All applied; #9 reveal deferred with M7 as its requirements.

Decisions taken while building (owner's standing "go with the recommendations", 2026-12-21):

- Unlinking the last sign-in method is refused (409 last_sign_in_method; step-up still required); behaviour change,
  not breaking — taken as recommended, owner to confirm.
- A recovery-code sign-in no longer counts as a fresh TOTP confirmation (ChallengeVerdict confirms: 'recovery') —
  taken as recommended, owner to confirm.

Candidates for 5.1 (found while building or reviewing 5.0; none blocks an entry's "fixed"):

- #2 OAuth 2.0 authorization server with PKCE, #9 temporary reveal of a masked field, #15 background jobs.
- `codes.ts` address/IP failure counters are checked (`blocked`) and then counted (`failed`): a bounded overshoot under
  parallel guesses (the factor budget itself reserves first since W7).
- The MikroORM counter (`hits = hits + 1`, read back after) may refuse slightly early under a burst, never late.
- Page widget render functions are not scoped by `scope` hooks (widget blocks follow the resource's access since W6;
  filter per user or tenant inside the render function).
- GitHub has no re-login parameter, so it is not a confirm method: GitHub-only users need `emailCode()` for step-up.
- `migration:create --initial` fails once the app has booted (KratosJs's own migration is recorded); the order that
  works is documented.
- Actions that share a name (a header and a row action, or a row and a bulk one) share their conditions; nothing
  checks or warns that the sharing is meant.
- Global search leaves out only the columns the user's table hides before it builds titles: a `recordTitleAttribute`
  naming a field that is not a table column but that the user's form permissions hide is still shown.
- The profile plugin's client does not reload the other tabs after "Sign out other sessions" (a test needs a jsdom
  devDependency).
- When `rotateSession` loses a race (another request renewed the id first) it returns `null` but leaves the request's
  session handle on the old id without `rotatedAt`, so a `revokeOtherSessions(req)` right after can keep the old id
  alive for its grace. The profile plugin fails closed on a `null` rotation (ends every session); core could mark the
  handle rotated or re-read the row.
- No public "is this the request's session" helper: the profile plugin marks the current session in its list by
  sign-in time (`createdAt`).
- The "no hydration" mode (`hydrate: false`) for views: #35 is partly done in 5.0 (`viewsOnly()`, session-bound CSRF).
