# Background jobs and schedules (5.2+)

Use jobs for anything a request shouldn't wait for: email, imports, webhooks out, reports,
calls to slow services. They are durable (stored), retried, visible on the admin's Jobs page,
and safe with many web and worker processes behind a load balancer.

## Define, register, dispatch

```ts
// src/jobs/index.ts
import { defineJob, schedule, UnrecoverableError } from '@maxal_studio/kratosjs';
import { z } from 'zod';

export const sendInvoice = defineJob({
	name: 'send-invoice', // stored with every job: never rename a job that has queued jobs
	schema: z.object({ invoiceId: z.number() }), // optional; validated at dispatch and again before run
	attempts: 5, // crashes count
	timeout: '2m',
	unique: data => `invoice:${data.invoiceId}`, // optional: one queued-or-running per key
	describe: data => `Invoice #${data.invoiceId}`, // the Jobs page shows this, never the data
	handle: async (data, ctx) => {
		const invoice = await ctx.em.findOne(Invoice, data.invoiceId); // ctx.em: a fresh fork
		if (!invoice) throw new UnrecoverableError('invoice gone'); // no retries
		if (invoice.sentAt) return; // at-least-once: make a second run harmless
		await mailer.send(invoice, { signal: ctx.signal }); // pass the signal on
		invoice.sentAt = new Date();
		await ctx.em.flush();
	},
});

export const jobs = [sendInvoice];
export const schedules = [schedule('nightly-report', buildReport).cron('0 3 * * *', { tz: 'Europe/Tirane' })];
```

```ts
panel.jobs({ jobs, schedules, runInProcess: process.env.JOBS_IN_PROCESS !== 'false' });
// separate worker process (src/worker.ts, `npm run worker`):
createPanel().work({ concurrency: 10 });
```

```ts
await sendInvoice.dispatch({ invoiceId: 12 });
await sendInvoice.dispatch({ invoiceId: 12 }, { delay: '10m', queue: 'mail', priority: 10 });
```

`kratosjs new` scaffolds `src/jobs/index.ts`, `src/worker.ts` and `npm run worker` (SQL apps);
`kratosjs make job SendInvoice` adds a job file. Add the new job to the `jobs` array.

## Rules

- **Handlers must be safe to run twice** (a worker can die after the work, before recording it).
  Check-then-act, upserts, `idempotencyKey: ctx.job.id` for payment APIs.
- Job data must be JSON (≤ 512 KB). Pass ids, not entities.
- Dispatch inside `em.transactional()` and the job rolls back with it. Database driver: same
  transaction. Redis driver: outbox row, `deferred: true`, unique checked after commit.
- `ctx.retryLater('10m')` re-queues without spending a try ("come back later" responses).
- A slow job is fine: the worker renews its lease. CPU-bound loops: call `await ctx.heartbeat()`.
- `ctx.signal` aborts on timeout, cancel, shutdown or lost lease. Honour it.
- A job's locale is the dispatcher's: `t()` inside answers in the user's language.

## Drivers

| Driver                     | Use                                                                                                                                                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `'database'` (default)     | SQL apps. PostgreSQL/MySQL: many machines. SQLite: one machine.                                                                                                                                                          |
| `{ driver: 'redis', url }` | high volume, MongoDB apps. `npm install @redis/client`. Redis must have `noeviction` + `appendonly yes`. The default `appendfsync everysec` can lose the last moments in a crash; `always` loses none. No Redis Cluster. |
| `'sync'`                   | tests/dev: runs at dispatch, errors reach the caller. Never production.                                                                                                                                                  |

Own migrations (`migrate: false`): add `jobsMigrations('database')`. Own ORM: add
`...jobsEntities('database')` to entities. MongoDB + database driver throws at start: use Redis.

## Holding the workers, restored backups (5.3+)

`jobs({ canRun: async ({ em }) => (await em.count(AppFlag, { name: 'jobs-held' })) === 0 })`: every
worker asks it before it takes jobs or fires schedules. Only `true` lets it go on; an error holds it.
Read shared state (database, Redis), never process memory. A restored database backup brings back
jobs that ran since: put the mark in the restored database before the app uses it, cancel what was
done already, then remove the mark.

## Admin pages

`kratos-jobs`, `kratos-job-schedules`, `kratos-job-workers`: **closed by default**. Open with
`jobs({ admin: { access: user => isOps(user) } })` or the permissions plugin (grant those slugs, and
the actions by name: `retry`, `cancel`; `pause`, `resume`, `runNow`; viewing alone grants none).
`admin: { freshAuth: true }` (5.3+) asks for a recent sign-in before these actions.
`admin: false` adds no pages. Error messages show only with `admin: { errorMessages: true }`.

## Testing

```ts
const fake = panel.getJobs().fake();
// …exercise the app…
fake.assertDispatched(sendInvoice, data => data.invoiceId === 12);
fake.assertNotDispatched(otherJob);
fake.restore();
```

Or `jobs({ driver: 'sync' })` to run them inline.

## Events

`panel.getJobs().on('job.failed', ({ job, error, final }) => …)`; also `job.started`,
`job.completed` (`durationMs`), `job.retrying`, `job.cancelled`, `worker.started`,
`worker.stopped`. They fire in the process that ran the job.
