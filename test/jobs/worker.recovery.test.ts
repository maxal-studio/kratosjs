/** Dropped connections, lost answers and app code that misbehaves: no job is lost, stuck or run twice. */
import { afterEach, describe, expect, it } from 'vitest';
import { getLogger } from '../../src/http/logger';
import { backoffDelay } from '../../src/jobs/backoff';
import { JobManager } from '../../src/jobs/JobManager';
import { Worker, type WorkerOptions } from '../../src/jobs/Worker';
import { MemoryJobStore } from '../../src/jobs/store/MemoryJobStore';
import { defineJob } from '../../src/jobs/defineJob';
import { schedule } from '../../src/jobs/schedule';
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

let worker: Worker | undefined;
afterEach(async () => {
	await worker?.stop();
	worker = undefined;
});

async function start(store: MemoryJobStore, config: any, options: WorkerOptions = {}) {
	const manager = new JobManager({ getOrm: () => undefined, getLogger: () => getLogger(), panel: null }, config);
	await manager.boot(store);
	worker = new Worker(manager, { pollInterval: 20, lease: '15s', ...options });
	return manager;
}

describe('a backoff that misbehaves', () => {
	it('gets the default delay instead of NaN or Infinity', () => {
		for (const bad of [NaN, Infinity, undefined, '5']) {
			expect(
				backoffDelay(
					() => bad as any,
					1,
					null,
					() => 1,
				),
			).toBe(60_000);
		}
		expect(backoffDelay(() => 1e300, 1, null)).toBeLessThan(Date.UTC(2100, 0, 1) - Date.now());
		expect(backoffDelay([10, 20], 5, null)).toBe(20);
		expect(backoffDelay(0, 1, null)).toBe(0);
	});

	it('that throws for a lost job holds up neither it nor the lost jobs behind it', async () => {
		const throwing = defineJob({
			name: 'throwing',
			backoff: (_n, e) => ((e as any).code === 'X' ? 1 : 2),
			handle: async () => undefined,
		});
		const store = new MemoryJobStore();
		await start(store, { jobs: [throwing] });
		const past = Date.now() - 60_000;
		const ids = [];
		for (let i = 0; i < 2; i++) {
			const job = newJob({ name: 'throwing', runAt: new Date(past), createdAt: new Date(past) });
			ids.push(job.id);
			await store.enqueue(job, past);
			await store.claim('dead', ['default'], 1, past, 1_000);
		}
		await (worker as any).reap();
		for (const id of ids) expect((await store.get(id))?.state).toBe('queued');
	});
});

describe('dispatch', () => {
	it('refuses a run date no store can hold', async () => {
		const job = defineJob({ name: 'far', handle: async () => undefined });
		await start(new MemoryJobStore(), { jobs: [job] });
		await expect(job.dispatch(undefined, { delay: Number.MAX_SAFE_INTEGER })).rejects.toThrow(/invalid run time/);
		await job.dispatch(undefined, { unique: { key: 'k', for: Number.MAX_SAFE_INTEGER }, delay: '1h' });
		expect((await job.dispatch(undefined, { unique: { key: 'k', for: '1h' } })).duplicate).toBe(true);
	});
});

describe('a connection that drops', () => {
	it('while a finished job is recorded: recorded once it is back, not run again', async () => {
		class Dropping extends MemoryJobStore {
			failures = 3;
			override async complete(...args: Parameters<MemoryJobStore['complete']>) {
				if (this.failures-- > 0) throw new Error('connection reset');
				return super.complete(...args);
			}
		}
		let runs = 0;
		const job = defineJob({ name: 'once', attempts: 1, handle: async () => void runs++ });
		const store = new Dropping();
		await start(store, { jobs: [job] });
		await worker!.start();
		const { id } = await job.dispatch(undefined);
		await until(async () => (await store.get(id))?.state === 'completed');
		expect(runs).toBe(1);
	});

	it('after the outcome was recorded: the job still counts as completed', async () => {
		class LostAnswer extends MemoryJobStore {
			lost = false;
			override async complete(...args: Parameters<MemoryJobStore['complete']>) {
				const held = await super.complete(...args);
				if (!this.lost) {
					this.lost = true;
					throw new Error('connection reset');
				}
				return held;
			}
		}
		const job = defineJob({ name: 'answer', handle: async () => undefined });
		const store = new LostAnswer();
		const manager = await start(store, { jobs: [job] });
		const completed: string[] = [];
		manager.on('job.completed', e => void completed.push(e.job.id));
		await worker!.start();
		const { id } = await job.dispatch(undefined);
		await until(() => completed.length > 0);
		expect(completed).toEqual([id]);
	});

	it('after a claim: a job with one try still runs', async () => {
		class LostClaim extends MemoryJobStore {
			lost = 0;
			override async claim(...args: Parameters<MemoryJobStore['claim']>) {
				const jobs = await super.claim(...args);
				if (jobs.length && this.lost++ === 0) throw new Error('connection reset');
				return jobs;
			}
		}
		let runs = 0;
		const job = defineJob({ name: 'claimed', attempts: 1, handle: async () => void runs++ });
		const store = new LostClaim();
		await start(store, { jobs: [job] });
		await worker!.start();
		const { id } = await job.dispatch(undefined);
		await until(async () => (await store.get(id))?.state === 'completed');
		expect(runs).toBe(1);
		expect((await store.get(id))?.attempts).toBe(1);
	});
});

describe('housekeeping', () => {
	it('forgets lost claims the reaper has dealt with, so a long outage leaves no backlog', async () => {
		const store = new MemoryJobStore();
		await start(store, { jobs: [defineJob({ name: 'x', handle: async () => undefined })] });
		const lost = (worker as any).lostClaims as Map<string, { at: number }>;
		const now = Number(process.hrtime.bigint() / 1_000_000n);
		for (let i = 0; i < 500; i++) lost.set(`old-${i}`, { at: now - 60_000 });
		lost.set('recent', { at: now });
		await (worker as any).undoLostClaims();
		expect([...lost.keys()]).toEqual(['recent']);
	});

	it('prunes on while there is more than one pass takes', async () => {
		class Capped extends MemoryJobStore {
			passes = 0;
			override async prune() {
				return ++this.passes < 3 ? 10_000 : 0;
			}
		}
		const store = new Capped();
		await start(store, { jobs: [defineJob({ name: 'p', handle: async () => undefined })] });
		await (worker as any).prune();
		expect(store.passes).toBe(3);
	}, 10_000);

	it('takes over a schedule nobody of its own version fires any more', async () => {
		let runs = 0;
		const job = defineJob({ name: 'j', handle: async () => void runs++ });
		const store = new MemoryJobStore();
		await start(store, { jobs: [job], schedules: [schedule('s', job).every('1s')] });
		(worker as any).takeOverMs = 1_500;
		await worker!.start();
		await until(() => runs > 0);
		// Redis lost everything and an old worker, since stopped, wrote its version back
		await store.syncSchedules([{ name: 's', job: 'j', spec: 'every:60000', nextRunAt: Date.now() }], Date.now());
		runs = 0;
		await sleep(1_000);
		expect((await store.listSchedules())[0].spec).toBe('every:60000'); // its owner has time to fire it
		await until(() => runs > 0);
		expect((await store.listSchedules())[0].spec).toBe('every:1000');
	}, 20_000);
});
