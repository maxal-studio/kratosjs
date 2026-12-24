import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteDriver } from '@mikro-orm/sqlite';
import { Panel } from '../../src';
import { InMemoryHttpAdapter } from '../../src/http/testing';
import { defineJob } from '../../src/jobs/defineJob';
import { schedule } from '../../src/jobs/schedule';
import { RetryLater, UnrecoverableError } from '../../src/jobs/errors';
import { newJob } from './storeContract';

const until = async (check: () => boolean | Promise<boolean>, ms = 10_000) => {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (await check()) return;
		await new Promise(r => setTimeout(r, 25));
	}
	throw new Error('timed out');
};

let panels: Panel[] = [];
afterEach(async () => {
	for (const p of panels) await p.stop({ closeDatabase: true });
	panels = [];
});

const redisUrl = process.env.TEST_REDIS_URL;
const drivers: Array<[string, () => any]> = [
	['database (sqlite)', () => 'database'],
	...(redisUrl
		? ([
				[
					'redis',
					() => ({ driver: 'redis', url: redisUrl, prefix: `kratos-test:${randomBytes(4).toString('hex')}` }),
				],
			] as Array<[string, () => any]>)
		: []),
];

describe.each(drivers)('jobs in a panel, %s driver, in-process worker', (_name, driver) => {
	async function startPanel(jobs: any[], extra: Record<string, unknown> = {}) {
		const adapter = new InMemoryHttpAdapter();
		const panel = Panel.make('admin')
			.httpAdapter(adapter)
			.adminClient(false)
			.orm(
				{ driver: SqliteDriver, dbName: ':memory:', entities: [], allowGlobalContext: true },
				{ migrate: false, updateSchema: true },
			)
			.jobs({ driver: driver(), jobs, runInProcess: { pollInterval: 50, lease: '15s' }, ...extra });
		await panel.start(0);
		panels.push(panel);
		return panel;
	}

	it('runs a dispatched job with its data, context and locale', async () => {
		const seen: any[] = [];
		const greet = defineJob<{ name: string }>({
			name: 'greet',
			handle: async (data, ctx) => {
				seen.push({ data, attempt: ctx.job.attempt, hasEm: !!ctx.em });
			},
		});
		const panel = await startPanel([greet]);
		const { id, duplicate } = await greet.dispatch({ name: 'Ada' });
		expect(duplicate).toBe(false);
		await until(async () => (await panel.getJobs().get(id))?.state === 'completed');
		expect(seen).toEqual([{ data: { name: 'Ada' }, attempt: 1, hasEm: true }]);
	});

	it('retries a failing job with backoff and fails it on its last try', async () => {
		let calls = 0;
		const flaky = defineJob({
			name: 'flaky',
			attempts: 2,
			backoff: 10,
			handle: async () => {
				calls++;
				throw new Error('boom');
			},
		});
		const panel = await startPanel([flaky]);
		const events: string[] = [];
		panel.getJobs().on('job.failed', e => void events.push(`failed:${e.final}`));
		const { id } = await flaky.dispatch(undefined as any);
		await until(async () => (await panel.getJobs().get(id))?.state === 'failed');
		const job = await panel.getJobs().get(id);
		expect(calls).toBe(2);
		expect(job?.attempts).toBe(2);
		expect(job?.errorMessage).toBe('boom');
		expect(events).toEqual(['failed:false', 'failed:true']);
		// Retry from the page puts it back with fresh tries
		expect(await panel.getJobs().retry(id)).toBe(true);
		await until(async () => (await panel.getJobs().get(id))?.state === 'failed' && calls === 4);
	});

	it('UnrecoverableError fails at once; RetryLater gives the try back', async () => {
		let later = 0;
		const once = defineJob({
			name: 'once',
			attempts: 5,
			handle: async () => {
				throw new UnrecoverableError('no');
			},
		});
		const wait = defineJob({
			name: 'wait',
			attempts: 1,
			handle: async () => {
				if (++later < 3) throw new RetryLater(20);
			},
		});
		const panel = await startPanel([once, wait]);
		const a = await once.dispatch(undefined as any);
		const b = await wait.dispatch(undefined as any);
		await until(async () => (await panel.getJobs().get(a.id))?.state === 'failed');
		await until(async () => (await panel.getJobs().get(b.id))?.state === 'completed');
		expect((await panel.getJobs().get(a.id))?.attempts).toBe(1);
		expect(later).toBe(3);
	});

	it('unique keys hold while queued; delay and cancel', async () => {
		const job = defineJob<{ n: number }>({ name: 'uniq', handle: async () => undefined });
		const panel = await startPanel([job]);
		const first = await job.dispatch({ n: 1 }, { delay: '1h', unique: { key: 'k' } });
		const second = await job.dispatch({ n: 2 }, { delay: '1h', unique: { key: 'k' } });
		expect(second).toEqual({ id: first.id, duplicate: true });
		expect(await panel.getJobs().cancel(first.id)).toBe('cancelled');
		const third = await job.dispatch({ n: 3 }, { unique: { key: 'k' } });
		expect(third.duplicate).toBe(false);
	});

	it('validates data at dispatch', async () => {
		const job = defineJob({
			name: 'typed',
			schema: {
				'~standard': {
					version: 1,
					vendor: 'test',
					validate: (v: any) =>
						typeof v?.n === 'number' ? { value: v } : { issues: [{ message: 'n must be a number' }] },
				},
			} as any,
			handle: async () => undefined,
		});
		await startPanel([job]);
		await expect(job.dispatch({ n: 'x' } as any)).rejects.toThrow(/n must be a number/);
	});

	it('fires a schedule and runs it once across two workers', async () => {
		let runs = 0;
		const tick = defineJob({ name: 'tick', handle: async () => void runs++ });
		const panel = await startPanel([], { schedules: [schedule('tick-every-second', tick).every('1s')] });
		const second = await panel.getJobs(); // same store: start a second worker on it
		const { Worker } = await import('../../src/jobs/Worker');
		const other = new Worker(second, { pollInterval: 50, lease: '15s' });
		await other.start();
		await new Promise(r => setTimeout(r, 3_500));
		await other.stop();
		const fired = (await panel.getJobs().list({ name: 'tick' } as any)).jobs.length;
		expect(fired).toBeGreaterThanOrEqual(2);
		expect(fired).toBeLessThanOrEqual(4);
		expect(runs).toBe((await panel.getJobs().list({ name: 'tick', state: 'completed' } as any)).jobs.length);
	});
});

describe.each(drivers)('dispatch inside a transaction, %s driver', (name, driver) => {
	it('a rollback drops the job; a commit keeps it', async () => {
		const ran: string[] = [];
		const job = defineJob<{ tag: string }>({ name: 'tx-job', handle: async data => void ran.push(data.tag) });
		const adapter = new InMemoryHttpAdapter();
		const panel = Panel.make('admin')
			.httpAdapter(adapter)
			.adminClient(false)
			.orm(
				{ driver: SqliteDriver, dbName: ':memory:', entities: [], allowGlobalContext: true },
				{ migrate: false, updateSchema: true },
			)
			.jobs({ driver: driver(), jobs: [job], runInProcess: { pollInterval: 50, lease: '15s' } });
		await panel.start(0);
		panels.push(panel);
		const orm = (panel as any)._ormManager.getOrm();
		await orm.em
			.fork()
			.transactional(async () => {
				await job.dispatch({ tag: 'rolled-back' });
				throw new Error('rollback');
			})
			.catch((e: Error) => {
				if (e.message !== 'rollback') throw e;
			});
		const committed = await orm.em.fork().transactional(async () => job.dispatch({ tag: 'committed' }));
		if (name === 'redis') expect(committed.deferred).toBe(true);
		await until(() => ran.includes('committed'));
		await new Promise(r => setTimeout(r, 300));
		expect(ran).toEqual(['committed']);
		expect((await panel.getJobs().get(committed.id))?.state).toBe('completed');
	});
});

describe.runIf(redisUrl)('the Redis outbox', () => {
	it('drops an unreadable row instead of holding up the jobs behind it', async () => {
		const ran: string[] = [];
		const job = defineJob<{ tag: string }>({ name: 'after-bad-row', handle: async d => void ran.push(d.tag) });
		const panel = Panel.make('admin')
			.httpAdapter(new InMemoryHttpAdapter())
			.adminClient(false)
			.orm(
				{ driver: SqliteDriver, dbName: ':memory:', entities: [], allowGlobalContext: true },
				{ migrate: false, updateSchema: true },
			)
			.jobs({
				driver: { driver: 'redis', url: redisUrl, prefix: `kratos-test:${randomBytes(4).toString('hex')}` },
				jobs: [job],
				runInProcess: { pollInterval: 50, lease: '15s' },
			});
		await panel.start(0);
		panels.push(panel);
		const orm = (panel as any)._ormManager.getOrm();
		// The oldest row is cut short (as a too-small column would leave it)
		await orm.em
			.fork()
			.execute(
				`insert into kratos_job_outbox (id, payload, created_at) values ('00000000000000000000000000', '{"id":"0', 0)`,
			);
		const committed = await orm.em.fork().transactional(async () => job.dispatch({ tag: 'behind' }));
		expect(committed.deferred).toBe(true);
		await until(() => ran.includes('behind'));
		const left = await orm.em.fork().execute('select count(*) as n from kratos_job_outbox');
		expect(Number(left[0].n)).toBe(0);
	});

	it('puts a job Redis refuses behind the others, and keeps it', async () => {
		const ran: string[] = [];
		const job = defineJob<{ tag: string }>({ name: 'after-refused', handle: async d => void ran.push(d.tag) });
		const panel = Panel.make('admin')
			.httpAdapter(new InMemoryHttpAdapter())
			.adminClient(false)
			.orm(
				{ driver: SqliteDriver, dbName: ':memory:', entities: [], allowGlobalContext: true },
				{ migrate: false, updateSchema: true },
			)
			.jobs({
				driver: { driver: 'redis', url: redisUrl, prefix: `kratos-test:${randomBytes(4).toString('hex')}` },
				jobs: [job],
				runInProcess: { pollInterval: 50, lease: '15s' },
			});
		await panel.start(0);
		panels.push(panel);
		const orm = (panel as any)._ormManager.getOrm();
		const bad = JSON.stringify({
			...newJob({ id: 'refused', name: 'after-refused' }),
			runAt: '+099999-01-01T00:00:00.000Z',
		});
		await orm.em
			.fork()
			.execute(`insert into kratos_job_outbox (id, payload, created_at) values ('refused', ?, 0)`, [bad]);
		await orm.em.fork().transactional(async () => job.dispatch({ tag: 'behind' }));
		await until(() => ran.includes('behind'));
		const left = await orm.em.fork().execute('select id from kratos_job_outbox');
		expect(left.map((r: any) => r.id)).toEqual(['refused']);
	});
});
