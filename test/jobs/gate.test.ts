/**
 * jobs({ canRun }): workers that already run take nothing while the gate is closed. The mark in the
 * database: on SQLite, and on PostgreSQL and MySQL with TEST_POSTGRES_URL / TEST_MYSQL_URL.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Panel } from '../../src';
import { InMemoryHttpAdapter } from '../../src/http/testing';
import { getLogger } from '../../src/http/logger';
import { defineJob } from '../../src/jobs/defineJob';
import { JobManager } from '../../src/jobs/JobManager';
import { schedule } from '../../src/jobs/schedule';
import { MemoryJobStore } from '../../src/jobs/store/MemoryJobStore';
import { Worker } from '../../src/jobs/Worker';
import { newJob } from './storeContract';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async (check: () => boolean | Promise<boolean>, ms = 8_000) => {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (await check()) return;
		await sleep(20);
	}
	throw new Error('timed out');
};

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
	for (const fn of cleanup.splice(0).reverse()) await fn();
});

async function start(store: MemoryJobStore, config: any) {
	const manager = new JobManager({ getOrm: () => undefined, getLogger: () => getLogger(), panel: null }, config);
	await manager.boot(store);
	const worker = new Worker(manager, { pollInterval: 20, lease: '15s' });
	cleanup.push(() => worker.stop());
	return { manager, worker };
}

const databases: Array<[string, () => Promise<any>]> = [
	['sqlite', async () => ({ driver: (await import('@mikro-orm/sqlite')).SqliteDriver, dbName: ':memory:' })],
	...(process.env.TEST_POSTGRES_URL
		? ([
				[
					'postgresql',
					async () => ({
						driver: (await import('@mikro-orm/postgresql')).PostgreSqlDriver,
						clientUrl: process.env.TEST_POSTGRES_URL,
					}),
				],
			] as Array<[string, () => Promise<any>]>)
		: []),
	...(process.env.TEST_MYSQL_URL
		? ([
				[
					'mysql',
					async () => ({
						driver: (await import('@mikro-orm/mysql')).MySqlDriver,
						clientUrl: process.env.TEST_MYSQL_URL,
					}),
				],
			] as Array<[string, () => Promise<any>]>)
		: []),
];

describe.each(databases)('jobs({ canRun }) with a mark in the database, two workers: %s', (_name, config) => {
	/** A panel whose workers hold while `kratos_test_marks` has a row; `sql` runs a statement of its own. */
	async function app(jobs: any[], schedules: any[] = []) {
		const panel = Panel.make('admin')
			.httpAdapter(new InMemoryHttpAdapter())
			.adminClient(false)
			.orm(
				{ ...(await config()), entities: [], allowGlobalContext: true },
				{ migrate: false, updateSchema: true },
			)
			.jobs({
				jobs,
				schedules,
				canRun: async ({ em }) => (await em.execute('select name from kratos_test_marks')).length === 0,
			});
		await panel.start(0);
		cleanup.push(() => panel.stop({ closeDatabase: true }));
		const sql = (text: string) => (panel.getEm().fork() as any).execute(text);
		for (const table of ['kratos_test_marks', 'kratos_test_backup']) await sql(`drop table if exists ${table}`);
		for (const table of ['kratos_jobs', 'kratos_job_schedules', 'kratos_job_workers'])
			await sql(`delete from ${table}`);
		await sql('create table kratos_test_marks (name varchar(20))');
		return { panel, sql, hold: () => sql("insert into kratos_test_marks values ('restore')") };
	}
	async function workers(panel: Panel) {
		for (let i = 0; i < 2; i++) {
			const worker = new Worker(panel.getJobs(), { pollInterval: 20, lease: '15s' });
			await worker.start();
			cleanup.push(() => worker.stop());
		}
	}

	it('holds every running worker, schedules too, until the mark is gone', async () => {
		let ran = 0;
		const job = defineJob({ name: 'mail', handle: async () => void ran++ });
		const tick = defineJob({ name: 'tick', handle: async () => void ran++ });
		const { panel, sql, hold } = await app([job, tick], [schedule('every-second', tick).every('1s')]);
		await hold();
		await workers(panel);
		const { id } = await job.dispatch(undefined as any);
		await sleep(1_500); // past the schedule's first tick
		expect(ran).toBe(0);
		expect(await panel.getJobs().get(id)).toMatchObject({ state: 'queued', attempts: 0 });
		expect((await panel.getJobs().list()).total).toBe(1); // no tick was fired

		await sql('delete from kratos_test_marks');
		await until(async () => (await panel.getJobs().get(id))?.state === 'completed');
		await until(async () => (await panel.getJobs().list({ name: 'tick' })).total > 0);

		// Closing it again holds workers that were running jobs a moment ago
		await hold();
		await sleep(200);
		const later = await job.dispatch(undefined as any);
		await sleep(400);
		expect(await panel.getJobs().get(later.id)).toMatchObject({ state: 'queued', attempts: 0 });
	});

	it('jobs that a claim took just as the gate closed go back as they were, then each runs once', async () => {
		const runs: number[] = [];
		const job = defineJob<{ n: number }>({ name: 'mail', handle: async data => void runs.push(data.n) });
		const { panel, sql, hold } = await app([job]);
		const store = panel.getJobs().store();
		const claim = store.claim.bind(store);
		let taken = 0;
		store.claim = async (...args) => {
			const jobs = await claim(...args);
			if (jobs.length > 0 && taken === 0) {
				taken = jobs.length;
				await hold(); // between the gate's yes and the start of these jobs
			}
			return jobs;
		};
		const ids: string[] = [];
		for (let n = 0; n < 4; n++) ids.push((await job.dispatch({ n })).id);
		const before = await Promise.all(ids.map(id => panel.getJobs().get(id)));
		await workers(panel);
		await until(async () => taken > 0 && (await panel.getJobs().counts()).running === 0);
		await sleep(300);
		// The other worker may have started some before the mark was there: those are its own claims
		const waiting = (await Promise.all(ids.map(id => panel.getJobs().get(id)))).filter(j => j?.state === 'queued');
		expect(waiting.length).toBeGreaterThanOrEqual(taken);
		for (const j of waiting) {
			const was = before.find(b => b?.id === j!.id)!;
			expect(j).toMatchObject({ attempts: 0, releases: 0, runAt: was.runAt, leaseUntil: null });
			expect(runs).not.toContain((j!.data as any).n);
		}

		await sql('delete from kratos_test_marks');
		await until(async () => (await panel.getJobs().counts()).completed === 4);
		expect([...runs].sort()).toEqual([0, 1, 2, 3]);
	});

	it('a restored backup under running workers: jobs that ran already do not run again', async () => {
		const runs = new Map<number, number>();
		const job = defineJob<{ n: number }>({
			name: 'mail',
			handle: async data => void runs.set(data.n, (runs.get(data.n) ?? 0) + 1),
		});
		const { panel, sql, hold } = await app([job]);
		await workers(panel);
		for (let round = 0; round < 10; round++) {
			await hold();
			await sleep(60);
			const { id } = await job.dispatch({ n: round });
			await sql('create table kratos_test_backup as select * from kratos_jobs');
			await sql('delete from kratos_test_marks');
			await until(async () => (await panel.getJobs().get(id))?.state === 'completed');
			// The restore: the old rows and the mark come at once, while the workers keep claiming
			for (let tries = 0; ; tries++) {
				try {
					await (panel.getEm().fork() as any).transactional(async (tx: any) => {
						await tx.execute('delete from kratos_jobs');
						await tx.execute('insert into kratos_jobs select * from kratos_test_backup');
						await tx.execute("insert into kratos_test_marks values ('restore')");
					});
					break;
				} catch (error) {
					if (tries === 5) throw error; // a deadlock with a claim: again
				}
			}
			await sleep(100);
			expect(await panel.getJobs().get(id)).toMatchObject({ state: 'queued', attempts: 0 });
			expect(await panel.getJobs().cancel(id)).toBe('cancelled');
			await sql('drop table kratos_test_backup');
			await sql('delete from kratos_test_marks');
		}
		await sleep(200);
		expect([...runs.values()]).toEqual(Array(10).fill(1));
	}, 30_000);
});

describe('jobs({ canRun })', () => {
	it('a gate that closes while a claim is under way: the jobs go back as they were', async () => {
		let open = true;
		const store = new MemoryJobStore();
		const claim = store.claim.bind(store);
		let claims = 0;
		store.claim = async (...args) => {
			const jobs = await claim(...args);
			if (jobs.length > 0) {
				claims++;
				open = false; // the database was restored between the gate's yes and the claim
			}
			return jobs;
		};
		let ran = 0;
		const job = defineJob({ name: 'mail', handle: async () => void ran++ });
		const { worker } = await start(store, { jobs: [job], canRun: () => open });
		const runAt = new Date(Date.now() - 60_000);
		const queued = newJob({ name: 'mail', runAt });
		await store.enqueue(queued, Date.now());
		await worker.start();
		await until(async () => claims === 1 && (await store.get(queued.id))?.state === 'queued');
		await sleep(100);
		expect(ran).toBe(0);
		expect(claims).toBe(1);
		expect(await store.get(queued.id)).toMatchObject({ state: 'queued', attempts: 0, runAt });
	});

	it('leaves jobs of lost workers and old finished jobs alone while closed', async () => {
		let open = false;
		const store = new MemoryJobStore();
		const { worker } = await start(store, { canRun: () => open });
		const past = Date.now() - 90 * 86_400_000;
		const lost = newJob({ name: 'x', runAt: new Date(past), createdAt: new Date(past) });
		await store.enqueue(lost, past);
		await store.claim('dead', ['default'], 1, past, 1_000);
		const done = newJob({ name: 'x', runAt: new Date(past), createdAt: new Date(past) });
		await store.enqueue(done, past);
		await store.cancel(done.id, past);
		const [reap, prune] = [vi.spyOn(store, 'reap'), vi.spyOn(store, 'prune')];
		const pass = () =>
			Promise.all([
				(worker as any).ifOpen(() => (worker as any).reap()),
				(worker as any).ifOpen(() => (worker as any).prune()),
			]);
		await pass();
		expect(reap).not.toHaveBeenCalled();
		expect(prune).not.toHaveBeenCalled();
		open = true;
		await pass();
		expect((await store.get(lost.id))?.state).not.toBe('running');
		expect(await store.get(done.id)).toBeNull();
	});

	it('only true opens it: an error, no answer or another value holds the worker, and stop() still returns', async () => {
		for (const canRun of [
			() => {
				throw new Error('no such table');
			},
			async () => Promise.reject(new Error('database is gone')),
			() => undefined,
			() => 1,
			() => new Promise(() => undefined),
		] as any[]) {
			const store = new MemoryJobStore();
			let ran = 0;
			const job = defineJob({ name: 'mail', handle: async () => void ran++ });
			const { worker } = await start(store, { jobs: [job], canRun });
			const queued = newJob({ name: 'mail', runAt: new Date(Date.now() - 1_000) });
			await store.enqueue(queued, Date.now());
			await worker.start();
			await sleep(100);
			expect(ran).toBe(0);
			expect(await store.get(queued.id)).toMatchObject({ state: 'queued', attempts: 0 });
			await worker.stop();
		}
	}, 20_000);

	it('must be a function', () => {
		const host = { getOrm: () => undefined, getLogger: () => getLogger(), panel: null };
		expect(() => new JobManager(host, { canRun: true as any })).toThrow(/canRun/);
	});
});
