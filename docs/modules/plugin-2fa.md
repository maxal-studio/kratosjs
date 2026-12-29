# plugin-2fa — `@maxal_studio/kratosjs-plugin-2fa`

Repo: `/Users/dajanvulaj/Sites/kratosjs-plugin-2fa` (its own git repo, a sibling of this one). Version 5.0.2 (committed locally, not published; npm has 5.0.1). All paths below are relative to that repo unless they start with `src/` of core (`nodejs-kratosjs/src/...`).

## Purpose

TOTP (Google Authenticator) two-factor auth for a KratosJs panel, built only on core's public auth-extension surface: it registers three `AuthChallengeProvider`s, the `totp` confirm method (step-up), a self-service settings page, five authenticated JSON routes and an optional admin reset action. Core knows nothing about 2FA. The host `User` entity is not modified. Secrets live on a side entity keyed by `userId` (`src/TwoFactorPlugin.ts:162-169`).

## Location & layout

| Path                                                  | Role                                                                                                                                       |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/index.ts`                                        | Server barrel (exports listed below)                                                                                                       |
| `src/TwoFactorPlugin.ts`                              | The plugin: options, challenges, confirm method, routes, keys, `reset()`, `resetAction()`, `reencryptAll()`, events                        |
| `src/entities/UserTwoFactor.ts`                       | `createUserTwoFactorEntity(driver)` → `EntitySchema` `UserTwoFactor`                                                                       |
| `src/migrations/sql/*.ts`                             | Three SQL migrations (create table, `last_used_step`, recovery-code columns)                                                               |
| `src/secretBox.ts`                                    | AES-256-GCM `encryptSecret` / `decryptSecret` / `toKey` (`enc1:` format, AAD = `2fa:<userId>`)                                             |
| `src/totp.ts`                                         | otplib/qrcode wrappers: `generateSecret`, `verifyToken`, `matchStep`, `generateToken`, `buildOtpAuthUrl`, `buildQrDataUrl`                 |
| `src/recoveryCodes.ts`                                | 80-bit Crockford-base32 recovery codes; SHA-256 hashes only are stored                                                                     |
| `src/TwoFactorPage.ts` / `src/TwoFactorSetupBlock.ts` | Page `2fa` (nav group "Security", sort 100) with one `two-factor-setup` block                                                              |
| `src/client/index.ts`                                 | `definePluginClient` manifest: `authChallenges` `2fa-totp`, `2fa-enroll`, `2fa-recovery-codes`; block `two-factor-setup`                   |
| `src/client/*.tsx`                                    | React components for the challenges and the settings block                                                                                 |
| `src/lang/en.ts`, `src/lang/sq.ts`                    | Translations, namespace `2fa`                                                                                                              |
| `test/panel.ts`, `test/realFlow.test.ts`              | A real core `Panel` (SQLite memory, `MemoryAuthStore`) and the end-to-end tests; `test/fakeAuth.ts` is the unit tests' fake `panel.auth()` |

`package.json:23-25` declares `"kratosjs": { "client": "@maxal_studio/kratosjs-plugin-2fa/client" }` so `virtual:kratos-client` bundles the client automatically.

## Public API (`src/index.ts`)

- `TwoFactorPlugin` (class); types `TwoFactorPluginOptions`, `TwoFactorResetActionOptions`, `ReencryptResult`, `TwoFactorEventBase`, `TwoFactorOperation`
- `TWO_FACTOR_CHALLENGE_TYPE = "2fa-totp"`, `TWO_FACTOR_ENROLL_CHALLENGE_TYPE = "2fa-enroll"`, `TWO_FACTOR_RECOVERY_CODES_CHALLENGE_TYPE = "2fa-recovery-codes"`, `TWO_FACTOR_FACTOR = "totp"` (the confirm method and factor-budget name) (`src/TwoFactorPlugin.ts:52-61`)
- A `declare module "@maxal_studio/kratosjs"` augmentation of core's `AuthEventMap` with the `two_factor_*` events (`:82-102`)
- `TwoFactorPage`, `TwoFactorSetupBlock`
- `createUserTwoFactorEntity`, `IUserTwoFactor`
- Migrations: `Migration20260101000000CreateUserTwoFactor`, `Migration20261215000000AddLastUsedStep`, `Migration20261218000000AddRecoveryCodes`
- TOTP helpers from `src/totp.ts`
- `reset(userId, em = panel.getEm()): Promise<boolean>` (`:380`) — `nativeDelete` of the user's row; true when a row was removed. No sessions end, no event (use `resetAction` for that).
- `resetAction({ authorize, reason = true, name = 'reset-2fa', userSource? }): Action` (`:431`) — an admin row action (class `ResetTwoFactorAction` `:167`, whose `toJSON()` translates the label, heading, description and reason form when the table is served: an action made at module scope, before the plugin registered its translations, showed the bare keys). **Never on the actor's own row**: `visible` is false there and the handler answers 403 `own_two_factor` (one's own 2FA is turned off with a code on the 2FA page; a reset of one's own row would let a session made fresh by the password alone drop the second factor; E2 review). `visible` and the handler both call `authorize(actor, record)` (403 `not_allowed`), the handler calls `panel.auth().assertFreshAuth(req, '2fa.reset')`, needs a non-empty `formData.reason` (400 `reason_required`), then per record `reset()`, `panel.auth().revokeSessions({ users, id })` and emits `two_factor_reset`. Core 5.0 runs an action's inline `.action()` handler when the resource's static `actions()` has none of that name (W7; before, only `static actions()` handlers ran), so the README's `static actions() { return { [a.getName()]: a.getHandler()! } }` wiring is optional.
- `reencryptAll(em = panel.getEm().fork(), { batchSize = 200 }): Promise<{ checked, secrets, recoveryCodes, failed }>` (`:468`) — batched by `id`; re-wraps every secret and `pendingRecoveryCodes` that opened with a non-current key (or plaintext) through a conditional `nativeUpdate` on the old values. No CLI: an app runs it from a script after `panel.start(0)`.
- **There is no public `verify(userId, code)` method.** Code checking is private (`useCode`, `:746`); outside sign-in it is reached through `POST /auth/confirm` (method `totp`) and the settings routes.

## Challenges registered with core (`register()`, `src/TwoFactorPlugin.ts:114-256`)

Registration order is the order core evaluates them at login (core `AuthService.signIn` loops the challenges and stores the whole `pending` list **once**, at password time, on the pending session row; 5.0).

1. `2fa-totp` (`:240`): required when a row exists with `enabled === true`. `verify` accepts `{ code }`: a 6-digit TOTP (answers `true`), or a recovery code (`useCode(..., { recovery: true })`; emits `two_factor_recovery_code_used`; answers core's `ChallengeVerdict` `{ passed: true, confirms: 'recovery' }`, E3). `getChallengeData` returns `{ recovery: true }`: the client shows the recovery toggle only then (core's step-up dialog renders the same component without `data`).
2. `2fa-enroll` (`:274`, `ttlSeconds` 30 min): required when `options.required` says so and the user is not enabled. `getChallengeData` creates/keeps a pending secret and returns `{ secret, otpauthUrl, qrDataUrl }`. `verify` accepts `{ code }` (TOTP only), then sets `enabled`, stores recovery-code hashes and an encrypted copy in `pendingRecoveryCodes` via a conditional `nativeUpdate` on `enabled: false`.
3. `2fa-recovery-codes` (`:320`, 30 min): required when `pendingRecoveryCodes` is set, or when the user is about to enrol. Data `{ recoveryCodes }`; `verify` needs `{ acknowledged: true }` and clears `pendingRecoveryCodes`.

**Confirm method** (`:281`): `panel.registerConfirmMethod({ name: 'totp', challengeTypes: ['2fa-totp'], isAvailable, verify })`. `isAvailable` = an enabled row; `verify` = `useCode(..., { recovery: false })` — **recovery codes are refused for step-up**. Because `challengeTypes` lists `2fa-totp`, core counts that sign-in step on the same factor budget and stamps the session fresh for `totp` when it passes with an authenticator code. A sign-in with a recovery code is stamped `recovery` instead (the verdict above): `requireFreshAuth({ methods: ['totp'] })` answers 403 `fresh_auth_required` until the user confirms with a code (taken as recommended, owner to confirm; `test/followUps.test.ts`).

**Attempt budget** (Gamnoid #38): one per user per factor, core's `panel.auth().factors` (`factor:totp:<source>:<id>` on `store.counters`, `auth({ factorAttempts })`, default 10 / 15 min), shared by the `2fa-totp` sign-in step, `POST /auth/confirm` and the settings routes (`checkManageCode` `:820`: `factors.reserve()` → `useCode` → `succeeded` on a right code; a wrong code is already counted; no `release`: every reserved attempt is checked). The reservation is one atomic count before the check, so of parallel wrong codes at most `max` are checked (E3; before, `blocked` → `useCode` → `failed` let every parallel guess through). The fresh-auth check of disable and regenerate comes first: a request refused 403 spends no attempt. The `2fa-totp` sign-in step's `verify` does not count (core reserves the attempt before calling it), so a wrong code there counts once. The sign-in step also keeps core's per-challenge limit (`challengeAttempts`).

## Routes (all `adminRoute(panel)` = base path + ORM context + auth; `src/TwoFactorPlugin.ts:355-377`)

| Route                           | Handler                      | Behaviour                                                                                                             |
| ------------------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `GET /auth/2fa/status`          | `handleStatus` `:723`        | `{ enabled, required, recoveryCodesLeft? }`                                                                           |
| `POST /auth/2fa/setup`          | `handleSetup` `:839`         | 409 `already_enabled` while enabled; fresh auth `2fa.setup`; new pending secret → `{ secret, otpauthUrl, qrDataUrl }` |
| `POST /auth/2fa/enable`         | `handleEnable` `:875`        | `{ code }` TOTP only; → `{ enabled: true, recoveryCodes }` (no fresh check: setup gates it)                           |
| `POST /auth/2fa/disable`        | `handleDisable` `:919`       | fresh auth `2fa.disable`; `{ code }` TOTP **or** recovery code; removes the row → `{ disabled: true }`                |
| `POST /auth/2fa/recovery-codes` | `handleRecoveryCodes` `:961` | fresh auth `2fa.regenerate`; `{ code }` TOTP only; regenerates codes, clears pending ones                             |

Fresh auth is checked (`fresh()` `:549`, `assertFreshAuth(req, '<action>')`) **before** the code, so a refused request does not use up the code. JSON bodies only (core's 415 rule); the client sends `Content-Type: application/json` and core's `authenticatedFetch` shows the confirm dialog on `403 fresh_auth_required`.

Errors use `sendError(new HttpError(status, message, { code }))` with `legacyErrorField: true`, i.e. `{ message, code, requestId, error }`. Codes: `auth_required`, `code_required`, `run_setup`, `already_enabled`, `not_enabled`, `invalid_code`, `invalid_recovery_code`, `too_many_attempts` (429 with `retryAfter`), `fresh_auth_required` (core's).

## Auth events (Gamnoid #49)

Emitted through `panel.getAuthService().events.emit` (`emit()` helper; `who()` `:522` builds `{ guard, userSource, userId, actorId, factor: 'totp', ip }`): `two_factor_setup_started`, `two_factor_enabled` (`via: 'settings' | 'sign_in'`), `two_factor_disabled` (`with`), `two_factor_recovery_regenerated`, `two_factor_recovery_code_used` (`left`), `two_factor_failed` (`operation`, `reason: invalid_code | invalid_recovery_code | rate_limited`), `two_factor_reset` (`reason`, `sessionsRevoked`, `tokensRevoked`). Never a secret or a code. The logging plugin stores them (resource `auth`).

## Entity & migrations

`UserTwoFactor` (`src/entities/UserTwoFactor.ts:35-49`): `idProps(driver)`, `userId` string **unique**, `secret` string (`enc1:<iv>.<tag>.<ct>` base64url), `enabled` bool default false, `lastUsedStep` int nullable, `recoveryCodes` text nullable (JSON array of SHA-256 hex), `pendingRecoveryCodes` text nullable (encrypted JSON), `createdAt`.

Migrations are registered only when `panel.getDriverKind() === "sql"` (`src/TwoFactorPlugin.ts:121-127`); MongoDB relies on lazy collections. They are also exported for apps that run their own migrator. The two column migrations check `hasColumn` first so a half-failed MySQL run can be re-run (`Migration20261215000000AddLastUsedStep.ts:12`, `Migration20261218000000AddRecoveryCodes.ts:13-16`).

## Config (`TwoFactorPluginOptions`, `src/TwoFactorPlugin.ts:59-80`)

| Option                                                               | Default                                                                                                                                                        | Where resolved                                                                                              |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `issuer`                                                             | `'KratosJs'`                                                                                                                                                   | `:491-493`                                                                                                  |
| `encryptionKey` (Buffer of 32 bytes, or string ≥ 32 chars → SHA-256) | **required** unless `NODE_ENV` is `development`/`test` (then `panel.deriveKey('2fa-secrets')`); `register()` throws without it or on a short key (Gamnoid #14) | `register()` `:184`, `keys` `:575`, `src/secretBox.ts`                                                      |
| `previousEncryptionKeys`                                             | the derived 4.x key `panel.deriveKeys('2fa-secrets')` (warning at start when `encryptionKey` is set); `[]` turns it off                                        | `keys` `:575`; a secret opened with one is re-encrypted on use (`openSecret` `:618`) or by `reencryptAll()` |
| `required` (`boolean` or `(user) => boolean \| Promise<boolean>`)    | `false`                                                                                                                                                        | `isRequiredFor` `:268-272`                                                                                  |
| `recoveryCodes` (count)                                              | `10` (also used when the value is not a positive integer)                                                                                                      | `:332-335`                                                                                                  |

## Extension points

- Add a challenge UI: core matches the server `type` to the client `authChallenges` key (`src/client/index.ts:14-24`); keep both in sync.
- Support tooling: `plugin.resetAction({ authorize })` in the user resource's table (core 5.0 runs its inline handler; `actions()` wiring optional), or `plugin.reset(userId, em)` from your own code.
- Step-up for app routes: `requireFreshAuth(panel, { methods: ['totp'] })`.
- Shared limits across instances: they live in the auth store's counters (`auth({ store })`).

## Gotchas

- The 4.x default key depends on the auth secret. In 5.0 it is only a _previous_ key by default (and the current key in dev/test without `encryptionKey`); rotating the auth secret before `reencryptAll()` leaves those rows unreadable (`openSecret` logs and returns null; the user fails `2fa-totp` until `reset()`). `deriveKeys` gives one key per configured secret, so `auth({ secret: [new, old] })` keeps opening them.
- Keys are validated at `register()` and resolved lazily into a cache (`keyCache`, reset at `register()`).
- Plaintext secrets saved before 4.0 (no `enc1:` prefix) are accepted and re-encrypted on use (`src/secretBox.ts:44`).
- `pendingRecoveryCodes` opened with a previous key are **not** re-wrapped on use (`openCodes` `:639`, unlike `openSecret`); `reencryptAll()` re-wraps them.
- `2fa-enroll` returns the raw secret in `getChallengeData` (`:176`) although core's `AuthChallengeProvider` doc says "Never secrets" (core `src/auth/types.ts:174`). Intentional: it runs after the password, like the settings page.
- Single-use codes: `useCode` claims the TOTP time step with a conditional `nativeUpdate` on `lastUsedStep < step` (`:436-446`); recovery codes are claimed by a conditional update on the old JSON string (`:355-368`). Concurrent identical codes → one wins.
- `looksLikeRecoveryCode` (`src/recoveryCodes.ts:49-51`) decides TOTP vs recovery path; recovery codes are refused on enable/recovery-codes routes and in `2fa-enroll` (`recovery: false`).
- `reset()` defaults to `panel.getEm()`, the global EM (core `src/panel/OrmManager.ts:135-137`). Outside a request context MikroORM's global-context check may refuse it; pass a forked EM from scripts.
- Pending challenge list is decided at login, so enrolling mid-login does not add `2fa-totp` to the same login.
- `handleEnable` uses a TOTP code against the pending secret, so the same code can't be reused right after to disable (step already claimed).
- **Same-code retry after a TOTP step-up** (E2 review): the admin's confirm dialog answers a 403 `fresh_auth_required` with `POST /auth/confirm { method: 'totp' }`, which claims the code's time step, then sends the `/disable` or `/recovery-codes` request again with the same code. `useCode`'s `confirmedAt` (`:807`, only for disable and regenerate, the routes that check fresh auth first) accepts it when the session's own `confirmations.totp` stamp is in that code's time step (±1, at most 90 s old). Another session has no such stamp, so it can't reuse the code. **Only a stamp newer than `session.createdAt` counts** (5.0.1, Gamnoid E0 review): the sign-in's TOTP step stamps `totp` at `createdAt`, so before, the code that signed in disabled 2FA or replaced the recovery codes within 90 s (a stolen password plus one observed code). Core 5.1 stamps confirmations after `createdAt` even on the same millisecond. Test: `test/realFlow.test.ts`, "the code that signed in does not disable 2FA".
- A `GET /auth/me` between `login()` and `POST /auth/challenge` made the challenge answer 419 in `test/realFlow.test.ts`: core's test client took `/auth/me`'s signed-out flow token for the challenge. Fixed in core's `createTestClient` (W7); the server never changed the pending sign-in.

## Dependency on core

Peers: `@maxal_studio/kratosjs ^5.0.0`, `@maxal_studio/kratosjs-react ^5.0.0`, `@mikro-orm/core ^7.0.0`, `@mikro-orm/migrations ^7.1.5` (optional), `react ^19`. Deps: `otplib ^12`, `qrcode ^1.5`. `@mikro-orm/migrations` is optional and only its types are imported: the migrations extend `src/migrations/sql/SqlMigration.ts` (test: `test/optionalMigrations.test.ts`).
Core server imports: `Plugin, Panel, AuthUser, AuthHookContext, KratosRequest, KratosReply, adminRoute, Action, FormBuilder, Textarea, HttpError, TooManyRequestsError, sendError, getLogger, t, Page, Block, SerializedBlock, idProps, DriverKind, sqlDialect, sqlSchema`. Panel methods used: `registerTranslations, getDriverKind, registerEntities, registerMigrations, registerAuthChallenge, registerConfirmMethod, registerCustomBlock, registerPage, route, getEm, deriveKeys, auth(), getAuthService()` (`auth().factors`, `assertFreshAuth`, `revokeSessions`, `events`, `getPanelGuard`, `getGuard`).
Client imports from `@maxal_studio/kratosjs-react` (`AuthChallengeProps, Button, Card, Input, …, authenticatedFetch, useTranslation`) and `definePluginClient` from `/plugin`. `src/client/styles.test.ts` fails if a client `className` utility is missing from `@maxal_studio/kratosjs-react/styles.css` (the panel never scans plugin code).
Tests run against the **installed** core in `node_modules/@maxal_studio/kratosjs`, not this repo's `src/`: install core's packed tarballs with `npm install --no-save <core.tgz> <react.tgz>` (never `file:`).

## Build / test

From `package.json:26-31`:

```sh
cd /Users/dajanvulaj/Sites/kratosjs-plugin-2fa
npm run build        # rm -rf dist && tsc -p tsconfig.server.json && tsc -p tsconfig.client.json
npm test             # vitest run (src/**/*.test.ts(x) and test/**/*.test.ts)
npx vitest run test/realFlow.test.ts               # real Panel: sign-in, confirm, budget, fresh auth, events, 4.x keys, reset action
npx vitest run test/followUps.test.ts              # recovery-code sign-in is not a totp confirmation; parallel wrong codes (reserve)
npx vitest run test/e3Review.test.ts               # lost phone: recovery sign-in then disable with a recovery code; 403 fresh auth spends no attempt; one count per sign-in step
npx vitest run src/TwoFactorPlugin.test.ts          # one file
npx vitest run src/migrations/sql/migrations.test.ts # SQLite always; set TEST_POSTGRES_URL / TEST_MYSQL_URL for others
```

Client tests (`.tsx`) pick jsdom via a `@vitest-environment jsdom` comment (`vitest.config.ts:5`).
