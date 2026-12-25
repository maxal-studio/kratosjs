# Background jobs

Background jobs run work outside the request that asks for it: sending email, importing a
file, calling a slow service, building a report. A request **dispatches** a job and answers at
once; a **worker** runs it, retries it when it fails, and keeps a record you can see on the
admin's Jobs page.

Jobs work the same with any number of web and worker processes behind a load balancer: every
decision (who runs a job, when it is retried, whether a schedule fired) is made in the shared
store, never in one process's memory.

## A first job

```ts
// src/jobs/index.ts
import { defineJob, schedule } from '@maxal_studio/kratosjs';
import { z } from 'zod';

export const sendInvoice = defineJob({
	name: 'send-invoice',
	schema: z.object({ invoiceId: z.number() }), // optional: types and validates the data
	attempts: 5,
	timeout: '2m',
	describe: data => `Invoice #${data.invoiceId}`, // shown on the Jobs page instead of the data
	handle: async (data, ctx) => {
		const invoice = await ctx.em.findOneOrFail(Invoice, data.invoiceId);
		if (invoice.sentAt) return; // already done: a job can run more than once (see below)
		await mailer.send(invoice);
		invoice.sentAt = new Date();
		await ctx.em.flush();
	},
});

export const jobs = [sendInvoice];
export const schedules = [schedule('nightly-report', buildReport).cron('0 3 * * *', { tz: 'Europe/Tirane' })];
```

```ts
// src/panel.ts
import { jobs, schedules } from './jobs';

panel.jobs({ jobs, schedules, runInProcess: process.env.JOBS_IN_PROCESS !== 'false' });
```

Dispatch from anywhere once the panel started (a hook, an action, a route):

```ts
await sendInvoice.dispatch({ invoiceId: 12 });
await sendInvoice.dispatch({ invoiceId: 12 }, { delay: '10m' }); // or { at: new Date(...) }
await sendInvoice.dispatch({ invoiceId: 12 }, { queue: 'mail', priority: 10, attempts: 3 });
```

`kratosjs new` sets all of this up (`src/jobs/index.ts`, `src/worker.ts`, `npm run worker`), and
`kratosjs make job SendInvoice` writes a new job file.

## Running jobs: workers

A worker claims due jobs, runs them, and fires schedules. Two ways to run one:

- **In the web process**: `jobs({ runInProcess: true })` (the scaffold's default). Every web
  process also runs jobs. Fine for small apps and development, and safe behind a load balancer.
- **Separate worker processes**: set `JOBS_IN_PROCESS=false` and run `npm run worker`, which is
  `src/worker.ts`:

    ```ts
    import { createPanel } from './panel';
    createPanel().work({ concurrency: 10, queues: ['default', 'mail'] });
    ```

    Run as many as you need, on as many machines. A worker serves no HTTP; on `SIGTERM` or
    `SIGINT` its running jobs get `shutdownTimeout` (25 s) to finish, the rest go back to the
    queue without spending a try, then it exits. A worker may use another database role than the
    web process (it needs to read and write the `kratos_job*` tables and whatever its jobs touch).

Worker options (`work(options)`, `runInProcess: { ... }` or `jobs({ worker: { ... } })`):

| Option            | Default       | What                                                                                                                                       |
| ----------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `concurrency`     | `5`           | Jobs this worker runs at once                                                                                                              |
| `queues`          | `['default']` | Queues it takes jobs from                                                                                                                  |
| `lease`           | `'60s'`       | How long a claim holds without a heartbeat (at least 15 s); renewed every third of it; a job whose renewals fail is aborted at lease − 5 s |
| `pollInterval`    | `'1s'`        | How often an idle worker looks for due jobs                                                                                                |
| `shutdownTimeout` | `'25s'`       | How long running jobs may finish on stop                                                                                                   |
| `settleTimeout`   | `'30s'`       | How long an aborted handler may take to return before it is abandoned                                                                      |
| `schedules`       | `true`        | Fire schedules from this worker                                                                                                            |

## What happens to a job

A job is `queued` (a delayed job is queued with a later run time), `running`, then `completed`,
`failed` or `cancelled`.

- **A try is spent when a worker claims the job**, so a worker that crashes mid-job has spent
  it. Once `attempts` are used up (default 5) the job fails for good, with the error kept.
- **Retries wait**: 1 minute, then ×4 each try up to 1 hour, with jitter so a burst of failures
  spreads out. Set `backoff` to a number of ms, a list (`[1000, 5000, 30000]`) or a function
  `(attempt, error) => ms`. `giveUpAfter: '1d'` stops retrying a day after dispatch.
- **One run at a time**: a job's claim is a lease that the worker renews (every third of
  `lease`). A slow job keeps its lease as long as its worker is alive; it is not taken for a
  dead one. If the worker dies, the lease runs out and another worker puts the job back (a
  crash counts as a try) after the backoff. A worker that could not renew a lease in time
  (store unreachable, event loop blocked) aborts that job itself, before anyone else can take it.
- **An outage spends no tries on waiting jobs**: while the store is unreachable, workers cannot
  claim, so no tries are spent; they retry with a growing pause and carry on when it comes back.
  Jobs that were running when it went away are another matter: their leases can't be renewed,
  so their workers abort them, and when the store is back they are retried like a crash (a try
  spent). A job that finished during the outage but couldn't record it runs again too.
- **One failing job holds up no other**: every job has its own tries and run time.
- `throw new UnrecoverableError('...')` fails the job at once; invalid data (`JobDataError`) too.
- `ctx.retryLater('10m')` (or `throw new RetryLater('10m')`) puts the job back without spending
  the try: for "the partner API says come back later" (at most 100 times).
- `timeout` aborts `ctx.signal` and fails the try with `JobTimeout`. Pass `ctx.signal` to
  `fetch` and other calls so they stop. A handler that ignores it keeps its worker slot until it
  returns, but after `settleTimeout` (30 s) the worker stops renewing its lease: the lease then
  runs out, and the job can be run by another worker while the first handler is still going.
  Honour the signal.
- `ctx.heartbeat()` renews the lease at once: for a long CPU-bound loop that starves the event
  loop.

### At least once: make handlers safe to repeat

A job can run more than once: a worker can die after the work is done but before it records
that. Write handlers so a second run does no harm: check whether the work is done
(`if (invoice.sentAt) return`), use upserts, pass an idempotency key to payment providers
(`idempotencyKey: ctx.job.id`).

## Unique jobs

```ts
// Only one queued-or-running "sync" per account; a second dispatch returns the first one
const { id, duplicate } = await syncAccount.dispatch({ accountId: 7 }, { unique: { key: 'account:7' } });

// Per job: a key from the data on every dispatch
defineJob({ name: 'sync-account', unique: data => `account:${data.accountId}`, handle });

// Held only until the job starts (a new one may queue while it runs)
{ unique: { key: 'account:7', while: 'queued' } }
// Held for 10 minutes from dispatch, whatever the job does (debounce)
{ unique: { key: 'account:7', for: '10m' } }
```

Uniqueness is checked in the store, so it holds across all processes.

## Transactions

Dispatch inside a MikroORM transaction and the job is part of it: if the transaction rolls
back, the job was never queued.

```ts
await em.transactional(async () => {
	const order = em.create(Order, data);
	await sendConfirmation.dispatch({ orderId: order.id }); // rolled back with the order
});
```

With the database driver the job is written in the transaction. With the Redis driver it is
written to the `kratos_job_outbox` table in the transaction and moved to Redis after the commit
(the result says `deferred: true`, and its unique key is checked then).

## Schedules

```ts
schedule('nightly-report', buildReport).cron('0 3 * * *', { tz: 'Europe/Tirane' });
schedule('poll-feed', pollFeed, { feed: 'news' }).every('5m');
```

- Cron has five fields, names (`mon`, `jan`), `@daily`/`@hourly`/`@weekly`/`@monthly`/`@yearly`.
  Without `tz` it is UTC.
- Daylight saving time: a time that happens twice (fall back) runs once, on the first; a time
  that does not exist (spring forward) runs at the first moment after the gap. Wildcard-hour
  expressions (`*/15 * * * *`) run in both copies of the repeated hour.
- One schedule fires once per tick across all workers.
- `missed: 'once'` (default): after downtime the latest missed tick runs once. `'skip'`: missed
  ticks don't run. `overlap: false` (default): a tick is skipped while the previous run of the
  schedule is still queued or running.
- The Schedules page pauses, resumes and runs a schedule now (a paused one has to be resumed first). A deploy that changes a schedule's
  expression updates it when the new version's workers start (and starts its timing over); a
  worker whose code has another expression leaves the schedule alone. During a rolling deploy an
  old worker that restarts writes the old expression back, until the last old one is gone.

## Holding the workers

`canRun` is a gate that every worker asks before it takes jobs. Only `true` lets it go on:

```ts
panel.jobs({
	jobs,
	canRun: async ({ em }) => (await em.count(AppFlag, { name: 'jobs-held' })) === 0,
});
```

While the gate is closed, a worker claims nothing, fires no schedule and leaves the jobs in the
store as they are, also those of workers that died. Jobs that are running already go on. Requests
can still dispatch: those jobs wait. When the gate opens, work goes on within a second or two.

- Read the answer from a place every worker sees (the database, Redis), not from memory or an
  environment variable: then one change holds the workers on every machine.
- An error, or no answer within 10 seconds, counts as no. The worker logs when it is held, why, and
  when it goes on.
- It is asked about once a second or more by each worker, so keep it to a small query. `em` is a
  fresh EntityManager each time.
- It is asked again after a claim, before the jobs start. If it closed in between, they go back
  without spending a try.
- The sync driver doesn't ask it.

### Restoring a database backup

A backup brings back jobs that have run since it was made, and they would **run again**: mails,
payments, deletions. Hold the workers until you have looked:

1. Restore into a **new** database and add the mark that `canRun` looks for there. Then point the
   app at that database. If you restore over the live one, the restore overwrites a mark kept in it:
   keep the mark somewhere else (Redis, for example) and set it before you start.
2. Start the app and look at the queued and running jobs on the Jobs page, or with
   `panel.getJobs().list({ state: 'queued' })`. Cancel those whose work was done after the backup.
   Jobs that were running when the backup was made are retried like after a crash.
3. A schedule whose tick is overdue runs once, unless it says `missed: 'skip'`. Pause those that
   should wait.
4. Remove the mark.

With the Redis driver the jobs are in Redis, so this is about restoring Redis; a database backup
only brings back dispatches that were waiting in `kratos_job_outbox`.

## The admin pages

`jobs()` adds three pages to the admin: **Jobs** (filter by state, retry, cancel), **Schedules**
(pause, resume, run now) and **Workers** (which workers are alive).

They are **closed by default**. Open them with:

```ts
panel.jobs({ jobs, admin: { access: user => user.email === 'ops@example.com' } });
```

or let the permissions plugin decide (it then lists `kratos-jobs`, `kratos-job-schedules` and
`kratos-job-workers` like any resource). `admin: false` adds no pages.

With the permissions plugin the actions are granted by name, as for every resource: `retry` and
`cancel` on `kratos-jobs`; `pause`, `resume` and `runNow` on `kratos-job-schedules`. A role that
may only view a page sees no action there and can't run one. Without the plugin, whoever `admin.access` lets
in may use the actions too. Either way, `panel.registerActionAccessCheckHook(...)` can refuse more:
every such hook has a say, and all must allow the action.

Ask for a recent sign-in (or a confirmation) before any of these actions with `freshAuth`:

```ts
panel.jobs({ jobs, admin: { freshAuth: true } }); // the panel's defaults
panel.jobs({ jobs, admin: { freshAuth: { within: '2m', methods: ['totp'] } } });
```

Job data is never shown: only its name, state, tries, times and `describe(data)`. Error names
are shown; error messages only with `admin: { errorMessages: true }` (messages can carry data).
To keep error messages out of the store altogether, set `jobs({ storeErrorMessages: false })`:
failed tries then keep the error's name only. Logs carry error names only either way.

## Events and locale

```ts
const jobs = panel.getJobs();
jobs.on('job.failed', ({ job, error, final }) => final && alertOps(job.name, error.name));
jobs.on('job.completed', ({ job, durationMs }) => metrics.timing(job.name, durationMs));
```

Events: `job.started`, `job.completed`, `job.retrying`, `job.failed` (`final` on the last try),
`job.cancelled`, `worker.started`, `worker.stopped`. They fire in the process where it happened
(a worker's events in that worker).

A job runs in the locale it was dispatched in: `t()` in a handler answers in the user's
language. Pass `{ locale: 'sq' }` to choose another.

## Testing

```ts
const fake = panel.getJobs().fake();
await request.post('/orders', order);
fake.assertDispatched(sendConfirmation, data => data.orderId === 1);
fake.restore();
```

`jobs({ driver: 'sync' })` runs each job at dispatch, in the caller, once (no store, no retries,
no delays, errors reach the caller): handy in tests and development. Not for production.

## Housekeeping

Finished jobs are deleted after `retention`: completed 24 h, cancelled 7 days, failed 30 days
(`jobs({ retention: { failed: '90d' } })`). A job whose unique window is still open is kept until
it closes.

## Next

- [Choosing a driver](./drivers): the database or Redis, their differences, moving between them.
