# Module: auth store (`src/auth/store/`)

## Purpose

Where the 5.0 guard-based auth keeps its state: sessions (active, pending challenge, OAuth
flow), personal access tokens, linked identities, one-time codes and auth-critical rate-limit
counters. The state lives in the **app's database** through MikroORM (SQL or MongoDB), never in
process memory, so a restart or a second instance signs nobody out. The interface is fixed in
`src/auth/store/types.ts` (design: `docs/plans/2026-12-21-issues-plan.md`, section 3). Guards,
`Panel.auth()` and `MemoryAuthStore` are built on it in G1b; this module is the store itself, its
tables, how they reach the database, and the shared contract suite.

## Files

- `src/auth/store/types.ts`: the `AuthStore` contract (`StoredSession`, `StoredToken`,
  `StoredIdentity`, `CodeResult`). Every user is `(userSource, userId)`.
- `src/auth/store/contract.ts`: `runAuthStoreContract(name, makeStore, { describe, it, expect },
options?)`, the store-agnostic test suite (no vitest import: it ships compiled to CommonJS).
- `src/auth/store/mikroOrm/schema.ts`: `AUTH_TABLES`, the one description of the five tables
  that the entities, the migrations and the MongoDB indexes are built from; `authEntities(kind)`.
- `src/auth/store/mikroOrm/migrations.ts`: `authMigrations(dialect?)`, `createTableSql()`,
  `AUTH_MIGRATION_NAME`, and `KratosSqlMigration`, a base class with the members MikroORM's
  migration runner calls (core must not import the optional `@mikro-orm/migrations`).
- `src/auth/store/mikroOrm/MikroOrmAuthStore.ts`: the store.
- `src/auth/store/mikroOrm/register.ts`: `registerAuthStore(ormManager)`, `authStoreSchema()`, the
  start checks (`beforeInitialize`, `checkMetadata` :40, `checkSqlTables` :60,
  `ensureMongoIndexes` :107).
- `src/auth/store/prune.ts`: `scheduleAuthStorePrune(store, options)`.
- `src/auth/store/index.ts`: everything above. `src/index.ts` re-exports the public part.
- Wiring: `src/panel/OrmManager.ts` (`OrmSchemaContribution` :29, `registerSchema` :258,
  `relinkStaleRelations` :77, migrations merge :351-375 and run :380-399, contribution hooks in
  `initialize()` :319, :422).

## Public API (from `src/index.ts`)

- Types: `AuthStore`, `StoredSession`, `StoredToken`, `StoredIdentity`, `SessionStage`,
  `CodeResult`, `AuthStorePruneResult`, `MikroOrmAuthStoreOptions`, `AuthMigrationClass`,
  `AuthMigrationDialect`, `AuthStorePruneOptions`, `AuthStorePruneSchedule`,
  `AuthStoreContractTestTools`, `AuthStoreContractOptions`.
- `new MikroOrmAuthStore(orm | () => orm, { pruneBatchSize = 5000 })`.
- `authEntities('sql' | 'mongo')`: the five EntitySchemas, **the same instances on every call**
  (one schema per table per process, so two panels never discover two schemas for one table).
- `authMigrations(dialect?)`: `[Migration20261221000000KratosAuthStore]`. `dialect` is
  `'sqlite' | 'postgresql' | 'mysql' | 'mariadb'`; left out, the migration uses the dialect it
  runs on (`sqlDialect(platform)`); given, it refuses another one. Every variant has the same
  class name, so an app's list and the panel's merge by name and it runs once.
- `scheduleAuthStorePrune(store, { intervalMs = 24 h, runAtStart = true, now, onPruned, onError })`
  → `{ runNow(), stop() }`. The timer is unref'd; overlapping runs are skipped; `stop()` waits for
  a running prune. Failures go to `onError` (default: logged) and the schedule goes on.
- `runAuthStoreContract(...)`, `AUTH_MIGRATION_NAME`.
- Internal (from `src/auth/store/index.ts`, for `Panel.auth()`): `registerAuthStore(ormManager,
options?)` → the `MikroOrmAuthStore` on the panel's ORM (works once `start()` built it);
  calling it twice registers once. `authStoreSchema()`, `AUTH_STORE_SCHEMA`.

## Tables

All names are explicit (`fieldName`, `tableName`): an app's naming strategy changes nothing, and
the migrations' SQL matches the entities.

| Table                  | SQL key                | Indexes                                                             |
| ---------------------- | ---------------------- | ------------------------------------------------------------------- |
| `kratos_sessions`      | `id_hash` varchar(128) | `(user_source, user_id)`, `expires_at`                              |
| `kratos_access_tokens` | `id` varchar(64)       | `(user_source, user_id)`, `expires_at`                              |
| `kratos_identities`    | `id` autoincrement     | unique `(user_source, provider, subject)`, `(user_source, user_id)` |
| `kratos_auth_codes`    | `id` autoincrement     | unique `(purpose, key_hash)`, `expires_at`                          |
| `kratos_auth_counters` | `key` varchar(255)     | `expires_at`                                                        |

- `kratos_sessions.rotated_at` (nullable) is set on the old row by `rotate()`.
- MySQL/MariaDB: the migration makes the tables `utf8mb4_bin`, so hashes, token ids, OAuth
  subjects and counter keys compare exactly (the default `utf8mb4_0900_ai_ci` ignores case and
  accents: `Abc`, `abc` and `abç` would be one subject). Tables made by `updateSchema` get the
  database's collation; the store then still compares every looked-up key again in JavaScript
  (`find`, `listForUser`, `codes.consume`), but a unique index (identities) and counter keys stay
  case-insensitive there. Use the migration on MySQL.
- Dates have millisecond precision (`datetime(3)` on MySQL, `timestamptz(3)` on PostgreSQL;
  SQLite stores epoch ms). `confirmations`, `data` and `abilities` are JSON in `text` columns
  (the store serializes them, so every dialect and MongoDB behave the same).
- MongoDB: same collections and field names; every document has an ObjectId `_id`; the SQL key
  becomes a unique index `<table>_pk_unique`; the `expires_at` indexes are TTL indexes
  (`expireAfterSeconds: 0`). The token id is the field `token_id` there (`id` is MongoDB's alias
  of `_id` in MikroORM).
- The store's property for a token id is `tokenId` (the contract's `StoredToken.id`).

## How the tables reach the database (`register.ts`)

- **KratosJs builds the ORM** (`panel.orm({ ... })`): the entities are added like a plugin's.
  The migration is registered (before every plugin migration) when `@mikro-orm/migrations`
  resolves (`migrationsPackageAvailable()`, a dynamic import) and `migrate !== false`. Without the
  package and without `updateSchema`, `initialize()` throws before connecting, naming the three
  ways out (install it, `updateSchema: true`, or run `authMigrations()` yourself + `migrate:
false`).
- **`panel.orm(existingOrm)`**: nothing can be added; start checks `orm.getMetadata()` has the
  five entities mapped to their tables, else throws "Add ...authEntities('sql') to the entities
  of your MikroORM config". Then the tables are checked as below.
- **SQL, every case**: after migrations and `updateSchema`, start checks each table and column
  exists (read-only queries through `sqlSchema()`), and throws naming what is missing
  (`kratos_sessions.data`). With `migrate: false, updateSchema: false` this is all it does:
  **no DDL**.
- **MongoDB**: start creates the unique and TTL indexes (`createIndex`, idempotent, same names
  and options as the entities declare, so MikroORM's own `ensureIndexes` agrees) whatever
  `updateSchema` says.

## Store semantics and gotchas

- Every call uses its own `orm.em.fork({ clear: true, useContext: false })`; entity classes are
  looked up by name in the ORM's metadata (MikroORM 7 has no string entity names).
- `sessions.find` returns a row whatever its expiry: **the guard checks `expiresAt` and
  `absoluteExpiresAt`** (with skew). `prune()` removes expired rows.
- `sessions.touch(id, now, expiresAt)`: one `update … where rotated_at is null and last_seen_at
< now - 60 s` (a rotated row is never touched: its grace would otherwise become a full idle
  period). `tokens.touch(id, now)`: same on `last_used_at` (or null).
- `sessions.rotate(old, next, graceMs)`: the old row is **claimed** by one conditional statement
  (`update … set rotated_at = now, expires_at = min(expires_at, now + graceMs) where id_hash = ?
and rotated_at is null`; `graceMs <= 0`: `delete … where … rotated_at is null`). Of parallel
  rotations of one session exactly one claims it and makes a successor; the others throw ("does
  not exist or was already rotated") and leave no row. SQL: claim then insert in one transaction
  (the claim's row lock makes a parallel rotation wait, then match nothing). MongoDB (no
  transactions): insert the successor, claim, and delete the successor again when the claim
  fails. `next` gets the old row's `absoluteExpiresAt` and the old confirmations merged with
  `next.confirmations` (the later time per method); `next.rotatedAt` is ignored. Rotating a
  missing or rotated session throws (nothing is resurrected, no second successor). `find` on the
  old row returns `rotatedAt`. Use rotate for active sessions; promote a pending row with
  `create` + `delete` (rotate would keep the pending row's short absolute expiry).
- `codes.consume`: reads the row, then one conditional statement on the row as read (`code_hash`
  as read, `expires_at > now`, `failures < max_attempts`): the right code is a `delete` (one
  caller gets `ok`, the others `missing`), a wrong one `failures = failures + 1` (never past
  `max_attempts`; the losers re-read and answer `locked`; a guess checked against a code that was
  replaced in between is checked again, not counted against the new one). Order of answers:
  `missing`, `locked`, `expired`, then `ok`/`wrong`. `locked` wins over a right code.
- `codes.put` keeps `failures` while the existing code is unexpired (a new code buys no new
  guesses, and a lock lasts until the newest code expires), and starts over when the existing row
  has expired (MongoDB's TTL index removes it anyway). Written with a compare-and-set on
  `failures`, retried on a race. **Bound**: the codes alone allow `maxAttempts` guesses per code
  lifetime, without end (an attacker who waits for expiry and asks for a new code gets new
  guesses: with 6 digits, 5 attempts and 10 minutes that is 720 guesses a day). Keeping failures
  forever instead would let anyone lock a user out for good. The limit across codes belongs to
  the sign-in method (G2), on `store.counters`: failed verifications per key per day and sends
  per key, so the total stays small.
- `counters`: `increment` is an atomic `hits = hits + 1` (`$inc` on MongoDB) in an open window,
  else a conditional restart of an ended window, else an insert (a unique-key race counts in the
  winner's window). The count returned is read after the increment, so under parallel hits it can
  include later ones (a limiter may refuse a request early, never let one more through). Keys
  longer than 255 characters, and keys that themselves start with `sha256:`, are stored as
  `sha256:<hex>` of the key, so no two keys share a row. `get` hides an ended window. These are
  `Date.now()` based, like `MemoryRateLimitStore`.
- `prune(now)`: sessions whose `expiresAt` or `absoluteExpiresAt` passed (any stage), tokens
  whose `expiresAt` passed (null never expires), codes and counters; selected by key `pruneBatchSize`
  at a time and deleted by key **and** the expiry condition again (a counter whose window restarted,
  or a code put again, between the select and the delete stays). Returns `{ sessions, tokens,
codes, counters }`. Sessions are selected on `absolute_expires_at` too, which has no index: a
  scan per batch, once a day.
- `identities.create` on a duplicate `(userSource, provider, subject)` throws MikroORM's
  `UniqueConstraintViolationException` (SQL and MongoDB). `OAuthFlows.linkIdentity` maps it to
  `identity_in_use`.
- `deleteUser(userSource, userId)` (G2) deletes the user's sessions, tokens and identities and
  returns the counts `{ sessions, tokens, identities }`. SQL: one transaction; MongoDB (no
  transactions): sessions first, so a half-done delete never leaves the user signed in.
  `AuthService.forgetUser` (a resource delete of an `entityUsers` user) is this one call.
- **OAuth flow rows (G2)** are `sessions` rows with `stage: 'flow'`, a 10-minute
  `expiresAt`/`absoluteExpiresAt`, `userId` null (the initiator's id for a link or confirm flow) and `data` = `{ provider, state, nonce, verifier,
intent ('signin' | 'link' | 'confirm'), redirect, redirectUri, initiator? }` (PKCE verifier and nonce are secrets: the row is
  found only by the hash of the cookie's raw id, like a session). The callback deletes the row
  before it exchanges the code (single use); `prune()` removes the abandoned ones.
- **Code purposes (G2)**: `email-code:<source>` (key = the address), `email-code:confirm:<source>`
  (key = the user id), `password-reset:<source>`, `email-change:<source>:<userId>`; `keyHash` and
  `codeHash` are `keys.mac('auth:codes', …)` (`src/auth/codes.ts`).
- **Two panels in one process (Gamnoid #48)**: `OrmManager.initialize()` calls
  `relinkStaleRelations()`, which points a relation of a long-lived schema (an app's `User`) at
  this panel's schema of the same class name **and table** when it still targets a schema a
  plugin built for an earlier panel (the permissions plugin patches `User.role` once per
  process). A target that is itself in the entity list, or whose table differs (MikroORM allows
  two entities with one class name from two modules), is left alone. MikroORM deep-copies
  metadata at discovery (`MetadataDiscovery.getSchema`), so a running ORM keeps what it found.
- **App migrations in a folder**: KratosJs merges its migration into the app's `migrationsList`
  when there is one; with `migrations.path`/`pathTs` and no list it sets the list only for the
  start's `migrator.up()` (MikroORM ignores the folder while a list is set), so the app's own
  `orm.migrator` and its folder keep working.
- **An app's MikroORM CLI config that generates migrations by schema diff must NOT list
  `authEntities()`** (checked in G1b and again in its review on SQLite with MikroORM 7.2): the generated migration then contains
  `create table kratos_*`, and at the next boot KratosJs's own auth migration runs first and the
  app's fails with "table `kratos_access_tokens` already exists". Keep `dropTables: false` in that
  config instead (the CLI template does), so a diff never drops the `kratos_*` tables. Only
  `panel.orm(existingOrm)` apps list `...authEntities(kind)` in the ORM they build.
- **`migration:create --initial` fails once the app has booted** (checked in wave 6 on SQLite,
  MikroORM 7.2.14): the boot records `Migration20261221000000KratosAuthStore` (and any plugin
  migration) in `mikro_orm_migrations`, and MikroORM's `validateInitialMigration` refuses any
  executed migration ("Initial migration cannot be created, as some migrations already exist").
  A plain `migration:create` then finds no changes when `updateSchema` already made the tables.
  Not fixed in core: the auth and plugin migrations must be recorded where the app's migrator
  sees them (`migrate: true` runs them in one list), and moving them to their own table would
  not help apps with plugin migrations. The sequence is documented in `docs/database/overview.md`
  ("The first migration") and the skill's gotchas: run `--initial` before the first boot, or
  against an empty database (`DATABASE_NAME=…`), then start on a fresh database or record the
  migration as executed in the old one.

## Tests

- `test/authStore.sqlite.test.ts`: the contract on SQLite (tables made by `authMigrations()`),
  batched prune, explicit names. `TEST_MYSQL_URL=mysql://root@127.0.0.1:3306/<db>` runs it on
  MySQL too.
- `test/authStore.mongo.test.ts`: the contract on MongoDB (mongodb-memory-server), batched
  prune, indexes ensured with `updateSchema: false` and again without conflict.
- `test/authStoreRegistration.test.ts`: the registration rules above, an app migrations folder,
  migration reruns, no schema diff after the migration (and `TEST_MYSQL_URL`, in a database
  `<db>_registration` of its own), dialect refusal, PostgreSQL SQL text, `scheduleAuthStorePrune`.
- `test/authStoreNoMigrations.test.ts`: `@mikro-orm/migrations` unresolvable.
- `test/secondPanelEntities.test.ts`: Gamnoid #48, and `relinkStaleRelations` leaving an entity
  of the same class name and another table alone.
- `test/authStore.sqlite.test.ts` also: prune keeps a row renewed between select and delete;
  MySQL tables compare strings exactly.

## For G1b (MemoryAuthStore, guards)

- `MemoryAuthStore` must pass `runAuthStoreContract` unchanged: rotate claims once (a rotated or
  missing session throws, no second successor), touch skips a rotated session, `rotatedAt` on
  the old row, exact (case- and accent-sensitive) keys, the `codes.put` reset at expiry, counter
  keys kept apart. It needs no key hashing (no column limit): raw keys pass the counter tests.
- The guard: rotate only an unrotated active session (`!s.rotatedAt`); on a request with a
  graced old id do not rotate or extend it (`update` is not conditional: do not patch
  `expiresAt` of a rotated row); when `rotate` throws because another request rotated first,
  answer with the session as it is and set no new cookie.
