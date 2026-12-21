# plugin-2fa — `@maxal_studio/kratosjs-plugin-2fa`

Repo: `/Users/dajanvulaj/Sites/kratosjs-plugin-2fa` (its own git repo, a sibling of this one). Version 4.0.0. All paths below are relative to that repo unless they start with `src/` of core (`nodejs-kratosjs/src/...`).

## Purpose

TOTP (Google Authenticator) two-factor auth for a KratosJs panel, built only on core's public auth-extension surface: it registers three `AuthChallengeProvider`s, a self-service settings page, and five authenticated JSON routes. Core knows nothing about 2FA. The host `User` entity is not modified. Secrets live on a side entity keyed by `userId` (`src/TwoFactorPlugin.ts:82-89`).

## Location & layout

| Path                                                  | Role                                                                                                                       |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `src/index.ts`                                        | Server barrel (exports listed below)                                                                                       |
| `src/TwoFactorPlugin.ts`                              | The plugin: options, challenge registration, routes, crypto/key handling, `reset()`                                        |
| `src/entities/UserTwoFactor.ts`                       | `createUserTwoFactorEntity(driver)` → `EntitySchema` `UserTwoFactor`                                                       |
| `src/migrations/sql/*.ts`                             | Three SQL migrations (create table, `last_used_step`, recovery-code columns)                                               |
| `src/secretBox.ts`                                    | AES-256-GCM `encryptSecret` / `decryptSecret` / `toKey` (`enc1:` format, AAD = `2fa:<userId>`)                             |
| `src/totp.ts`                                         | otplib/qrcode wrappers: `generateSecret`, `verifyToken`, `matchStep`, `generateToken`, `buildOtpAuthUrl`, `buildQrDataUrl` |
| `src/recoveryCodes.ts`                                | 80-bit Crockford-base32 recovery codes; SHA-256 hashes only are stored                                                     |
| `src/TwoFactorPage.ts` / `src/TwoFactorSetupBlock.ts` | Page `2fa` (nav group "Security", sort 100) with one `two-factor-setup` block                                              |
| `src/client/index.ts`                                 | `definePluginClient` manifest: `authChallenges` `2fa-totp`, `2fa-enroll`, `2fa-recovery-codes`; block `two-factor-setup`   |
| `src/client/*.tsx`                                    | React components for the challenges and the settings block                                                                 |
| `src/lang/en.ts`, `src/lang/sq.ts`                    | Translations, namespace `2fa`                                                                                              |

`package.json:23-25` declares `"kratosjs": { "client": "@maxal_studio/kratosjs-plugin-2fa/client" }` so `virtual:kratos-client` bundles the client automatically.

## Public API (`src/index.ts`)

- `TwoFactorPlugin` (class), `TwoFactorPluginOptions` (type)
- `TWO_FACTOR_CHALLENGE_TYPE = "2fa-totp"` (`src/TwoFactorPlugin.ts:51`), `TWO_FACTOR_ENROLL_CHALLENGE_TYPE = "2fa-enroll"` (`:53`). `TWO_FACTOR_RECOVERY_CODES_CHALLENGE_TYPE = "2fa-recovery-codes"` (`:55`) is **not** re-exported from the barrel.
- `TwoFactorPage`, `TwoFactorSetupBlock`
- `createUserTwoFactorEntity`, `IUserTwoFactor`
- Migrations: `Migration20260101000000CreateUserTwoFactor`, `Migration20261215000000AddLastUsedStep`, `Migration20261218000000AddRecoveryCodes`
- TOTP helpers from `src/totp.ts`
- Public instance method: `reset(userId, em = panel.getEm()): Promise<boolean>` (`src/TwoFactorPlugin.ts:263-266`) — `nativeDelete` of the user's row; true when a row was removed. For support when the user lost both authenticator and recovery codes.
- **There is no public `verify(userId, code)` method.** Code checking is private (`useCode`, `:423-447`) and reachable only through the login challenge or the HTTP routes.

## Challenges registered with core (`register()`, `src/TwoFactorPlugin.ts:114-256`)

Registration order is the order core evaluates them at login (core `AuthService.signIn` loops the challenges and stores the whole `pending` list **once**, at password time, on the pending session row; 5.0).

1. `2fa-totp` (`:130-153`): required when a row exists with `enabled === true`. `verify` accepts `{ code }`: a 6-digit TOTP, or a recovery code (`useCode(..., { recovery: true })`). `getChallengeData` returns `{}`.
2. `2fa-enroll` (`:158-199`, `ttlSeconds` 30 min, `:57`): required when `options.required` says so and the user is not enabled. `getChallengeData` creates/keeps a pending secret and returns `{ secret, otpauthUrl, qrDataUrl }`. `verify` accepts `{ code }` (TOTP only), then sets `enabled`, stores recovery-code hashes and an encrypted copy in `pendingRecoveryCodes` via a conditional `nativeUpdate` on `enabled: false`.
3. `2fa-recovery-codes` (`:203-227`, 30 min): required when `pendingRecoveryCodes` is set, or when the user is about to enrol. Data `{ recoveryCodes }`; `verify` needs `{ acknowledged: true }` and clears `pendingRecoveryCodes`.

**Rate limiting of login codes** is core's: `AuthService` builds a `ChallengeAttemptLimiter(options.challengeAttempts, () => store.counters)` and reserves before / records success after each `verify` (per pending row and per user). Core defaults: 5 failures per challenge token, 10 per user per 15 min (core `src/auth/ChallengeAttemptLimiter.ts:62-64`).

## Routes (all `adminRoute(panel)` = base path + ORM context + auth; `src/TwoFactorPlugin.ts:238-255`)

| Route                           | Handler                          | Behaviour                                                                                          |
| ------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------- |
| `GET /auth/2fa/status`          | `handleStatus` `:400-416`        | `{ enabled, required, recoveryCodesLeft? }`                                                        |
| `POST /auth/2fa/setup`          | `handleSetup` `:512-538`         | 409 `already_enabled` while enabled; else new pending secret → `{ secret, otpauthUrl, qrDataUrl }` |
| `POST /auth/2fa/enable`         | `handleEnable` `:544-582`        | `{ code }` TOTP only; → `{ enabled: true, recoveryCodes }` (plaintext codes shown once)            |
| `POST /auth/2fa/disable`        | `handleDisable` `:587-618`       | `{ code }` TOTP **or** recovery code; removes the row → `{ disabled: true }`                       |
| `POST /auth/2fa/recovery-codes` | `handleRecoveryCodes` `:624-650` | `{ code }` TOTP only; regenerates codes, clears pending ones                                       |

Errors use `sendError(new HttpError(status, message, { code }))` with `legacyErrorField: true` (`:43-48`), i.e. `{ message, code, requestId, error }`. Codes: `auth_required`, `code_required`, `run_setup`, `already_enabled`, `not_enabled`, `invalid_code`, `invalid_recovery_code`, `too_many_attempts` (429 with `retryAfter`, `:466-475`).

Enable/disable/recovery-codes go through `checkManageCode` (`:453-489`) using the plugin's own `ChallengeAttemptLimiter({ perUser: 5, windowSeconds: 900 }, () => panel.getRateLimitStore(), "2fa-manage")` (`:99-103`). Every attempt gets a random UUID token, so only the per-user limit matters; a success resets the user's count (core `ChallengeAttemptLimiter.ts:107-114`). Counts live in the panel's rate-limit store, so instances sharing `panel.http({ rateLimitStore })` share the limit.

## Entity & migrations

`UserTwoFactor` (`src/entities/UserTwoFactor.ts:35-49`): `idProps(driver)`, `userId` string **unique**, `secret` string (`enc1:<iv>.<tag>.<ct>` base64url), `enabled` bool default false, `lastUsedStep` int nullable, `recoveryCodes` text nullable (JSON array of SHA-256 hex), `pendingRecoveryCodes` text nullable (encrypted JSON), `createdAt`.

Migrations are registered only when `panel.getDriverKind() === "sql"` (`src/TwoFactorPlugin.ts:121-127`); MongoDB relies on lazy collections. They are also exported for apps that run their own migrator. The two column migrations check `hasColumn` first so a half-failed MySQL run can be re-run (`Migration20261215000000AddLastUsedStep.ts:12`, `Migration20261218000000AddRecoveryCodes.ts:13-16`).

## Config (`TwoFactorPluginOptions`, `src/TwoFactorPlugin.ts:59-80`)

| Option                                                               | Default                                                                                                                         | Where resolved                                                                                  |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `issuer`                                                             | `'KratosJs'`                                                                                                                    | `:491-493`                                                                                      |
| `encryptionKey` (Buffer of 32 bytes, or string ≥ 32 chars → SHA-256) | `panel.deriveKey('2fa-secrets')` = HMAC-SHA256 of the auth secret (`auth({ secret })`, 4.x `jwt.secret`; byte-identical in 5.0) | `:277-290`, `src/secretBox.ts:13-22`                                                            |
| `previousEncryptionKeys`                                             | `[]`                                                                                                                            | `:287`; a secret opened with one is re-encrypted with the current key (`openSecret` `:300-314`) |
| `required` (`boolean` or `(user) => boolean \| Promise<boolean>`)    | `false`                                                                                                                         | `isRequiredFor` `:268-272`                                                                      |
| `recoveryCodes` (count)                                              | `10` (also used when the value is not a positive integer)                                                                       | `:332-335`                                                                                      |

## Extension points

- Add a challenge UI: core matches the server `type` to the client `authChallenges` key (`src/client/index.ts:14-24`); keep both in sync.
- Support tooling: call `plugin.reset(userId, em)` from your own admin action/script after checking who asks.
- Shared limits across instances: configure the panel rate-limit store, not the plugin.

## Gotchas

- **Default key depends on the auth secret** (the current one: `deriveKey` uses `secret[0]`). Rotating the secret without having set `encryptionKey` makes every secret undecryptable; `openSecret` then logs a warning and returns null (`:300-307`), so those users fail the `2fa-totp` step (still required, since `isRequired` only checks `enabled`, `:132-135`) until `reset()`. To migrate off the derived key, pass `panel.deriveKey('2fa-secrets')` (a 32-byte Buffer) in `previousEncryptionKeys`.
- The key is resolved lazily on first use and cached (`:274-290`): a missing key/auth secret throws at the first enrol/verify, not at `register()`.
- Plaintext secrets saved before 4.0 (no `enc1:` prefix) are accepted and re-encrypted on use (`src/secretBox.ts:44`).
- `pendingRecoveryCodes` opened with a previous key are **not** re-wrapped (`openCodes` `:321-330`, unlike `openSecret`).
- `2fa-enroll` returns the raw secret in `getChallengeData` (`:176`) although core's `AuthChallengeProvider` doc says "Never secrets" (core `src/auth/types.ts:174`). Intentional: it runs after the password, like the settings page.
- Single-use codes: `useCode` claims the TOTP time step with a conditional `nativeUpdate` on `lastUsedStep < step` (`:436-446`); recovery codes are claimed by a conditional update on the old JSON string (`:355-368`). Concurrent identical codes → one wins.
- `looksLikeRecoveryCode` (`src/recoveryCodes.ts:49-51`) decides TOTP vs recovery path; recovery codes are refused on enable/recovery-codes routes and in `2fa-enroll` (`recovery: false`).
- `reset()` defaults to `panel.getEm()`, the global EM (core `src/panel/OrmManager.ts:135-137`). Outside a request context MikroORM's global-context check may refuse it; pass a forked EM from scripts.
- Pending challenge list is decided at login, so enrolling mid-login does not add `2fa-totp` to the same login (`:209-210` relies on this).
- `handleEnable` uses a TOTP code against the pending secret, so the same code can't be reused right after to disable (step already claimed) — tested in `src/TwoFactorPlugin.test.ts:140`.

## Dependency on core

Peers (`package.json:45-51`): `@maxal_studio/kratosjs ^4.0.0`, `@maxal_studio/kratosjs-react ^4.0.0`, `@mikro-orm/core ^7.0.0`, `@mikro-orm/migrations ^7.1.5` (optional), `react ^19`. Deps: `otplib ^12`, `qrcode ^1.5`.
Core server imports: `Plugin, Panel, AuthUser, AuthHookContext, KratosRequest, KratosReply, adminRoute, ChallengeAttemptLimiter, HttpError, TooManyRequestsError, sendError, getLogger, t, Page, Block, SerializedBlock, idProps, DriverKind, sqlDialect, sqlSchema`. Panel methods used: `registerTranslations, getDriverKind, registerEntities, registerMigrations, registerAuthChallenge, registerCustomBlock, registerPage, route, getEm, deriveKey, getRateLimitStore`.
Client imports from `@maxal_studio/kratosjs-react` (`AuthChallengeProps, Button, Card, Input, …, authenticatedFetch, useTranslation`) and `definePluginClient` from `/plugin`. `src/client/styles.test.ts` fails if a client `className` utility is missing from `@maxal_studio/kratosjs-react/styles.css` (the panel never scans plugin code).
Tests run against the **installed** core in `node_modules/@maxal_studio/kratosjs` (a copy, 4.0.0), not this repo's `src/`.

## Build / test

From `package.json:26-31`:

```sh
cd /Users/dajanvulaj/Sites/kratosjs-plugin-2fa
npm run build        # rm -rf dist && tsc -p tsconfig.server.json && tsc -p tsconfig.client.json
npm test             # vitest run (all of src/**/*.test.ts(x), vitest.config.ts)
npx vitest run src/TwoFactorPlugin.test.ts          # one file
npx vitest run src/migrations/sql/migrations.test.ts # SQLite always; set TEST_POSTGRES_URL / TEST_MYSQL_URL for others
```

Client tests (`.tsx`) pick jsdom via a `@vitest-environment jsdom` comment (`vitest.config.ts:5`).
