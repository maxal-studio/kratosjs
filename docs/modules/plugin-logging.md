# plugin-logging — `@maxal_studio/kratosjs-plugin-logging`

Repo: `/Users/dajanvulaj/Sites/kratosjs-plugin-logging` (its own git repo, a sibling of this one). Version 5.2.0 (committed locally, not published; npm has 5.1.0). Paths are relative to that repo unless prefixed "core".

## Purpose

Audit log of panel operations and auth events written to a `Log` table/collection, plus a read-only `logs` resource to browse it. Server-only: no client bundle (`package.json` has no `kratosjs.client` field and no `./client` export). Works on MongoDB and SQL.

## Location & layout

| Path                                                                | Role                                                                                                                                    |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `src/index.ts`                                                      | Barrel                                                                                                                                  |
| `src/LoggingPlugin.ts`                                              | Plugin, options, hook wiring, auth-event subscription, retention, redaction/hashing, row writers                                        |
| `src/schema.ts`                                                     | `entities(driver)` and `migrations` (the ordered SQL migration list) for apps that run their own migrations                             |
| `src/entities/Log.ts`                                               | `createLogEntity(driver)` → `EntitySchema` `Log` (with its indexes)                                                                     |
| `src/LoggerResource.ts`                                             | Resource slug `logs` (`static readOnly = true`, tabs per operation, a **Sign-in** tab for `resource = 'auth'`)                          |
| `src/migrations/sql/Migration20250103000001CreateLogTable.ts`       | Creates `log` + 2 indexes (PG / SQLite / MySQL)                                                                                         |
| `src/migrations/sql/Migration20261215000001AddLogIp.ts`             | Adds `ip` (re-runnable: `hasColumn` check)                                                                                              |
| `src/migrations/sql/Migration20261221000001AddLogTimestampIndex.ts` | `log_timestamp_index` on `timestamp` (`create index if not exists`; MySQL checks `information_schema` first)                            |
| `src/lang/en.ts`, `src/lang/sq.ts`                                  | Namespace `logging`                                                                                                                     |
| `test/panel.ts`, `test/logging5.test.ts`                            | A real core `Panel` (SQLite memory, session + token guards) and the 5.0 tests; `test/reveal.test.ts` (skipped on a core without `mask`) |

## Public API (`src/index.ts`)

`LoggingPlugin`, `LoggingPluginOptions`, `LoggedOperation`, `LoggedError`, `RedactErrorContext`, `AUTH_EVENTS`, `redact`, `isSensitiveField`, `scrubSecrets`, `LoggerResource`, `createLogEntity`, `ILog`, `entities(driver = 'sql')`, `migrations`, and the three migration classes. The plugin still registers its migrations itself on SQL drivers (a class listed twice runs once, by name).

Instance methods: `prune({ olderThan?, batchSize? }): Promise<number>` (`src/LoggingPlugin.ts:346`), `stop()` (`:337`, clears the daily prune timer), `boot(em, panel)` (`:323`, called by core).

## What it hooks

- **Resource hooks** (`hookResources` `:367`) — every resource in `panel.getResources()` except `LoggerResource`, once each (a `hooked` set): at `register()` and again at `boot()`, so resources that plugins listed **after** this one register are logged too. Mapping (`createLoggingHooks` `:563`), each only if its operation is enabled: `create`→`afterCreate`, `update`→`afterUpdate`, `delete`→`afterDelete`, `list`→`afterList`, `listRelated`→`afterListRelated`, `findById`→`afterFindById`, `action`→`afterAction`, `error`→`onError`, `reveal`→`onReveal` (KratosJs 5.4 masked fields, not in the default operations). `logReveal` is the one writer that **rethrows**: core shows a masked value only after `onReveal` finished, so a row that can't be written means no value.
- **Media hooks** — only when `'media'` is enabled: `afterMediaUpload`, `afterMediaDelete`, `onMediaError` (`panel.registerMediaHooks`). Operations `media.upload` / `media.delete` / `media.error`.
- **Auth events** (Gamnoid #11; `subscribeAuthEvents` `:377`) — when `'auth'` is enabled (default), `panel.getAuthService().on(name, …)` for each of `options.authEvents ?? AUTH_EVENTS` (`:142`: core's `signed_in`, `sign_in_failed`, `signed_out`, `challenge_passed/failed`, `session_revoked`, `token_created/revoked`, `identity_linked/unlinked`, `fresh_auth_passed/failed`, `password_reset_*`, `email_change_requested`, `email_changed`, and the 2FA plugin's `two_factor_*`). Row (`logAuthEvent` `:392`): `resource: 'auth'`, `operation: 'auth.<event>'`, `userId` = `actorId ?? userId`, `recordId` = the subject user (or the token id), `ip`, `data` = the payload minus `ip`/`userId`/`actorId`, through `redactValue`, `tokenId` kept as is, numeric counts under a `tokens` name (`session_revoked`'s `tokens`, `two_factor_reset`'s `tokensRevoked`) kept as numbers (their names say "token", so `redactValue` made them `'[redacted]'`; any other sensitive name, a numeric PIN say, stays redacted; E2 review), plus `subjectId`/`actorId` when they differ. `sign_in_failed` adds `identifier`: HMAC-SHA256 (32 hex) of the trimmed, lower-cased `email`/`username`/`identifier` of the request body (`getRequestContext().request.body`; core's auth routes run inside the request context), key `panel.deriveKey('logging:identifier')` (`identifierHash` `:424`).

## Row contents

`write()` (`:584`) uses a **fork** of `panel.getEm()` and its own `flush`. Every writer catches and sends failures to `getLogger().error` — logging never fails the request.

Common columns (`common()`, `:598`): `resource` (slug), `recordId` (first id), `userId` (string), `ip` (only if it parses as IPv4/IPv6 and ≤ 64 chars, `storableIp`), `timestamp`.

| Operation          | `data` (default)                                                                             | Extra with `logRecordData: true`                                                                              |
| ------------------ | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| create / findById  | `{ ids }`                                                                                    | `records`                                                                                                     |
| update             | `{ ids, fields: Object.keys(changes) }`                                                      | `changes` (from/to)                                                                                           |
| delete             | `{ ids }`                                                                                    | — (never records)                                                                                             |
| list / listRelated | `{ count, params: listParams(params) }`                                                      | `records`                                                                                                     |
| action             | `{ action, ids }`                                                                            | `formData`, `result` (`actionResult` `:508`: `download` → `{ filename, contentType, bytes }`, never the body) |
| reveal             | `{ field, ids, formData? }` (never the value; `formData`: what `reveal.form` asked for, 5.2) | —                                                                                                             |
| error              | `{ operation, action? }` (the failed operation)                                              | `input` (else `{ ids }`)                                                                                      |

Values in `records`, `changes`, `formData`, `result`, `input` go through `redactValue` (`:451`) and `capped` (> 64 KB JSON → `'[truncated]'`, `MAX_VALUE_BYTES` `:242`).
`listParams` (`:481`): keeps `page`, `perPage`, `sort`, `sortDirection`, `searchFields`, `searchModes`, `skipCount`; `search` → `'[redacted]'`; `filters`/`queryBuilders` keep their names with `'[redacted]'` values; `scope` dropped. `redact: { params: false }` stores `redactValue(params)` instead.

`logError` (`:657`, Gamnoid #47): `operation: 'error'`, `error` = `errorDetails()` (`:532`): `{ name, code?, status? }`, plus `message`/`stack` (through `scrubSecrets`) when `logErrors` is `'full'` (default); `redactError(error, { resource, operation, userId })` replaces it (null → no details; a throw → code only); string values go through `scrubSecrets`. Media errors use the same.
Media rows: `recordId` = storage key; `data` = `{ filename, path, contentType, bucket, key, url, fieldName }`; no `ip`.

## Redaction and hashing

- `isSensitiveField(name)`: lower-cased, `-`/`_` stripped; sensitive if exactly `pass|hash|salt`, ends with `otp|pin|cvv|cvc|ssn|iban|jwt`, or contains any of `SENSITIVE_PARTS` (`password`, `secret`, `token`, `apikey`, `cookie`, `authorization`, `totp`, `recoverycode`, `cardnumber`, …).
- `redact(value)` (exported): deep copy, sensitive keys → `'[redacted]'`, `toJSON()` first, `Date` kept, > 8 levels → `'[truncated]'`. The plugin's own `redactValue` adds the panel's masked fields (`maskedFieldNames()`, from core's internal `panel.masking.rowNamesOf()`, → `'[redacted]'`, `hashFields` wins), `redact.fields` (→ `'[redacted]'`) and `hashFields` (→ `hmac:<16 hex>`, HMAC-SHA256 with `deriveKey('logging:hash-fields')`, strings trimmed and lower-cased; an update's `{ from, to }` hashes both; without an auth secret → `'[redacted]'`). Names are compared without case, `-` and `_`.
- `scrubSecrets(text)`: JWTs, `Bearer/Basic` creds, URL passwords, `kjs_…` personal access tokens, `key=value` pairs whose name is or **ends in** a secret word (`password|passwd|pwd|secret|token|api_key`, so `client_secret`, `id_token`, `refresh_token`, `accessToken`, `userPassword` too; plus `code`, `payload`), the same JSON keys with a string, object, array or scalar value (compound names: E2 review), and the duplicate value in Mongo/MySQL/PostgreSQL unique-constraint messages.

## Retention (Gamnoid #21)

`retentionDays` (positive number; validated in the constructor): `boot()` runs `prune()` once (not awaited; failures logged) and `setInterval(prune, 24h).unref()`. `prune()` deletes rows with `timestamp < now - days` in batches (`find` ids ordered by `timestamp`, `nativeDelete` by id; 1000 per batch). A batch that deletes nothing ends the run (another instance deleted those rows first, or ids that don't match): before, the same rows came back forever and ran the worker out of memory (E2 review). No option → nothing is pruned. The timer is per process: with several instances each prunes (idempotent).

## Log entity & migrations

Entity (`src/entities/Log.ts`): `idProps(driver)`, `resource`, `operation`, `recordId?`, `userId?`, `ip?`, `timestamp` Date (`onCreate`), `data`, `error`, `input` json nullable; **indexes** `log_timestamp_index (timestamp)`, `log_resource_timestamp_index (resource, timestamp)`, `log_operation_timestamp_index (operation, timestamp)` (Gamnoid #46), the same names as the migrations, so `updateSchema` and MongoDB get them and the schema diff after the migrations has no index change (tested in `migrations.test.ts`).
SQL table (`Migration20250103000001CreateLogTable.ts`): `operation varchar(50)`, json/jsonb columns, the two composite indexes. `ip` is `varchar(64)` / `text` on SQLite.

## The `logs` resource (`src/LoggerResource.ts`)

Slug `logs`, `static readOnly = true` plus `canCreate = canEdit = canDelete = false`. Form fields all `.readOnly()`. Table: resource, operation, status badge (Error when `error` non-null), error message, recordId, userId, ip, timestamp; `DateFilter('timestamp')`; default sort `timestamp desc`; tabs `auth` (Sign-in, `resource = 'auth'`), `error` (`isNotNullRule('error')`), `findById`, `list`, `listRelated`, `action`, `create`, `update`, `delete`, `media.upload`, `media.delete`. `LoggerResource.entity` is a **static** assigned in `register()`.

## Config (`LoggingPluginOptions`, `src/LoggingPlugin.ts:189`)

| Option          | Default                                                                                       | Notes                                                                           |
| --------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `operations`    | `['create','update','delete','action','error','media','auth']` (`DEFAULT_OPERATIONS`, `:236`) | Reads (`list`, `listRelated`, `findById`) are opt-in: one row per request       |
| `logRecordData` | `false` (strict `=== true`)                                                                   | Stores values (redacted, hashed, capped). Everyone who can open Logs reads them |
| `retentionDays` | none (keep everything)                                                                        | See Retention                                                                   |
| `redact`        | `{ fields: [], params: true }`                                                                | `fields`: always `'[redacted]'`; `params`: list search/filter values redacted   |
| `hashFields`    | `[]`                                                                                          | `hmac:<16 hex>`                                                                 |
| `logErrors`     | `'full'`                                                                                      | `'code-only'`: name, code, status                                               |
| `redactError`   | none                                                                                          | `(error, ctx) => LoggedError \| null`                                           |
| `authEvents`    | `AUTH_EVENTS`                                                                                 | Which auth events to log when `'auth'` is on                                    |

## Extension points

- Use `redact` / `scrubSecrets` / `isSensitiveField` in your own hooks.
- Restrict who sees `logs` with the permissions plugin (resource slug `logs`); the plugin itself does no access control.
- Other plugins' events: add their names to `authEvents` (any name core's emitter accepts).

## Gotchas

- Rows are personal data (user ids, IPs, user agents in media metadata, record values with `logRecordData`): the README says so; set `retentionDays`.
- The identifier hash reads the request body of the current request context: a `sign_in_failed` emitted outside a request (none in core today) has no `identifier`.
- `hashFields` and the identifier hash use keys derived from the auth secret: rotating the secret changes new hashes (old rows keep the old ones).
- Media rows have no `ip`; media errors are logged only when `'media'` is enabled.
- `LoggerResource.entity` is a module-level static: two panels in one process with different drivers would share the last one.
- `storableIp` drops an over-long or non-IP value (client-controlled with `trustProxy`) instead of failing the insert.
- No plugin stop hook in core: `stop()` must be called by the app (tests) to clear the prune timer; it is `unref`'d, so it never keeps the process alive.

## Dependency on core

Peers: `@maxal_studio/kratosjs ^5.0.0`, `@mikro-orm/core ^7.0.0`, `@mikro-orm/migrations ^7.0.0` (optional). No runtime deps. `@mikro-orm/migrations` is optional and only its types are imported: the migrations extend `src/migrations/sql/SqlMigration.ts` (test: `test/optionalMigrations.test.ts`).
Core imports: `Plugin, Panel, ResourceClass, HookContext, MediaHookContext, getLogger, getRequestContext, BaseResource, FormBuilder, TextInput, Textarea, TableBuilder, TextColumn, BadgeColumn, DateFilter, equalsRule, isNotNullRule, t, idProps, DriverKind, sqlDialect, sqlSchema`. Panel methods: `getDriverKind, registerTranslations, registerEntities, registerMigrations, registerResource, getResources, registerResourceHooks, registerMediaHooks, getEm, getAuthService, deriveKey`. Relies on `HookContext.ip` (from `req.ip` honouring `trustProxy`).
Tests use the installed core in `node_modules/@maxal_studio/kratosjs`, not this repo's `src/`: install core's packed tarball with `npm install --no-save <core.tgz>` (never `file:`).

## Build / test

```sh
cd /Users/dajanvulaj/Sites/kratosjs-plugin-logging
npm run build    # rm -rf dist && tsc -p tsconfig.server.json
npm test         # vitest run (src/**/*.test.ts and test/**/*.test.ts)
npx vitest run test/logging5.test.ts                  # real Panel: auth events, retention, redaction, errors, exports
npx vitest run src/migrations/sql/migrations.test.ts   # SQLite; TEST_POSTGRES_URL / TEST_MYSQL_URL for others
```
