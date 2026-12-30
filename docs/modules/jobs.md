# Module: background jobs (`src/jobs/`)

## Purpose

Durable background jobs and schedules (5.2). A request dispatches; a worker (in the web
process or a separate `panel.work()` process) claims, runs, retries and records. Every
coordination decision is one atomic operation in the shared store, so any number of web and
worker processes behind a load balancer behave like one. Drivers: `database` (the app's SQL
database through MikroORM, default), `redis` (own Lua scripts on the optional peer
`@redis/client`), `sync` (inline at dispatch, dev/tests only), plus `manager.fake()` for tests.
User guide: `docs/jobs/overview.md`, `docs/jobs/drivers.md`. Design and the reasoning behind
every rule: `docs/plans/2026-12-23-background-jobs-plan.md` (section 5 overrides earlier ones).

## Files

- `defineJob.ts`: `defineJob(options)` returns a `JobDefinition` (name, options, `dispatch`,
  `_bind`). The panel that lists a job binds it at `jobs()`; the latest panel wins (tests build a
  panel per test from one jobs module).
- `schedule.ts`: `schedule(name, job, data?).cron(expr, { tz, missed, overlap })` / `.every(d)`.
- `cron.ts`: 5-field cron, names, `@daily` etc., `nextCronTime(spec, after, tz)` with Vixie DST
  rules (a repeated wall time fires once, on the first; a skipped one fires right after the gap;
  wildcard-hour specs fire in both copies).
- `types.ts`: `JobState`, `JobRecord`, `NewJob`, `JobOptions`, `JobContext`, `DispatchOptions`,
  `DispatchResult` (`duplicate`, `deferred`).
- `errors.ts`: `RetryLater`, `UnrecoverableError`, `JobTimeoutError`, `JobDataError`,
  `UnknownJobError`.
- `backoff.ts`: default 1 min × 4 per try, max 1 h, equal jitter.
- `clock.ts`: `storeClock()` (the store's time, resynced; offsets cached), `manualClock()` (tests).
- `duration.ts` (`LAST_INSTANT`: no job date after 2100), `ids.ts` (time-ordered ids), `text.ts` (`storableText`:
  no half surrogate pairs or NUL), `timing.ts` (`withTimeout`, `monotonic`).
- `JobManager.ts`: config, `dispatch()` (fake → sync → Redis-in-transaction → outbox → store),
  `build()` (validation, unique hash, 512 KB JSON limit, locale), events, page operations
  (`list`, `counts`, `cancel`, `retry`, schedules, workers), `fake()`.
- `Worker.ts`: claim loop, batched heartbeats with self-abort at lease − 5 s, reaper with jitter,
  scheduler tick, prune, graceful `stop()`. `settle()` is the only place a try's outcome is
  written; `runHandler()` (shared with sync) runs the handler in `RequestContext` + `withLocale`.
- `store/JobStore.ts`: the store contract. Every write after a claim is fenced by the claim token.
- `store/MemoryJobStore.ts`: reference implementation (tests, contract).
- `store/sql/{schema,migrations,SqlJobStore}.ts`: tables `kratos_jobs`, `kratos_job_schedules`,
  `kratos_job_workers` (+ `kratos_job_outbox` for Redis apps), built from one description like
  the auth store; `jobsMigrations(driver)`, `jobsEntities(driver)`. Claims use
  `for update skip locked` (PostgreSQL/SQLite: one `update … returning`, PostgreSQL picking in a materialized CTE;
  MySQL: select, update by id, read back by token).
- `store/redis/connection.ts`: a 10 s limit on every command; a silent or never-ready connection is replaced.
- `store/redis/{scripts,RedisJobStore,index,outbox}.ts`: one Lua script per operation, all keys
  under `{prefix}`; `createRedisJobStore` lazy-imports `@redis/client`, `disableOfflineQueue`,
  warns on `maxmemory-policy` ≠ noeviction and `appendonly no`; `startOutboxRelay` moves
  committed outbox rows (`skip locked`, `seen:<id>` makes a double move enqueue once).
- `register.ts`: `jobsSchema(driver)`, the ORM contribution (entities, migrations, start checks).
- `admin/jobsAdmin.ts`: three core resources (`kratos-jobs`, `kratos-job-schedules`,
  `kratos-job-workers`) on `static dataAdapter` (read-only adapters, no data column, error name
  only unless `admin.errorMessages`), gated by `static authorize`.
- Wiring in `src/Panel.ts`: `jobs()` :2058, `getJobs()` :2072, `permissionsProvider()` :2088,
  `prepareJobs` :2102, `bootJobs` :2127, `stopJobs` :2155, `work()` :2174, `stopWorking()` :2206,
  `registerPlugins()` :1783 (plugins now register before `prepareJobs`).
- Core additions used by jobs and open to others: `BaseResource.authorize` and
  `BaseResource.dataAdapter` (`src/BaseResource.ts`), `isResourceAuthorized`
  (`src/panel/access.ts`), navigation filter (`src/panel/metadata.ts`), 403 on form/table schema
  (`src/panel/controllers/SchemaController.ts`), `scopedLocale()` (`src/i18n/serverT.ts`).

## Public API (from `src/index.ts`)

`defineJob`, `schedule`, `RetryLater`, `UnrecoverableError`, `JobTimeoutError`, `JobDataError`,
`JobManager`, `Worker`, `jobsMigrations`, `jobsEntities`, and types (`JobsConfig`, `JobsGateContext`, `JobsDriver`,
`RedisDriverConfig`, `JobsAdminOptions`, `JobDefinition`, `JobContext`, `JobRecord`,
`DispatchOptions`, `DispatchResult`, `WorkerOptions`, `JobStore`, …). Panel: `jobs(config)`,
`getJobs()`, `hasJobs()`, `work(options)`, `stopWorking()`, `permissionsProvider(name)`.

## Invariants (each has a test; keep them)

1. A claim spends a try (crash = a try). `releases` (RetryLater, shutdown, unknown job) don't.
2. One claim at a time: the claim token fences heartbeat/settle; a stale worker writes nothing.
3. A worker aborts its own job when a lease renewal hasn't succeeded by lease − 5 s, counted from
   when the claim or renewal was _sent_ (a timer per run, not the heartbeat loop). Lease minimum
   15 s; there is no per-job lease (`defineJob({ lease })` throws). Heartbeats keep running while
   the worker stops, until every run settled; jobs a claim brings in after the stop began are
   given back untouched.
4. Store unreachable → no claims → no tries spent on waiting jobs; loops back off. Running jobs
   are aborted at their deadline and retried like a crash after it (a try spent).
   Every store call a loop makes is time-boxed, so a hung connection stops no loop or `stop()`.
5. Settled only after the handler returns (or `settleTimeout` → abandoned, nothing written).
6. Unique keys are sha256(name + '\0' + key); checked in the store atomically.
7. Schedules: one fire per tick across all workers (CAS on `version` + spec); the version that
   started last writes the spec. One schedule's failure (data its job refuses) skips its tick and
   holds up no other.
8. A cancel asked for during a try wins over the try's retry or release (the job ends cancelled).
9. Dispatch in a transaction is rolled back with it (database: same `em`; Redis: outbox row).
10. Job data never leaves the store through the admin pages.
11. Jobs pages closed by default: `admin.access(user)` or a permissions provider must open them.
12. A claim whose answer was lost is undone by its token (`unclaim`, try refunded), only between claims.
    An outcome that can't be written is retried while the lease holds.
13. Lua has no rollback: a script checks everything that can raise an error before its first write. On a
    full Redis, scripts that must go through start with a harmless `HDEL` (`writeWhenFull`).
14. A running worker only adds schedules the store lost (`onlyMissing`); it takes over another version's
    schedule only after a minute due and unfired.
15. `jobs({ canRun })` is asked before every claim, reap, schedule tick and prune, and again between a claim
    and its jobs' start (closed then: `unclaim`). Only `true` opens it; an error or 10 s without an answer
    holds the worker (`Worker.mayRun()`).
16. An app without `jobs()` gets no tables, pages, timers or Redis import.

## Gotchas

- Store clock, not host clock: leases and run times use `manager.now()` (store time).
- SQLite: one machine only; writes serialize; the busy timeout is better-sqlite3's 5 s.
- MySQL has no `update … returning`: a claim picks with `skip locked` in a READ COMMITTED
  transaction, updates by id, and reads the rows back by claim token. Affected-rows counts
  changed rows, not matched ones: don't use it as a "found" check.
- Redis list sort is creation time only; search scans the newest 10,000.
- Redis Cluster is not supported (single hash tag). Valkey untested.
- The permissions plugin is detected by plugin name `'permissions'`; other providers call
  `panel.permissionsProvider(name)`. The plugin grants the pages' actions by name; a role that only
  views can run none (`test/actionAccessHooks.test.ts`). `admin.freshAuth` puts `requireFreshAuth()` on all five.
- A unique dispatch inside the caller's REPEATABLE READ / SERIALIZABLE transaction (PostgreSQL) can't
  see a holder that committed after the transaction began; after 5 tries `enqueue` throws
  "kept changing hands" instead of answering `duplicate`. READ COMMITTED (the default) is fine.
- MariaDB: the SQL uses `lock in share mode` (not `for share`) so it runs there, but no test
  covers MariaDB.
- Workspace and plugin tests load `dist/`: `npx tsc` after `src/jobs` changes.

## Tests

- `test/jobs/storeContract.ts` + `store.{memory,sql,redis}.test.ts` (SQL: SQLite always,
  PostgreSQL/MySQL with `TEST_POSTGRES_URL`/`TEST_MYSQL_URL`; Redis with `TEST_REDIS_URL`). Each test file gets a
  database of its own, `<name>_<file>` (`test/ownDatabase.setup.ts`), so the user in the URL must be allowed to create one.
- `panel.worker.test.ts` (both drivers through a real panel), `schedules.clock.test.ts` (DST,
  clock jumps), `cron.test.ts`, `noJobs.test.ts`, `optionalRedis.test.ts`.
- `processes.test.ts` (`TEST_JOBS_PROCESSES=1`): separate worker processes (fixture
  `test/jobs/fixtures/app.ts`): two workers exactly once, kill -9 mid-job, job longer than lease,
  SIGTERM, one schedule with three workers.
- `worker.recovery.test.ts`: dropped connections, lost answers, bad backoffs, pruning, schedule takeover.
- `gate.test.ts`: `canRun`. `freshAuth.test.ts`: `admin.freshAuth`.
- `worker.lease.test.ts`, `robustness.test.ts`, `errorMessages.test.ts`, `schedules.clock.test.ts`, `noJobs.test.ts`,
  `admin.text.test.ts`: self-abort and stop, bad definitions, stored errors, clock changes, an app without jobs, page texts.
- `redis.failure.test.ts` (`TEST_REDIS_FAILURES=local|docker`): SIGKILL under load, a restart without persistence,
  a full Redis, evicted keys, a connection that goes silent.
- `outage.test.ts` (`TEST_JOBS_DOCKER=1`, Docker): Redis/PostgreSQL/MySQL restart mid-run.
- HTTP: `src/http/testing/jobsContract.ts`, part of `runHttpAdapterContractSuite` (every adapter).
