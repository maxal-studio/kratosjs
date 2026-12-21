# plugin-logging — `@maxal_studio/kratosjs-plugin-logging`

Repo: `/Users/dajanvulaj/Sites/kratosjs-plugin-logging` (its own git repo, a sibling of this one). Version 4.0.0. Paths are relative to that repo unless prefixed "core".

## Purpose

Audit log of panel operations written to a `Log` table/collection, plus a read-only `logs` resource to browse it. Server-only: no client bundle (`package.json` has no `kratosjs.client` field and no `./client` export, `package.json:8-14`). Works on MongoDB and SQL (`src/LoggingPlugin.ts:145-149`).

## Location & layout

| Path                                                          | Role                                                                                                |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `src/index.ts`                                                | Barrel                                                                                              |
| `src/LoggingPlugin.ts`                                        | Plugin, options, hook wiring, redaction (`redact`, `isSensitiveField`, `scrubSecrets`), row writers |
| `src/entities/Log.ts`                                         | `createLogEntity(driver)` → `EntitySchema` `Log`                                                    |
| `src/LoggerResource.ts`                                       | Resource slug `logs` (read-only form/table, tabs per operation)                                     |
| `src/migrations/sql/Migration20250103000001CreateLogTable.ts` | Creates `log` + 2 indexes (PG / SQLite / MySQL)                                                     |
| `src/migrations/sql/Migration20261215000001AddLogIp.ts`       | Adds `ip` (re-runnable: `hasColumn` check)                                                          |
| `src/lang/en.ts`, `src/lang/sq.ts`                            | Namespace `logging`                                                                                 |

## Public API (`src/index.ts`)

`LoggingPlugin`, `LoggingPluginOptions`, `LoggedOperation`, `redact`, `isSensitiveField`, `scrubSecrets`, `LoggerResource`, `createLogEntity`, `ILog`.
The migration classes are **not** exported from the barrel; they are registered internally on SQL drivers only (`src/LoggingPlugin.ts:175-177`).

## What it hooks (`register()`, `src/LoggingPlugin.ts:166-197`)

- **Resource hooks** — for every resource already in `panel.getResources()` except `LoggerResource` (`:182-186`), via `panel.registerResourceHooks` (core merges with existing hooks, core `src/Panel.ts:2577-2590`). Mapping (`createLoggingHooks`, `:199-214`), each only if its operation is enabled:
    - `create`→`afterCreate`, `update`→`afterUpdate`, `delete`→`afterDelete`, `list`→`afterList`, `listRelated`→`afterListRelated`, `findById`→`afterFindById`, `action`→`afterAction`, `error`→`onError`.
- **Media hooks** — only when `'media'` is enabled: `afterMediaUpload`, `afterMediaDelete`, `onMediaError` via `panel.registerMediaHooks` (`:190-196`). Rows get operation `media.upload` / `media.delete` / `media.error`.
- **Auth hooks: none.** Logins, 2FA and logouts are not logged. Core 5.0 emits auth events (`panel.auth().on('signed_in' | 'sign_in_failed' | 'challenge_failed' | …)`, ids only; see `auth.md`) for the plugin to subscribe to (theme E).

## Row contents

`write()` (`:220-224`) uses a **fork** of `panel.getEm()` and its own `flush`, so it never flushes the request's pending changes. Every writer catches and sends failures to `getLogger().error` (`:266-268` etc.) — logging never fails the request.

Common columns (`common()`, `:234-243`): `resource` (slug), `recordId` (first id), `userId` (string), `ip` (only if it parses as IPv4/IPv6 and ≤ 64 chars, `storableIp` `:111-113`), `timestamp`.

| Operation          | `data` (default)                        | Extra with `logRecordData: true` |
| ------------------ | --------------------------------------- | -------------------------------- |
| create / findById  | `{ ids }`                               | `records` (redacted)             |
| update             | `{ ids, fields: Object.keys(changes) }` | `changes` (redacted from/to)     |
| delete             | `{ ids }`                               | — (never records)                |
| list / listRelated | `{ count, params: redact(params) }`     | `records` (redacted)             |
| action             | `{ action, ids }`                       | `formData`, `result` (redacted)  |

`logError` (`:290-306`): `operation: ctx.operation` (the failed operation, e.g. `create` — **not** `'error'`), `error: { name, message: scrubSecrets(message), stack: scrubSecrets(stack) }`, `input: logRecordData ? redact(ctx.input) : { ids }`.
Media rows (`:308-352`): `recordId` = storage key; `data` = `{ filename, path, contentType, bucket, key, url, fieldName }`; media errors add `error` like above.

## Redaction

- `isSensitiveField(name)` (`:72-79`): lower-cased, `-`/`_` stripped; sensitive if exactly `pass|hash|salt`, ends with `otp|pin|cvv|cvc|ssn|iban|jwt`, or contains any of `SENSITIVE_PARTS` (`password`, `secret`, `token`, `apikey`, `cookie`, `authorization`, `totp`, `recoverycode`, `cardnumber`, … `:16-45`).
- `redact(value)` (`:86-98`): deep copy with sensitive keys → `'[redacted]'`; calls `toJSON()` first; `Date` kept; deeper than 8 levels → `'[truncated]'` (`MAX_REDACT_DEPTH`, `:50`).
- `scrubSecrets(text)` (`:67-70`): regexes `SECRET_PATTERNS` (`:53-64`) for JWTs, `Bearer/Basic` creds, URL passwords, `key=value` and JSON `"password": "…"` pairs, and the duplicate value in Mongo/MySQL/PostgreSQL unique-constraint messages.

## Log entity & migrations

Entity (`src/entities/Log.ts:20-36`): `idProps(driver)`, `resource` string, `operation` string, `recordId?`, `userId?`, `ip?` strings, `timestamp` Date (`onCreate`), `data`, `error`, `input` json nullable. **No indexes declared on the entity.**
SQL table (`Migration20250103000001CreateLogTable.ts`): `operation varchar(50)`, json/jsonb columns, indexes `log_resource_timestamp_index (resource, timestamp)` and `log_operation_timestamp_index (operation, timestamp)` (`:25-26`, `:43-44`, `:58-59`). `ip` is `varchar(64)` / `text` on SQLite (`Migration20261215000001AddLogIp.ts:14-16`).

## The `logs` resource (`src/LoggerResource.ts`)

Slug `logs`, `canCreate = canEdit = canDelete = false` (`:20-22`) → read-only. Form fields are all `.readOnly()` (`:36-47`; `input` is not shown). Table: resource, operation, status badge (Error when `error` non-null), error message, recordId, userId, ip, timestamp; `DateFilter('timestamp')`; default sort `timestamp desc`; tabs `error` (`isNotNullRule('error')`), `findById`, `list`, `listRelated`, `action`, `create`, `update`, `delete`, `media.upload`, `media.delete` (`:77-138`). `LoggerResource.entity` is a **static** assigned in `register()` (`src/LoggingPlugin.ts:179`).

## Config (`LoggingPluginOptions`, `src/LoggingPlugin.ts:127-143`)

| Option          | Default                                                                                | Notes                                                                     |
| --------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `operations`    | `['create','update','delete','action','error','media']` (`DEFAULT_OPERATIONS`, `:143`) | Reads (`list`, `listRelated`, `findById`) are opt-in: one row per request |
| `logRecordData` | `false` (`:159`, strict `=== true`)                                                    | Stores values (redacted). Everyone who can open Logs reads them           |

**Retention: none.** There is no pruning, TTL or cleanup code in the plugin; old rows stay until the app deletes them.

## Extension points

- Use `redact` / `scrubSecrets` / `isSensitiveField` in your own hooks to keep secrets out of other logs.
- Restrict who sees `logs` with the permissions plugin (resource slug `logs`); the plugin itself does no access control.

## Gotchas

- **Only resources registered before the plugin are hooked** (`:182` iterates at `register()` time). Core calls plugins' `register()` in `panel.plugins([...])` order during `start()` (core `src/Panel.ts:1615-1634`): app resources are covered, but resources added by plugins listed **after** LoggingPlugin (e.g. PermissionsPlugin's `admin-roles`) are not logged. Put LoggingPlugin last.
- Error rows carry the failed operation name (`:295`), so a failed create appears both in the `error` tab and the `create` tab (badge "Error"). There is no `media.error` tab, but those rows show under `error`.
- Media rows have no `ip` (`logMedia` / `logMediaError` don't call `common()`, `:310-347`).
- Media errors are logged only when `'media'` is enabled, regardless of `'error'` (`:190`).
- No auth events are logged; the permissions plugin's `/permissions/save` writes directly with the EM (no resource hooks), so permission changes are not logged either.
- Entity declares no indexes and `ip` as a plain string: with `updateSchema`/schema generator (no migrations) or on MongoDB you get no indexes, and `ip` becomes `varchar(255)`.
- `LoggerResource.entity` is a module-level static (`:179`): two panels in one process with different drivers would share the last one.
- `storableIp` drops an over-long or non-IP value (client-controlled with `trustProxy`) instead of failing the insert (`:106-113`).

## Dependency on core

Peers (`package.json:30-39`): `@maxal_studio/kratosjs ^4.0.0`, `@mikro-orm/core ^7.0.0`, `@mikro-orm/migrations ^7.0.0` (optional). No runtime deps.
Core imports: `Plugin, Panel, ResourceClass, HookContext, MediaHookContext, getLogger, BaseResource, FormBuilder, TextInput, Textarea, TableBuilder, TextColumn, BadgeColumn, DateFilter, equalsRule, isNotNullRule, t, idProps, DriverKind, sqlDialect, sqlSchema`. Panel methods: `getDriverKind, registerTranslations, registerEntities, registerMigrations, registerResource, getResources, registerResourceHooks, registerMediaHooks, getEm`. Relies on `HookContext.ip` (core `src/resource/types.ts:262-263`, from `req.ip` honouring `trustProxy`).
Tests use the installed copy in `node_modules/@maxal_studio/kratosjs` (4.0.0), not this repo's `src/`.

## Build / test

From `package.json:19-23`:

```sh
cd /Users/dajanvulaj/Sites/kratosjs-plugin-logging
npm run build    # rm -rf dist && tsc -p tsconfig.server.json
npm test         # vitest run (src/**/*.test.ts)
npx vitest run src/LoggingPlugin.test.ts
npx vitest run src/migrations/sql/migrations.test.ts   # SQLite; TEST_POSTGRES_URL / TEST_MYSQL_URL for others
```
