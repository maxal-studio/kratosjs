/**
 * The contract every job store passes (memory, database on each dialect, redis). A store under
 * test is shared by several "processes" the way a real deployment shares it: the tests call it
 * concurrently and check that exactly one caller wins every race.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newJobId } from '../../src/jobs/ids';
import type { JobStore } from '../../src/jobs/store/JobStore';
import type { NewJob } from '../../src/jobs/types';

export interface StoreHarness {
	store: JobStore;
	/** Empty every table / key of the store. */
	reset(): Promise<void>;
	close(): Promise<void>;
	/** Run `fn` in a transaction and roll it back; `em` is passed to `enqueue`. Database only. */
	rollback?(fn: (em: unknown) => Promise<void>): Promise<void>;
}

const T0 = 1_800_000_000_000; // a fixed "now" for the store's clock
const LEASE = 30_000;

export function newJob(overrides: Partial<NewJob> = {}): NewJob {
	return {
		id: newJobId(),
		name: 'send-mail',
		queue: 'default',
		data: { to: 'a@example.com' },
		priority: 0,
		maxAttempts: 3,
		runAt: new Date(T0),
		createdAt: new Date(T0),
		uniqueKey: null,
		uniqueUntil: null,
		uniqueWhile: null,
		locale: null,
		schedule: null,
		giveUpAt: null,
		...overrides,
	};
}

export function jobStoreContract(name: string, make: () => Promise<StoreHarness>): void {
	describe(`job store contract: ${name}`, () => {
		let h: StoreHarness;
		let store: JobStore;
		// In a hook, not at collection: a skipped suite must not open its database
		beforeAll(async () => {
			h = await make();
			store = h.store;
		});

		/** `claim` with the result shaped as before: `{ jobs }`. */
		const claim = async (...args: Parameters<JobStore['claim']>) => ({ jobs: await store.claim(...args) });
		const beat = async (id: string, token: string, now: number, lease = LEASE, worker = 'A') =>
			(await store.heartbeat(worker, [{ id, token }], now, lease)).get(id)!;
		const reapNow = (now: number, delay = 0) => store.reap(now, () => delay);

		beforeEach(async () => {
			await h.reset();
			store = h.store;
		});

		afterAll(async () => {
			await h.close();
		});

		it('claims a due job: running, one try spent, a lease and a token', async () => {
			const job = newJob();
			expect(await store.enqueue(job, T0)).toEqual({ id: job.id, duplicate: false });
			const { jobs } = await claim('w1', ['default'], 5, T0, LEASE);
			expect(jobs).toHaveLength(1);
			const [claimed] = jobs;
			expect(claimed).toMatchObject({
				id: job.id,
				state: 'running',
				attempts: 1,
				workerId: 'w1',
				data: job.data,
			});
			expect(claimed.claimToken).toBeTruthy();
			expect(claimed.leaseUntil?.getTime()).toBe(T0 + LEASE);
			expect((await claim('w2', ['default'], 5, T0, LEASE)).jobs).toHaveLength(0);
		});

		it('keeps delayed jobs and other queues out, and takes higher priority first', async () => {
			await store.enqueue(newJob({ runAt: new Date(T0 + 10_000) }), T0);
			await store.enqueue(newJob({ queue: 'mail' }), T0);
			const low = newJob({ priority: 0, runAt: new Date(T0 - 10) });
			const high = newJob({ priority: 5 });
			await store.enqueue(low, T0);
			await store.enqueue(high, T0);
			const { jobs } = await claim('w1', ['default'], 1, T0, LEASE);
			expect(jobs.map(j => j.id)).toEqual([high.id]);
			expect((await claim('w1', ['default'], 5, T0, LEASE)).jobs.map(j => j.id)).toEqual([low.id]);
			expect((await claim('w1', ['default'], 5, T0 + 10_000, LEASE)).jobs).toHaveLength(1);
			expect((await claim('w1', ['mail'], 5, T0, LEASE)).jobs).toHaveLength(1);
		});

		it('gives each job to exactly one of several workers claiming at once', async () => {
			const ids = new Set<string>();
			for (let i = 0; i < 30; i++) {
				const job = newJob();
				ids.add(job.id);
				await store.enqueue(job, T0);
			}
			const results = await Promise.all(
				Array.from({ length: 6 }, (_, w) => claim(`w${w}`, ['default'], 8, T0, LEASE)),
			);
			const claimed = results.flatMap(r => r.jobs.map(j => j.id));
			expect(new Set(claimed).size).toBe(claimed.length);
			// Every job is claimed by now or on the next round, none twice
			const rest = await claim('late', ['default'], 50, T0, LEASE);
			const all = [...claimed, ...rest.jobs.map(j => j.id)];
			expect(new Set(all)).toEqual(ids);
			for (const r of results) for (const j of r.jobs) expect(j.attempts).toBe(1);
		});

		it('undoes a claim whose answer was lost: its jobs wait again with their try back', async () => {
			const lost = newJob({ maxAttempts: 1, runAt: new Date(T0 - 5) });
			const other = newJob();
			await store.enqueue(lost, T0);
			await store.claim('A', ['default'], 1, T0, LEASE, 'lost-token');
			await store.enqueue(other, T0);
			const [kept] = await store.claim('A', ['default'], 1, T0, LEASE, 'kept-token');
			expect(await store.unclaim('B', 'lost-token', T0)).toBe(0); // another worker's
			expect(await store.unclaim('A', 'lost-token', T0)).toBe(1);
			expect(await store.unclaim('A', 'lost-token', T0)).toBe(0);
			expect(await store.get(lost.id)).toMatchObject({ state: 'queued', attempts: 0, runAt: new Date(T0 - 5) });
			expect(await store.complete(kept.id, kept.claimToken, T0)).toBe(true);
			const [again] = await store.claim('B', ['default'], 5, T0, LEASE);
			expect(again).toMatchObject({ id: lost.id, attempts: 1 });
		});

		it('adds only missing schedules when asked to', async () => {
			await store.syncSchedules([{ name: 'a', job: 'j', spec: 'every:2000', nextRunAt: T0 }], T0);
			const mine = ['a', 'b'].map(name => ({ name, job: 'j', spec: 'every:1000', nextRunAt: T0 + 9 }));
			await store.syncSchedules(mine, T0, { onlyMissing: true });
			expect((await store.listSchedules()).map(s => [s.name, s.spec])).toEqual([
				['a', 'every:2000'],
				['b', 'every:1000'],
			]);
		});

		it('fences a claim whose lease ran out: the old worker can no longer write', async () => {
			const job = newJob();
			await store.enqueue(job, T0);
			const [a] = (await claim('A', ['default'], 1, T0, LEASE)).jobs;
			// Not yet expired: nobody else gets it, the reaper leaves it
			expect(await reapNow(T0 + LEASE - 1)).toHaveLength(0);
			expect((await claim('B', ['default'], 1, T0 + LEASE - 1, LEASE)).jobs).toHaveLength(0);
			const reaped = await reapNow(T0 + LEASE, 1000);
			expect(reaped.map(r => [r.job.id, r.outcome, r.job.errorName])).toEqual([
				[job.id, 'retrying', 'WorkerLost'],
			]);
			// Crash re-runs wait for their backoff
			expect((await claim('B', ['default'], 1, T0 + LEASE + 999, LEASE)).jobs).toHaveLength(0);
			const [b] = (await claim('B', ['default'], 1, T0 + LEASE + 1000, LEASE)).jobs;
			expect(b).toMatchObject({ id: job.id, attempts: 2, workerId: 'B' });
			expect(b.claimToken).not.toBe(a.claimToken);
			expect(await beat(job.id, a.claimToken, T0 + LEASE + 1)).toMatchObject({ held: false });
			expect(await store.complete(job.id, a.claimToken, T0 + LEASE + 1)).toBe(false);
			expect(await store.fail(job.id, a.claimToken, T0 + LEASE + 1, { name: 'E', message: 'm' }, T0)).toBe(false);
			expect(await store.release(job.id, a.claimToken, T0, T0, true, true)).toBe(false);
			expect((await store.get(job.id))!.attempts).toBe(2);
			expect(await store.complete(job.id, b.claimToken, T0 + LEASE + 2)).toBe(true);
			expect((await store.get(job.id))!.state).toBe('completed');
		});

		it('keeps a slow job: heartbeats extend the lease', async () => {
			const job = newJob();
			await store.enqueue(job, T0);
			const [a] = (await claim('A', ['default'], 1, T0, LEASE)).jobs;
			expect(await beat(job.id, a.claimToken, T0 + LEASE - 1000)).toEqual({ held: true, cancelRequested: false });
			expect(await reapNow(T0 + LEASE + 1000)).toHaveLength(0);
			expect((await claim('B', ['default'], 1, T0 + LEASE + 1000, LEASE)).jobs).toHaveLength(0);
		});

		it('fails a job whose worker died on its last try (WorkerLost)', async () => {
			const job = newJob({ maxAttempts: 1 });
			await store.enqueue(job, T0);
			await claim('A', ['default'], 1, T0, LEASE);
			const reaped = await reapNow(T0 + LEASE);
			expect(reaped.map(r => [r.job.id, r.outcome])).toEqual([[job.id, 'failed']]);
			expect(await store.get(job.id)).toMatchObject({ state: 'failed', errorName: 'WorkerLost', attempts: 1 });
			// Reported once
			expect(await reapNow(T0 + 2 * LEASE)).toHaveLength(0);
		});

		it('cancels a job whose lease ran out after a cancel request', async () => {
			const job = newJob();
			await store.enqueue(job, T0);
			await claim('A', ['default'], 1, T0, LEASE);
			await store.cancel(job.id, T0);
			expect((await reapNow(T0 + LEASE)).map(r => r.outcome)).toEqual(['cancelled']);
			expect((await store.get(job.id))!.state).toBe('cancelled');
		});

		it('lets only one of several reapers act on a lost job', async () => {
			const job = newJob();
			await store.enqueue(job, T0);
			await claim('A', ['default'], 1, T0, LEASE);
			const results = await Promise.all(Array.from({ length: 4 }, () => reapNow(T0 + LEASE)));
			expect(results.flat()).toHaveLength(1);
		});

		it('retries a failed try later and keeps the last error; fails for good on null', async () => {
			const job = newJob();
			await store.enqueue(job, T0);
			const [a] = (await claim('A', ['default'], 1, T0, LEASE)).jobs;
			expect(
				await store.fail(job.id, a.claimToken, T0 + 5, { name: 'TypeError', message: 'boom' }, T0 + 1000),
			).toBe(true);
			expect(await store.get(job.id)).toMatchObject({
				state: 'queued',
				errorName: 'TypeError',
				errorMessage: 'boom',
			});
			expect((await claim('A', ['default'], 1, T0 + 999, LEASE)).jobs).toHaveLength(0);
			const [b] = (await claim('A', ['default'], 1, T0 + 1000, LEASE)).jobs;
			expect(b.attempts).toBe(2);
			expect(
				await store.fail(job.id, b.claimToken, T0 + 2000, { name: 'TypeError', message: 'again' }, null),
			).toBe(true);
			const stored = await store.get(job.id);
			expect(stored).toMatchObject({ state: 'failed', attempts: 2, errorMessage: 'again' });
			expect(stored!.finishedAt?.getTime()).toBe(T0 + 2000);
		});

		it('gives the try back on release (retryLater, shutdown)', async () => {
			const job = newJob();
			await store.enqueue(job, T0);
			const [a] = (await claim('A', ['default'], 1, T0, LEASE)).jobs;
			expect(await store.release(job.id, a.claimToken, T0, T0 + 500, true, true)).toBe(true);
			expect(await store.get(job.id)).toMatchObject({ state: 'queued', attempts: 0, releases: 1 });
			const [b] = (await claim('A', ['default'], 1, T0 + 500, LEASE)).jobs;
			expect(b.attempts).toBe(1);
		});

		describe('unique keys', () => {
			it("'active': one job while queued or running, free once it finishes", async () => {
				const first = newJob({ uniqueKey: 'welcome:1', uniqueWhile: 'active' });
				await store.enqueue(first, T0);
				expect(await store.enqueue(newJob({ uniqueKey: 'welcome:1', uniqueWhile: 'active' }), T0)).toEqual({
					id: first.id,
					duplicate: true,
				});
				const [a] = (await claim('A', ['default'], 1, T0, LEASE)).jobs;
				expect(
					(await store.enqueue(newJob({ uniqueKey: 'welcome:1', uniqueWhile: 'active' }), T0)).duplicate,
				).toBe(true);
				await store.complete(first.id, a.claimToken, T0);
				expect(
					(await store.enqueue(newJob({ uniqueKey: 'welcome:1', uniqueWhile: 'active' }), T0)).duplicate,
				).toBe(false);
			});

			it("'queued': free as soon as the job starts", async () => {
				const first = newJob({ uniqueKey: 'k', uniqueWhile: 'queued' });
				await store.enqueue(first, T0);
				expect((await store.enqueue(newJob({ uniqueKey: 'k', uniqueWhile: 'queued' }), T0)).duplicate).toBe(
					true,
				);
				await claim('A', ['default'], 1, T0, LEASE);
				expect((await store.enqueue(newJob({ uniqueKey: 'k', uniqueWhile: 'queued' }), T0)).duplicate).toBe(
					false,
				);
			});

			it('a window holds after the job finished, until it ends', async () => {
				const first = newJob({ uniqueKey: 'w', uniqueWhile: 'window', uniqueUntil: new Date(T0 + 60_000) });
				await store.enqueue(first, T0);
				const [a] = (await claim('A', ['default'], 1, T0, LEASE)).jobs;
				await store.complete(first.id, a.claimToken, T0 + 10);
				const again = () =>
					newJob({ uniqueKey: 'w', uniqueWhile: 'window', uniqueUntil: new Date(T0 + 120_000) });
				expect((await store.enqueue(again(), T0 + 59_999)).duplicate).toBe(true);
				expect((await store.enqueue(again(), T0 + 60_000)).duplicate).toBe(false);
			});

			it('lets exactly one of many concurrent dispatches with one key in', async () => {
				const results = await Promise.all(
					Array.from({ length: 10 }, () =>
						store.enqueue(newJob({ uniqueKey: 'race', uniqueWhile: 'active' }), T0),
					),
				);
				expect(results.filter(r => !r.duplicate)).toHaveLength(1);
				const winner = results.find(r => !r.duplicate)!.id;
				expect(results.every(r => r.id === winner)).toBe(true);
				expect((await store.counts()).queued).toBe(1);
			});
		});

		it('a cancel asked for during a try wins over its retry or release, and frees the key', async () => {
			for (const how of ['fail', 'release'] as const) {
				const job = newJob({ uniqueKey: `c-${how}`, uniqueWhile: 'active' });
				await store.enqueue(job, T0);
				const [c] = (await claim('A', ['default'], 1, T0, LEASE)).jobs;
				expect(await store.cancel(job.id, T0 + 1)).toBe('running');
				if (how === 'fail')
					await store.fail(job.id, c.claimToken, T0 + 2, { name: 'Error', message: 'x' }, T0 + 60_000);
				else await store.release(job.id, c.claimToken, T0 + 2, T0 + 60_000, true, true);
				expect((await store.get(job.id))?.state).toBe('cancelled');
				expect((await claim('B', ['default'], 1, T0 + 120_000, LEASE)).jobs).toHaveLength(0);
				const again = await store.enqueue(newJob({ uniqueKey: `c-${how}`, uniqueWhile: 'active' }), T0 + 3);
				expect(again.duplicate).toBe(false);
				await store.cancel(again.id, T0 + 4);
			}
		});

		it('cancels a queued job at once and asks a running one to stop', async () => {
			const queued = newJob();
			await store.enqueue(queued, T0);
			expect(await store.cancel(queued.id, T0)).toBe('cancelled');
			const running = newJob();
			await store.enqueue(running, T0);
			const [a] = (await claim('A', ['default'], 1, T0, LEASE)).jobs;
			expect(await store.cancel(running.id, T0)).toBe('running');
			expect(await beat(running.id, a.claimToken, T0 + 1)).toEqual({ held: true, cancelRequested: true });
			expect(await store.finishCancelled(running.id, a.claimToken, T0 + 2)).toBe(true);
			expect((await store.get(running.id))!.state).toBe('cancelled');
			expect(await store.cancel('nope', T0)).toBeNull();
		});

		it('retries a failed or cancelled job with fresh tries', async () => {
			const job = newJob({ maxAttempts: 1 });
			await store.enqueue(job, T0);
			const [a] = (await claim('A', ['default'], 1, T0, LEASE)).jobs;
			await store.fail(job.id, a.claimToken, T0, { name: 'E', message: 'm' }, null);
			expect(await store.retry(job.id, T0 + 100)).toBe(true);
			expect(await store.get(job.id)).toMatchObject({ state: 'queued', attempts: 0 });
			expect(await store.retry(job.id, T0 + 100)).toBe(false); // queued: nothing to retry
			expect((await claim('A', ['default'], 1, T0 + 100, LEASE)).jobs).toHaveLength(1);
		});

		it('lists, filters, searches and counts', async () => {
			for (let i = 0; i < 5; i++)
				await store.enqueue(newJob({ name: 'send-mail', createdAt: new Date(T0 + i) }), T0);
			await store.enqueue(newJob({ name: 'Prune_Orders', createdAt: new Date(T0 + 10) }), T0);
			const page = await store.list({}, { offset: 0, limit: 2 });
			expect(page.total).toBe(6);
			expect(page.jobs.map(j => j.name)).toEqual(['Prune_Orders', 'send-mail']);
			expect((await store.list({ name: 'send-mail' }, { offset: 4, limit: 10 })).jobs).toHaveLength(1);
			expect((await store.list({ search: 'orders' }, { offset: 0, limit: 10 })).total).toBe(1);
			expect((await store.list({ search: '_' }, { offset: 0, limit: 10 })).total).toBe(1); // literal _
			expect((await store.list({ state: 'failed' }, { offset: 0, limit: 10 })).total).toBe(0);
			expect(await store.counts()).toEqual({ queued: 6, running: 0, completed: 0, failed: 0, cancelled: 0 });
		});

		describe('schedules', () => {
			const spec = 'cron:0 3 * * *|UTC';

			it('creates schedules once and starts over when the spec changes', async () => {
				await store.syncSchedules([{ name: 'prune', job: 'prune', spec, nextRunAt: T0 + 1000 }], T0);
				await store.syncSchedules([{ name: 'prune', job: 'prune', spec, nextRunAt: T0 + 9999 }], T0);
				expect((await store.listSchedules())[0]).toMatchObject({
					name: 'prune',
					nextRunAt: T0 + 1000,
					paused: false,
				});
				await store.syncSchedules(
					[{ name: 'prune', job: 'prune', spec: 'every:60000', nextRunAt: T0 + 5 }],
					T0,
				);
				expect((await store.listSchedules())[0]).toMatchObject({ spec: 'every:60000', nextRunAt: T0 + 5 });
			});

			it('fires each tick once however many processes try', async () => {
				await store.syncSchedules([{ name: 'prune', job: 'prune', spec, nextRunAt: T0 }], T0);
				expect((await store.dueSchedules(T0 - 1)).length).toBe(0);
				const [due] = await store.dueSchedules(T0);
				const results = await Promise.all(
					Array.from({ length: 5 }, () =>
						store.fireSchedule(
							'prune',
							due.version,
							spec,
							T0 + 86_400_000,
							newJob({ name: 'prune', schedule: 'prune' }),
							T0,
						),
					),
				);
				expect(results.filter(r => r.fired)).toHaveLength(1);
				expect((await store.counts()).queued).toBe(1);
				const [stored] = await store.listSchedules();
				expect(stored).toMatchObject({ nextRunAt: T0 + 86_400_000, lastRunAt: T0 });
				expect(stored.lastJobId).toBe(results.find(r => r.fired)!.jobId);
				expect(await store.scheduleActive('prune')).toBe(true);
			});

			it('advances without a job when the run is skipped, and honours pause', async () => {
				await store.syncSchedules([{ name: 'prune', job: 'prune', spec, nextRunAt: T0 }], T0);
				const [s0] = await store.listSchedules();
				expect(await store.fireSchedule('prune', s0.version, spec, T0 + 10, null, T0)).toEqual({
					fired: true,
					jobId: null,
				});
				expect((await store.counts()).queued).toBe(0);
				// A stale version or another spec (an older worker's code) doesn't fire
				expect((await store.fireSchedule('prune', s0.version, spec, T0 + 20, null, T0)).fired).toBe(false);
				const [s1] = await store.listSchedules();
				expect((await store.fireSchedule('prune', s1.version, 'every:5', T0 + 20, null, T0)).fired).toBe(false);
				expect(await store.setSchedulePaused('prune', true, T0)).toBe(true);
				expect(await store.dueSchedules(T0 + 100)).toHaveLength(0);
				const [s2] = await store.listSchedules();
				expect((await store.fireSchedule('prune', s2.version, spec, T0 + 20, null, T0)).fired).toBe(false);
				// Paused: run now is refused (it would do nothing, then fire at the moment of resuming)
				const { nextRunAt } = (await store.listSchedules())[0];
				expect(await store.runScheduleNow('prune', T0 + 1)).toBe(false);
				expect((await store.listSchedules())[0].nextRunAt).toBe(nextRunAt);
				await store.setSchedulePaused('prune', false, T0);
				expect(await store.runScheduleNow('prune', T0 + 1)).toBe(true);
				expect((await store.dueSchedules(T0 + 1))[0].nextRunAt).toBe(T0 + 1);
			});
		});

		it('prunes finished jobs past their retention', async () => {
			const done = newJob();
			const failed = newJob({ maxAttempts: 1 });
			const waiting = newJob();
			for (const job of [done, failed, waiting]) await store.enqueue(job, T0);
			const claimed = (await claim('A', ['default'], 2, T0, LEASE)).jobs;
			const byId = Object.fromEntries(claimed.map(j => [j.id, j]));
			const [first, second] = claimed;
			await store.complete(first.id, first.claimToken, T0);
			await store.fail(second.id, second.claimToken, T0, { name: 'E', message: 'm' }, null);
			const policy = { completed: 1000, cancelled: 1000, failed: 5000, workers: 60_000 };
			expect(await store.prune(policy, T0 + 999)).toBe(0);
			expect(await store.prune(policy, T0 + 1000)).toBe(1);
			expect(await store.get(first.id)).toBeNull();
			expect(await store.prune(policy, T0 + 5000)).toBe(1);
			expect(Object.keys(byId)).toHaveLength(2);
			expect((await store.counts()).queued).toBe(1);
		});

		it('keeps a finished job whose unique window is still open', async () => {
			const job = newJob({ uniqueKey: 'w', uniqueWhile: 'window', uniqueUntil: new Date(T0 + 10_000) });
			await store.enqueue(job, T0);
			const [a] = (await claim('A', ['default'], 1, T0, LEASE)).jobs;
			await store.complete(job.id, a.claimToken, T0);
			const policy = { completed: 0, cancelled: 0, failed: 0, workers: 60_000 };
			expect(await store.prune(policy, T0 + 5000)).toBe(0);
			expect((await store.enqueue(newJob({ uniqueKey: 'w', uniqueWhile: 'window' }), T0 + 5000)).duplicate).toBe(
				true,
			);
			expect(await store.prune(policy, T0 + 10_000)).toBe(1);
		});

		it('records workers and forgets stale ones', async () => {
			const worker = {
				id: 'w1',
				host: 'h',
				pid: 1,
				queues: ['default'],
				concurrency: 5,
				startedAt: T0,
				lastSeenAt: T0,
			};
			await store.touchWorker(worker);
			await store.touchWorker({ ...worker, lastSeenAt: T0 + 1000 });
			expect(await store.listWorkers()).toEqual([{ ...worker, lastSeenAt: T0 + 1000 }]);
			await store.prune({ completed: 1, cancelled: 1, failed: 1, workers: 60_000 }, T0 + 61_000);
			expect(await store.listWorkers()).toEqual([]);
			await store.touchWorker(worker);
			await store.removeWorker('w1');
			expect(await store.listWorkers()).toEqual([]);
		});

		it("reads the store's clock", async () => {
			const now = await store.now();
			expect(Math.abs(now - Date.now())).toBeLessThan(5000);
		});

		it('drops a job dispatched in a transaction that rolls back', async ({ skip }) => {
			if (!h.rollback) return skip();
			const job = newJob();
			await h.rollback(async em => {
				await store.enqueue(job, T0, { em });
			});
			expect(await store.get(job.id)).toBeNull();
			expect((await claim('A', ['default'], 5, T0, LEASE)).jobs).toHaveLength(0);
		});
	});
}
