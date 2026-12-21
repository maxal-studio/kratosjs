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
- Wiring: `src/panel/OrmManager.ts` (`OrmSchemaContribution` :29, `registerSchema` :247,
  `relinkStaleRelations` :73, contribution hooks in `initialize()` :308, :398).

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
- `sessions.touch(id, now, expiresAt)`: one `update … where last_seen_at < now - 60 s`.
  `tokens.touch(id, now)`: same on `last_used_at` (or null).
- `sessions.rotate(old, next, graceMs)`: in a transaction on SQL (sequential on MongoDB, new row
  first). `next` gets the old row's `absoluteExpiresAt` and the old confirmations merged with
  `next.confirmations` (the later time per method). The old row's `expiresAt` becomes
  `min(expiresAt, now + graceMs)`; `graceMs <= 0` deletes it. Rotating a missing session throws
  (it was signed out: nothing is resurrected). Use rotate for active sessions; promote a pending
  row with `create` + `delete` (rotate would keep the pending row's short absolute expiry).
- `codes.consume`: reads the row, then one conditional statement: the right code `delete … where
code_hash = ? and expires_at > now and failures < max_attempts` (one caller gets `ok`, the
  others `missing`), a wrong one `failures = failures + 1 where … failures < max_attempts` (never
  past it; the losers re-read and answer `locked`). Order of answers: `missing`, `locked`,
  `expired`, then `ok`/`wrong`. `locked` wins over a right code.
- `codes.put` keeps `failures` while the existing code is unexpired (a new code buys no new
  guesses), and starts over when the existing row has expired. Written with a compare-and-set on
  `failures`, retried on a race.
- `counters`: `increment` is an atomic `hits = hits + 1` (`$inc` on MongoDB) in an open window,
  else a conditional restart of an ended window, else an insert (a unique-key race counts in the
  winner's window). Keys longer than 255 characters are stored as `sha256:<hex>`. `get` hides an
  ended window. These are `Date.now()` based, like `MemoryRateLimitStore`.
- `prune(now)`: sessions whose `expiresAt` or `absoluteExpiresAt` passed (any stage), tokens
  whose `expiresAt` passed (null never expires), codes and counters; selected by key `pruneBatchSize`
  at a time and deleted by key. Returns `{ sessions, tokens, codes, counters }`.
- `identities.create` on a duplicate `(userSource, provider, subject)` throws MikroORM's
  `UniqueConstraintViolationException` (SQL and MongoDB).
- **Two panels in one process (Gamnoid #48)**: `OrmManager.initialize()` calls
  `relinkStaleRelations()`, which points a relation of a long-lived schema (an app's `User`) at
  this panel's schema of the same name when it still targets a schema a plugin built for an
  earlier panel (the permissions plugin patches `User.role` once per process). MikroORM copies
  metadata at discovery, so a running ORM keeps what it found.
- An app whose MikroORM CLI config generates migrations by schema diff should list
  `...authEntities('sql')` in that config's entities, or a generated migration may propose to drop
  the `kratos_*` tables (as for plugin tables).

## Tests

- `test/authStore.sqlite.test.ts`: the contract on SQLite (tables made by `authMigrations()`),
  batched prune, explicit names. `TEST_MYSQL_URL=mysql://root@127.0.0.1:3306/<db>` runs it on
  MySQL too.
- `test/authStore.mongo.test.ts`: the contract on MongoDB (mongodb-memory-server), batched
  prune, indexes ensured with `updateSchema: false` and again without conflict.
- `test/authStoreRegistration.test.ts`: the registration rules above, migration reruns (and
  `TEST_MYSQL_URL`), dialect refusal, PostgreSQL SQL text, `scheduleAuthStorePrune`.
- `test/authStoreNoMigrations.test.ts`: `@mikro-orm/migrations` unresolvable.
- `test/secondPanelEntities.test.ts`: Gamnoid #48.
