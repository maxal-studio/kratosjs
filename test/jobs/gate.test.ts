/** jobs({ canRun }): workers that already run take nothing while the gate is closed. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SqliteDriver } from '@mikro-orm/sqlite';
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

describe('jobs({ canRun })', () => {
	it('holds every running worker, schedules too, until the shared mark is gone', async () => {
		let ran = 0;
		const job = defineJob({ name: 'mail', handle: async () => void ran++ });
		const tick = defineJob({ name: 'tick', handle: async () => void ran++ });
		const panel = Panel.make('admin')
			.httpAdapter(new InMemoryHttpAdapter())
			.adminClient(false)
			.orm(
				{ driver: SqliteDriver, dbName: ':memory:', entities: [], allowGlobalContext: true },
				{ migrate: false, updateSchema: true },
			)
			.jobs({
				jobs: [job, tick],
				schedules: [schedule('every-second', tick).every('1s')],
				canRun: async ({ em }) =>
					(await em.getConnection().execute("select 1 from marks where name = 'restore'")).length === 0,
			});
		await panel.start(0);
		cleanup.push(() => panel.stop({ closeDatabase: true }));
		const db = panel.getEm().getConnection() as any;
		await db.execute('create table marks (name varchar(20))');
		await db.execute("insert into marks values ('restore')");
		for (let i = 0; i < 2; i++) {
			const worker = new Worker(panel.getJobs(), { pollInterval: 20, lease: '15s' });
			await worker.start();
			cleanup.push(() => worker.stop());
		}
		const { id } = await job.dispatch(undefined as any);
		await sleep(1_500); // past the schedule's first tick
		expect(ran).toBe(0);
		expect(await panel.getJobs().get(id)).toMatchObject({ state: 'queued', attempts: 0 });
		expect((await panel.getJobs().list()).total).toBe(1); // no tick was fired

		await db.execute('delete from marks');
		await until(async () => (await panel.getJobs().get(id))?.state === 'completed');
		await until(async () => (await panel.getJobs().list({ name: 'tick' })).total > 0);

		// Closing it again holds workers that were running jobs a moment ago
		await db.execute("insert into marks values ('restore')");
		await sleep(200);
		const later = await job.dispatch(undefined as any);
		await sleep(400);
		expect(await panel.getJobs().get(later.id)).toMatchObject({ state: 'queued', attempts: 0 });
	});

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
