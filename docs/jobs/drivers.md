# Choosing a jobs driver

Jobs are stored by a **driver**, chosen in configuration only: the same jobs, schedules, admin
pages and tests run on every driver.

```ts
panel.jobs({ jobs }); // 'database' (the default): the app's SQL database
panel.jobs({ jobs, driver: { driver: 'redis', url: process.env.REDIS_URL } });
panel.jobs({ jobs, driver: 'sync' }); // run at dispatch: development and tests only
```

## Database (default)

Jobs live in the app's own database, in three tables KratosJs creates with its migrations, like
the auth tables: `kratos_jobs`, `kratos_job_schedules` and `kratos_job_workers`.

- **PostgreSQL and MySQL 8+** (MariaDB 10.6+ should work the same; the test suite does not cover it): workers claim with `for update skip locked`, so any
  number of workers on any number of machines share the queue without waiting on each other.
- **SQLite**: one machine only (it is one file). Writes take turns; fine for small apps and
  development, not for several web servers.
- MongoDB is not supported by the database driver: use Redis.
- A dispatch inside a transaction is written in that transaction (rolled back with it).
- Apps that run their own migrations (`panel.orm(config, { migrate: false })`) add
  `jobsMigrations('database')` to their list; apps that build their own ORM
  (`panel.orm(existingOrm)`) add `...jobsEntities('database')` to its entities.
- Nothing else to run or pay for.

## Redis

```bash
npm install @redis/client
```

```ts
panel.jobs({ jobs, driver: { driver: 'redis', url: process.env.REDIS_URL, prefix: 'myapp:jobs' } });
```

- For high volume, many workers, or a database you'd rather keep jobs out of. Works with
  MongoDB apps and apps without a database.
- Every change is one Lua script, so claims, leases, tries, unique keys and schedules hold
  across processes exactly as on the database driver.
- **Configure Redis to keep jobs**: `maxmemory-policy noeviction` (otherwise Redis may delete
  jobs when memory runs out) and `appendonly yes` (otherwise jobs queued since the last snapshot
  are lost when Redis restarts). KratosJs warns at start when it can read either setting.
  Managed Redis: pick a plan with persistence.
- Tested on Redis 7.4 and 8.6, killed and restarted under load. Valkey, KeyDB, Dragonfly and
  managed services speak the same protocol but were **not** tested. Standalone Redis (or a primary with replicas). Redis Cluster is not supported yet: all keys
  share one hash tag, `{prefix}`, so they would all sit on one node anyway.
- **Transactions**: a dispatch inside a SQL transaction is written to the `kratos_job_outbox`
  table in it, and every process moves committed rows to Redis (within a second, usually at
  once). The dispatch answers `deferred: true`; its unique key is checked when it reaches Redis.
  A row moved twice (a process stopped in between) is enqueued once. MongoDB apps have no
  outbox: dispatch after the transaction.
- The Jobs page sorts by creation time only, and its search scans the newest 10,000 jobs.
- During a Redis outage dispatches fail at once (they don't queue up in memory); workers retry
  with a growing pause.

### When Redis fails

| What happens                                                 | What you see                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Redis is killed, with `appendonly yes`                       | Accepted jobs run after the restart, except possibly those of the last moments (up to about 2 s when the disk is slow): with the default `appendfsync everysec` Redis confirms writes before they are on disk. `appendfsync always` loses none, and makes every dispatch wait for the disk. |
| Redis restarts without persistence                           | Jobs since the last snapshot are gone, and running ones are aborted. Workers write the schedules back within about 30 s; a paused schedule comes back running.                                                                                                                              |
| The connection goes silent (failover, a NAT that dropped it) | Commands fail after 10 s and a new connection is opened. A `dispatch` that threw may still have stored its job: use `unique` where that matters.                                                                                                                                            |
| Memory is full, `noeviction`                                 | `dispatch` throws and stores nothing. Running jobs keep their lease and finish, waiting jobs run, and a new worker can start.                                                                                                                                                               |
| Memory is full, any other policy                             | Redis deletes jobs without telling anyone. The others go on, also those with the same unique key or schedule. Use `noeviction`.                                                                                                                                                             |

## Sync

`driver: 'sync'` runs each job at dispatch, in the caller, once: no store, no delay, no retries,
no uniqueness, no transaction; an error reaches the caller. Schedules don't fire and
`panel.work()` refuses to start. KratosJs warns when it is used with `NODE_ENV=production`.

## Differences at a glance

|                                 | Database (PostgreSQL/MySQL) | Database (SQLite)  | Redis                          |
| ------------------------------- | --------------------------- | ------------------ | ------------------------------ |
| Several machines                | yes                         | no                 | yes                            |
| Dispatch in a transaction       | in the transaction          | in the transaction | through the outbox (SQL apps)  |
| Unique key checked              | at dispatch                 | at dispatch        | at dispatch (outbox: at relay) |
| Jobs page sort / search         | any column / all jobs       | any column / all   | creation time / newest 10,000  |
| Survives a restart of the store | yes                         | yes                | with `appendonly yes`          |
| Extra service                   | no                          | no                 | Redis                          |

## Moving between drivers

Switching is a configuration change; jobs are not copied between stores.

1. Deploy the new driver to the web processes and new workers. New jobs go to the new store.
2. Keep one worker on the old driver until the old store is empty (the Jobs page of an old
   deployment, or `select count(*) from kratos_jobs where state in ('queued', 'running')`).
   Schedules are written to the new store by the new workers at start.
3. Stop the old worker. On the database, the `kratos_job*` tables can then be dropped.

Jobs that failed for good stay in the old store; retry them before switching if you need them.
