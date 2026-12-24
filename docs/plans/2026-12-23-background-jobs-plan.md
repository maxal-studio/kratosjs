# Background jobs (issue #15) — plan, 2026-12-23

Gamnoid #15 ("no background jobs"), deferred from 5.0. The owner asked for a design that makes jobs easy for
applications, with a **database driver and a Redis driver the application chooses in its configuration**, like
Laravel. Target: **5.2.0**, nothing breaks. Everything below must hold with **several instances of the same panel**
behind a load balancer (the owner's standing requirement): all coordination is in the shared store, never in one
process's memory or clock.

Sources: the integration map of this repository (agent report, 2026-12-23), the documentation of pg-boss,
graphile-worker, BullMQ, Laravel queues and scheduling, Oban and Sidekiq (links in the research report kept in the
session notes), and Gamnoid's worker (`apps/backend/src/services/jobs.ts`, the `mail_outbox` in `services/mail.ts`).

## 1. What an application writes

```ts
import { defineJob, schedule } from '@maxal_studio/kratosjs';
import { z } from 'zod'; // any Standard Schema library, as for routes

export const sendWelcome = defineJob({
	name: 'send-welcome',
	schema: z.object({ userId: z.number() }), // optional: types and validates the data at dispatch
	attempts: 5, // default 5, crashes included
	async handle({ userId }, ctx) {
		const user = await ctx.em.findOneOrFail(User, userId);
		await sendMail(user, { idempotencyKey: ctx.job.id }); // at least once: make it safe to run twice
	},
});

panel.jobs({
	driver: 'database', // or { driver: 'redis', url: process.env.REDIS_URL }
	jobs: [sendWelcome, pruneOrders],
	schedules: [schedule('prune-orders', pruneOrders).cron('0 3 * * *', { tz: 'Europe/Tirane' })],
});

await sendWelcome.dispatch({ userId: 1 }); // now
await sendWelcome.dispatch({ userId: 1 }, { delay: '10m', unique: 'welcome:1' });
await em.transactional(em => sendWelcome.dispatch({ userId: 1 }, { em })); // dropped on rollback
```

Worker process: `src/worker.ts` (scaffolded): `await createPanel().work()`, or `npx kratosjs worker`. Small apps:
`panel.jobs({ ..., runInProcess: true })` runs a worker inside `start()`. Tests: `driver: 'sync'` or
`panel.jobs().fake()`.

## 2. Decisions

### 2.1 Where it lives: core (`src/jobs/`), the Redis client an optional peer

- **Chosen:** core, like the auth store. Nothing happens until `panel.jobs()` is called: no table, no migration, no
  timer, no admin page (a test checks an app without jobs). The barrel exports only light code (`defineJob`,
  `schedule`, types); the Redis driver is a dynamic `import()` of `@redis/client` (optional peer, the
  `S3MediaAdapter` pattern), guarded by `test/optionalPeers.test.ts`.
- **Rejected:** an official package `@maxal_studio/kratosjs-jobs` (+ `-jobs-redis`). It would need the panel's
  private boot path, core's schema contribution and access hooks anyway, and the owner would publish one or two new
  packages; jobs are as central as auth.
- **Rejected:** BullMQ for the Redis driver (MIT, well kept, ~11 MB with a native addon). It brings its own lease,
  stall and attempt rules (`maxStalledCount`, attempts counting failures only), its own envelope and its own
  scheduler, so the same job would behave differently per driver, and failed jobs could not be kept atomically
  where the jobs page reads them. **Chosen:** our own driver on `@redis/client` 6 (MIT, Redis Inc., 0 dependencies;
  ioredis's own README points new projects to it), with Lua scripts for every state change. The owner approved
  the recommendations (2026-12-23): `@redis/client` 6.4.0 as an optional peer and dev dependency,
  `@mikro-orm/postgresql` as a dev dependency for the tests. bee-queue: rejected (old Redis client, no priorities, no schedules).

### 2.2 Drivers and connections

- `database` (default): the app's own database through MikroORM. PostgreSQL, MySQL 8.0.1+, MariaDB 10.6+, SQLite.
- `redis`: Redis 6.2+, Valkey (tested in Docker), anything speaking RESP with Lua (`EVALSHA`). Cluster: all keys of
  a prefix share one hash tag `{prefix}`, so scripts are slot-safe; one prefix lives on one shard (documented).
- `sync`: runs a job inline at dispatch (after the caller's commit when given `em`), for tests and local scripts.
  No worker, no schedules (schedules are run with `panel.jobs().runSchedule(name)` in tests).
- `fake()`: records dispatches for assertions (`assertDispatched`, `assertNotDispatched`, `dispatched(job)`), runs
  nothing.
- **One connection per panel in 5.2.** Named connections with a default (Laravel's `connections`) are **deferred**:
  the jobs page, schedules and `work()` would need a per-connection view and a `--connection` flag, and no
  application needs two stores yet. The option shape leaves room for them without a break (`driver` today,
  `connections` + `default` later). Moving between drivers is covered by `moveJobs()` (2.10).
- MongoDB: the database driver needs SQL and refuses MongoDB with a clear error naming the Redis driver. Redis on a
  MongoDB app works, without transactional dispatch (dispatch inside a MongoDB transaction is refused, never silently
  done early). A MongoDB store can come later behind the same interface.

### 2.3 Store interface (internal, `src/jobs/store/JobStore.ts`)

`enqueue(rows, { em? })`, `claim(workerId, queues, limit, now)`, `heartbeat(id, token, leaseUntil)`,
`complete(id, token)`, `fail(id, token, error, retryAt | null)`, `release(id, token, runAt)` (snooze, gives the try
back), `cancel(id)`, `retry(id)`, `get(id)`, `list(filter, page)`, `counts()`, `schedules.sync(defs)`,
`schedules.due(now)`, `schedules.advance(name, expectedNext, next, job)`, `prune(policy, now)`, `now()`,
`close()`. Both drivers run one shared contract suite (`test/jobs/storeContract.ts`). Not public in 5.2 (it can be
opened later for third-party stores); `moveJobs()` uses it.

### 2.4 Job model (same on every driver)

States: `queued` (incl. delayed: `runAt` in the future), `running`, `completed`, `failed`, `cancelled`.
Fields: `id` (random 26-char id, sortable by time), `name`, `queue` (default `'default'`), `data` (JSON), `priority`
(higher first, default 0), `attempts`, `maxAttempts`, `runAt`, `leaseUntil`, `claimToken`, `workerId`, `uniqueKey`,
`uniqueUntil`, `cancelRequested`, `locale`, `schedule` (name, for scheduled runs), `createdAt`, `startedAt`,
`finishedAt`, `errorName`, `errorMessage` (truncated to 2,000 characters), `progress` (none in 5.2).

- **Claim (crash counts as a try).** One atomic step moves a due job to `running`, **adds 1 to `attempts`**, sets a
  fresh `claimToken`, `workerId` and `leaseUntil = now + lease`. SQL: a candidate `select … for update skip locked`
  (PostgreSQL, MySQL 8, MariaDB 10.6; plain select on SQLite, where one writer at a time makes it safe) inside a
  transaction, then `update … where id = ? and <still claimable>`; the claim counts only when that update changed
  one row. Redis: one Lua script. A process killed mid-job has already spent its try.
- **Fencing.** Every later write (heartbeat, complete, fail, release) is `where id = ? and claimToken = ?`. A worker
  whose lease ran out and whose job another worker re-claimed can't complete it, fail it or spend its tries: its
  writes change nothing, and it is told so (`lease_lost`, the job's `AbortSignal` fires).
- **Leases and heartbeats.** Default lease 60 s; the worker extends it every lease/3 while the job runs, from a timer
  independent of the job's code, so a slow job is never taken for a dead one. A job whose lease ran out (the worker
  died, or blocked its event loop longer than the lease: documented, with `ctx.heartbeat()` for long CPU loops) is
  claimable again by any worker; if its tries are spent it is failed with `errorName: 'WorkerLost'` instead of run
  again, and `job.failed` fires.
- **Timeout.** Optional per job (`timeout: '5m'`); when it passes the `AbortSignal` fires and the try fails with
  `JobTimeout` (it does not wait for the lease).
- **Retries and outages.** A thrown error fails the try; the next runs after `backoff` (default exponential from
  30 s, ×2, full jitter, capped at 1 h: 30 s, 1 m, 2 m, 4 m for 5 tries) so an outage does not use up all tries at
  once. Per job: `attempts`, `backoff: number | number[] | (attempt, error) => ms`, `giveUpAfter: '2d'` (time
  window, Gamnoid's long notices). `ctx.retryLater('5m')` (or `throw new RetryLater('5m')`) puts the job back
  **without spending the try** (rate-limit or a known outage), capped by `giveUpAfter` and a hard cap of 100
  releases. `throw new JobCancelled(reason)` / `UnrecoverableError` fails at once without retries.
- **Isolation.** Each worker runs up to `concurrency` jobs (default 5) on independent slots; a failing or slow job
  holds only its slot. Claim order is `priority desc, runAt asc`, so retried jobs go behind due work.
- **Two workers.** Both may claim; the conditional update/Lua script lets exactly one win per job, and fencing keeps
  the loser's late writes out. Tries are only ever added by the winning claim.
- **Clock.** Lease and due decisions use the **store's clock**: each worker measures its offset to the store at start
  and every 10 minutes (`select current_timestamp` / `TIME`) and works in store time, so servers with drifting clocks
  behind a load balancer still agree. `now()` is injectable for tests.
- **Uniqueness.** `dispatch(data, { unique: key | { key, while: 'queued' | 'active', for: '1h' } })`: while a job
  with that key is queued (`'queued'`), or queued or running (`'active'`, the default), or for a time window from
  dispatch, another dispatch with the key returns the existing job (`{ id, duplicate: true }`) and adds nothing.
  SQL: a unique index on `uniqueKey` (cleared when the condition ends; a stale key past `uniqueUntil` is cleared
  and the insert retried). Redis: `SET NX` of the key, in the enqueue script. A job definition may set
  `unique: data => key` for every dispatch.
- **Cancel.** A queued job becomes `cancelled` at once. A running job gets `cancelRequested`; the running worker sees
  it at its next heartbeat (≤ lease/3, on whatever instance it runs) and aborts the job's `AbortSignal`; the job is
  then `cancelled` (a job that ignores the signal finishes, and its result is kept as `cancelled`).
- **Retry** (page, `jobs.retry(id)`): a `failed` or `cancelled` job goes back to `queued` with its tries reset.
- **Delivery is at least once.** Documented, with the recipe: use `ctx.job.id` as an idempotency key, check state
  before a side effect, write the side effect and its marker in one transaction, use `unique` against double
  dispatch.

### 2.5 Transactions

- Database driver: `dispatch(data, { em })` inserts with that `em`, so the job commits or rolls back with the
  caller's transaction. Without `em`, a dispatch inside a request whose context `em` is in a transaction uses it too.
- Redis driver: a job dispatched with an `em` that is in a transaction is written to an **outbox table**
  (`kratos_job_outbox`, SQL apps only) in that transaction. After the commit (MikroORM's `afterTransactionCommit`)
  the outbox rows are pushed to Redis and deleted; if the process dies between the commit and the push, any worker
  pushes them within a second (the worker relays the outbox; the push is idempotent by job id). A rolled-back job is
  never in the outbox, so it never runs; it never runs before the commit because it reaches Redis only after it.
  Without a transaction the Redis driver pushes at once.

### 2.6 Schedules

- `schedule(name, job, data?).cron(expr, { tz })` or `.every('15m')`, options `missed: 'once' | 'skip'` (default
  `'once'`: after downtime the latest missed tick runs once, so a nightly prune still runs after a long deploy),
  `overlap: false` (default: no new run while the previous one of this schedule is queued or running), `unique`,
  `queue`, `priority`.
- Cron: 5 fields (minute, hour, day of month, month, day of week; lists, ranges, steps, names, `L` not supported),
  parsed by our own small parser (no dependency). Time zones through `Intl.DateTimeFormat`. **DST:** a time that
  does not exist (spring forward) runs at the first minute after the gap, once; a time that exists twice (fall back)
  runs once, at its first occurrence. `every` intervals are exact elapsed time, unaffected by DST. Laravel's warning
  (tasks may run twice or not at all) does not apply.
- Storage: one row/hash per schedule (`name`, `spec`, `nextRunAt`, `lastRunAt`, `lastJobId`, `paused`). Every
  worker runs the scheduler loop (each second it reads due schedules); a tick fires through a compare-and-set
  `nextRunAt = expected → next` **in the same transaction/script that enqueues the job**, so with any number of
  instances each tick fires exactly once. Changing a schedule's spec in code recomputes `nextRunAt` at the next
  worker start (the stored `spec` differs); a schedule removed from code is left paused and shown as removed.
- Page: pause, resume, run now.

### 2.7 Running

- `panel.work({ concurrency, queues, lease, pollInterval })`: boots the panel **without HTTP** (plugins, i18n, ORM,
  migrations, plugin boot; no adapter needed), runs claim loops, the scheduler and pruning, and stops gracefully on
  `SIGTERM`/`SIGINT`: no new claims, running jobs get `shutdownTimeout` (default 30 s) to finish, then their
  signals abort and they are released with their try given back (the job was not at fault), and the store closes.
  A worker killed before it can release (`SIGKILL`, OOM) has spent the try: that is the crash rule. Requires refactoring `start()` into an internal
  `boot()` + `listen()` with the same order.
- `runInProcess: true` (or `{ concurrency }`): `start()` also runs a worker in the web process, stopped by
  `stop()`. With several instances each runs one; they share the work safely.
- Polling: default 1 s, with a fast path (a dispatch in the same process wakes its worker at once). No LISTEN/NOTIFY
  in 5.2 (PostgreSQL only, breaks behind PgBouncer transaction pooling).
- Database roles: web processes need `insert` on `kratos_jobs` (and `select`/`update` for the page); the worker needs
  `select`/`update`/`delete`. Documented with the grants; nothing in the web process runs jobs unless
  `runInProcess`.
- Pruning (in the worker, hourly, batched): completed after 24 h, cancelled after 7 d, failed after 30 d
  (`retention`), schedules' history in the jobs themselves.

### 2.8 Admin pages (closed by default)

- Two core resources, registered only when jobs are on: **Jobs** (`kratos-jobs`) and **Schedules**
  (`kratos-job-schedules`), in a "System" group, read through a `JobsDataAdapter` that calls the store, so they work
  on both drivers. This needs a small new core hook: `static dataAdapter(panel)` on a resource, used by
  `createAdapter` instead of `MikroOrmAdapter` when present (today the adapter class is panel-wide). Columns: name, queue, state (badge), tries (`2 / 5`), run at, started, finished, error. Tabs by
  state. Row actions: retry (failed, cancelled), cancel (queued, running). Schedules: next run, last run, state,
  pause/resume/run now.
- **Closed by default.** New, small, general core hook: `static authorize(user, panel)` on a resource, AND-ed into
  `getFilteredCapabilities` (every access path goes through it). The jobs resources authorize with
  `jobs({ admin: { access: user => … } })` when given; otherwise they defer to an installed permissions system (a
  `capabilitiesFilter` hook, e.g. the permissions plugin, which grants nothing until a role is given
  `kratos-jobs`; super admins pass) and **deny everyone when there is none**. `admin: false` removes the pages.
- **Data stays out.** Job data is never sent to the browser by default. A job may define `describe: data => string`
  (e.g. `order #${data.orderId}`), shown as a column. Error messages can hold personal data too: the page shows the
  error's name; the message only with `admin: { errorMessages: true }`. Exports are off.
- Search by name and filter by state: both drivers (Redis keeps a per-state sorted set; name search on Redis scans
  at most one page of 1,000 ids and says so in the docs).
- Redis: counts and lists come from Redis; failed jobs stay in Redis too (2.9).

### 2.9 Driver differences (stated in the guide)

|                        | database                   | redis                                                                                                                                          |
| ---------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Durability             | the database's             | Redis persistence: needs AOF (`appendonly yes`) and `maxmemory-policy noeviction`; the worker warns at start when it can read a weaker setting |
| Transactional dispatch | yes (same transaction)     | through the outbox (SQL apps); not on MongoDB                                                                                                  |
| Ordering               | priority, then run time    | the same                                                                                                                                       |
| Delays                 | exact to the poll interval | the same                                                                                                                                       |
| Uniqueness             | unique index               | `SET NX` in the enqueue script                                                                                                                 |
| Failed jobs            | `kratos_jobs`              | in Redis (rejected: Laravel's `failed_jobs` in SQL, because moving a job there is not atomic with Redis and a crash between the two loses it)  |
| Page search by name    | SQL `like`                 | scan of the newest 1,000 per state                                                                                                             |
| Throughput             | hundreds/s                 | thousands/s                                                                                                                                    |

### 2.10 Hooks, context, locale, CLI, scaffold, moving

- Events: `panel.jobs().on('job.started' | 'job.completed' | 'job.retrying' | 'job.failed' | 'job.cancelled' |
'worker.started' | 'worker.stopped', listener)`; `job.failed` has `final: true` when no try is left (alerts).
  Listeners get the job without its data. They fire in the process that ran the job.
- Context: `ctx = { job: { id, name, attempt, maxAttempts, queue, schedule }, em (a fresh fork), panel, signal,
log (child logger with the job id), heartbeat(), retryLater() }`. The dispatching request's locale is stored on the
  job, and `handle` runs in `withLocale(locale)`, so `t()` and mail templates speak the user's language.
- CLI: `kratosjs worker [module]` imports the app's panel module (default `dist/panel.js`, exporting `createPanel`
  or a default panel) and calls `work()` with `--concurrency`, `--queues`. The scaffold adds `src/worker.ts`,
  scripts `worker` / `worker:dev`, a commented `panel.jobs()` example, and the Dockerfile note.
- Moving drivers: `moveJobs(panel, { to: { driver: 'redis', url } })` copies queued, delayed and failed jobs and the
  schedules' state from the configured store to the other, and deletes them from the source as each is copied; run
  with the workers stopped (the guide gives the order: stop workers, deploy the new config to web processes so new
  dispatches go to the new store, run `moveJobs`, start workers).

### 2.11 Several instances behind a load balancer

Every rule above is decided in the shared store, never in one process: claims and fencing (one winner per job,
tries spent once), cancel requests (a flag the running worker reads, wherever it runs), schedules (compare-and-set
per tick), the outbox relay (idempotent by job id), pruning (batched deletes any instance may run), uniqueness
(index / `SET NX`), and time (store clock). The admin page reads the store, so any instance shows the same jobs and
its retry/cancel act on them. `sync` and `fake` are single-process by nature and refused when `NODE_ENV` is
`production`. Tests run two and three worker processes against one store, and two web panels with one worker.

### 2.12 Compatibility

All additive: `panel.jobs()`, `panel.work()`, `defineJob`, `schedule`, `moveJobs`, `BaseResource.authorize`,
`BaseResource.dataAdapter`, two tables and a migration only for apps that turn jobs on. `start()` keeps its order
and behaviour. Version 5.2.0.

## 3. Tests

- Store contract suite on SQLite, MySQL, PostgreSQL (dev dependency `@mikro-orm/postgresql`, owner approved),
  MariaDB if a server can run (Docker), Redis and Valkey (Docker).
- Real processes: worker child processes (tsx) against a file SQLite, MySQL, PostgreSQL and Redis: two workers, one
  `SIGKILL`ed mid-job (its try is spent, the job is re-run or failed), a job longer than its lease (heartbeats keep
  it), an outage (a job failing N times then passing, backoff from the injected clock), lost Redis connection and a
  Redis restart, graceful shutdown.
- Rollback: a dispatch in a rolled-back transaction is never run (both drivers; Redis via the outbox); the outbox
  relay after a crash between commit and push.
- Cron: next-tick function across DST in several zones, a clock jumping forward and backward, missed ticks, many
  schedulers racing one tick.
- Pages: closed by default (no hook, no access → 403 and no nav), `access` fn, a `capabilitiesFilter` hook, data and
  error messages never in answers, retry/cancel actions, on every HTTP adapter (a jobs section in each adapter
  package's tests).
- An app without jobs: no tables, no timers, no pages, no Redis import.
- Planted faults (claim condition, fencing, attempt increment, uniqueness, authorize) each caught by a test.
- Official plugins' suites against the new core, unchanged.

## 4. Docs

Guide `docs/jobs/` (overview, defining and dispatching, schedules, workers and deployment, drivers and moving,
testing, the admin page), module doc `docs/modules/jobs.md`, `AGENTS.md` (new module, test env vars), CHANGELOG
5.2.0, skill (`references/jobs.md`), `docs/migration-for-gamnoid.md` #15 with a mapping for Gamnoid's worker.

## 5. Changes after the plan review (2026-12-24)

A fresh read-only agent reviewed this plan against the code. Each finding and what changed; where this section
and the sections above disagree, this section wins.

- **One run at a time (C1).** A try is released, failed or cancelled only after its handler has settled; until
  then its worker keeps heartbeating and the slot stays taken. A worker that has not renewed a lease within
  `lease - 5 s` (measured on the monotonic clock) aborts that job itself. A handler that ignores its abort signal
  for `settleTimeout` (default 30 s) is left to its lease: the worker stops heartbeating it, logs it and keeps the
  slot. The docs say "at most one worker holds a valid lease"; delivery stays at least once.
- **Unique keys (C2-C4).** Inserts never raise on a held key: `on conflict do nothing` (PostgreSQL, SQLite),
  `on duplicate key update` (MySQL/MariaDB, whose matched-row count is checked by reading the job's own id back),
  then a locking read (`for share` on MySQL) finds the holder. The stored key is `sha256(job name + key)`, so keys
  are per job, compare exactly on every collation and fit any index. A `'queued'` key is never taken back; pruning
  keeps rows whose window has not ended. A dispatch whose key is held by an uncommitted transaction waits for it.
- **Clock (C5).** Instants are integer milliseconds (no time zone, no precision loss). Every process measures the
  store's clock (`clock_timestamp()`, `unix_timestamp(now(3))`, `julianday('now')`, Redis `TIME`) and advances it
  with the monotonic clock, re-measuring every minute: a step of the server's wall clock changes nothing.
- **Claiming (C6, C8).** PostgreSQL and SQLite claim in one statement (`update … where id in (select … limit n
[for update skip locked]) returning *`); MySQL runs select-for-update-skip-locked plus fenced updates in a
  READ COMMITTED transaction. A separate, fenced reaper handles expired leases: cancel requested → `cancelled`;
  tries spent → `failed` (`WorkerLost`); otherwise back to `queued` **with backoff**, so a job that crashes its
  worker can't take down every worker in turn. Index `(state, queue, priority, run_at)`.
- **Backoff (C9).** Equal jitter (half fixed, half random). Default: 5 tries, 1 min × 4 per try, capped at 1 h:
  about 1 min, 4 min, 16 min, 1 h. `giveUpAfter` counts from dispatch; a page retry clears it.
- **Schedules (C10).** Compare-and-set on an integer `version`. A worker fires only schedules it defines with the
  same spec as stored; it writes its spec at start (newest code wins) and skips, with one log line, a schedule
  whose stored spec differs. Removed schedules never fire. DST follows Vixie cron: fixed hours run once (first
  occurrence; a skipped time right after the jump); wildcard hours (`*`, `*/n`) follow elapsed time (both
  occurrences of a repeated hour run, skipped times don't). `every()` is anchored to its first sync.
- **Shutdown (C11).** Default `shutdownTimeout` 25 s (under Kubernetes' 30 s grace). One batched heartbeat per
  worker per tick. Releases are counted (`releases`) and capped at 100.
- **Redis (C7, C13).** The outbox acts only on a top-level commit (not a savepoint release), never throws after a
  commit (logs; the relay pushes later), relays with `skip locked`, counts `delay` from dispatch, and Redis keeps a
  `seen:<id>` marker for 7 days so a late re-push never runs a job twice. A transactional dispatch on Redis can't
  report `duplicate`; it says so in the result type. The client runs with the offline queue off. The guide states
  what `appendfsync` and failover can lose.
- **moveJobs (C12).** Drains the outbox first, inserts by id idempotently, moves expired running jobs as queued,
  and the guide orders it after every web instance runs the new config.
- **Admin (§2 and S1-S4).** Resources may have no entity when they bring `static dataAdapter`; their adapters are
  made outside `initializeOrm`, so a panel with Redis jobs and no ORM starts. The new `static authorize(user)`
  is checked in `getFilteredCapabilities`, **and** in navigation (`buildPanelMetadata`) and the schema endpoints,
  only for resources that define it. The jobs resources defer only to a declared permissions provider
  (`panel.permissionsProvider(name)`, a new opt-in the permissions plugin can set later); with none and no
  `admin.access`, everyone is denied. Retry and cancel are `.writes()` actions; the resources are not `readOnly`
  but have `canCreate/canDelete` false and an adapter that refuses create, update and delete; `exportable(false)`,
  no global search. The adapter never returns `data`, and returns `errorMessage` only with `errorMessages: true`.
- **Workers.** A `kratos_job_workers` row (Redis: hash) per worker with `last_seen_at`; the jobs page shows the
  workers and warns when none was seen in 5 minutes.
- **Job data.** Must be JSON. Validated at dispatch (on its JSON form, so a failure shows there) and again at run;
  the stored form is the input. At most 512 KB. MySQL stores it in `mediumtext`.
- **Binding and config.** A job belongs to the panel whose `jobs()` lists it; listed in none or two, `dispatch()`
  throws. `panel.jobs()` without arguments returns the manager only when jobs are configured; plugins add jobs
  with `panel.jobs().add(...)` from `register()`. Handlers run inside an ORM context bound to `ctx.em` and in
  `withLocale`.
- **start() split.** `boot()` = plugins, i18n, ORM, plugin boot, auth prune; `listen()` = adapter, views, media
  checks, admin SPA. `work()` never touches views or HTTP. With `runInProcess`, `stop()` drains the worker before
  closing the ORM; `work()` installs its own signal handlers.
- **Optional peer.** `test/optionalPeers.test.ts` also checks `@redis/client`, and no emitted `.d.ts` names it.
