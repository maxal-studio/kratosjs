/**
 * A worker whose lease renewals fail (store unreachable, partitioned) aborts its own job before
 * the lease can run out, so no other worker can be running it at the same time. Real time:
 * the lease is the 15 s minimum, the worker gives up at lease − 5 s.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { JobManager } from '../../src/jobs/JobManager';
import { Worker } from '../../src/jobs/Worker';
import { MemoryJobStore } from '../../src/jobs/store/MemoryJobStore';
import { defineJob } from '../../src/jobs/defineJob';
import { getLogger } from '../../src/http/logger';

class FlakyStore extends MemoryJobStore {
	down = false;
	/** Store calls that never answer (a half-open connection, an exhausted pool). */
	hang = false;
	claimDelay = 0;
	override async claim(...args: Parameters<MemoryJobStore['claim']>) {
		if (this.claimDelay) await new Promise(r => setTimeout(r, this.claimDelay));
		return super.claim(...args);
	}
	override async heartbeat(...args: Parameters<MemoryJobStore['heartbeat']>) {
		if (this.hang) return new Promise<never>(() => undefined);
		if (this.down) throw new Error('connection refused');
		return super.heartbeat(...args);
	}
	override async touchWorker(...args: Parameters<MemoryJobStore['touchWorker']>) {
		if (this.hang) return new Promise<never>(() => undefined);
		if (this.down) throw new Error('connection refused');
		return super.touchWorker(...args);
	}
}

let worker: Worker | undefined;
afterEach(async () => {
	await worker?.stop();
	worker = undefined;
});

describe('a worker that cannot renew its lease', () => {
	it('aborts the job itself before the lease runs out, and writes nothing for it', async () => {
		let startedAt = 0;
		let abortedAfter = -1;
		let finished: () => void = () => undefined;
		const done = new Promise<void>(resolve => (finished = resolve));
		const job = defineJob({
			name: 'partitioned',
			handle: async (_data, ctx) => {
				startedAt = Date.now();
				await new Promise<void>(resolve =>
					ctx.signal.addEventListener('abort', () => resolve(), { once: true }),
				);
				abortedAfter = Date.now() - startedAt;
				finished();
			},
		});
		const store = new FlakyStore();
		const manager = new JobManager(
			{ getOrm: () => undefined, getLogger: () => getLogger(), panel: null },
			{ jobs: [job] },
		);
		await manager.boot(store);
		worker = new Worker(manager, { pollInterval: 20, lease: '15s', schedules: false });
		await worker.start();
		const { id } = await job.dispatch(undefined);
		while (!startedAt) await new Promise(r => setTimeout(r, 20));
		const claimed = await store.get(id);
		store.down = true;
		await done;
		expect(abortedAfter).toBeGreaterThan(8_500);
		expect(abortedAfter).toBeLessThan(11_500); // before 15 s, when the lease would run out
		await new Promise(r => setTimeout(r, 200));
		const after = await store.get(id);
		expect(after?.state).toBe('running'); // nothing settled: the lease runs out and the reaper decides
		expect(after?.leaseUntil?.getTime()).toBe(claimed?.leaseUntil?.getTime());
	}, 30_000);

	it('aborts in time when store calls hang and the claim itself was slow', async () => {
		let sent = 0;
		let abortedAfter = -1;
		let finished: () => void = () => undefined;
		const done = new Promise<void>(resolve => (finished = resolve));
		const job = defineJob({
			name: 'hung',
			handle: async (_data, ctx) => {
				await new Promise<void>(resolve =>
					ctx.signal.addEventListener('abort', () => resolve(), { once: true }),
				);
				abortedAfter = Date.now() - sent;
				finished();
			},
		});
		const store = new FlakyStore();
		const manager = new JobManager(
			{ getOrm: () => undefined, getLogger: () => getLogger(), panel: null },
			{ jobs: [job] },
		);
		await manager.boot(store);
		await job.dispatch(undefined);
		store.claimDelay = 3_000; // the store lease starts before the claim answers
		worker = new Worker(manager, { pollInterval: 20, lease: '15s', schedules: false });
		sent = Date.now();
		await worker.start();
		await new Promise(r => setTimeout(r, 3_200));
		store.hang = true;
		await done;
		// The store lease began when the claim was sent: the deadline is 10 s after that, not after the answer
		expect(abortedAfter).toBeLessThan(11_000);
		store.hang = false;
	}, 30_000);
});

describe('a worker that stops', () => {
	it('keeps renewing the leases of jobs that are finishing', async () => {
		let release: () => void = () => undefined;
		const job = defineJob({
			name: 'finishing',
			handle: async () => new Promise<void>(resolve => (release = resolve)),
		});
		const store = new FlakyStore();
		const manager = new JobManager(
			{ getOrm: () => undefined, getLogger: () => getLogger(), panel: null },
			{ jobs: [job] },
		);
		await manager.boot(store);
		const w = new Worker(manager, { pollInterval: 20, lease: '15s', shutdownTimeout: '20s', schedules: false });
		await w.start();
		const { id } = await job.dispatch(undefined);
		while (!w.runningIds().includes(id)) await new Promise(r => setTimeout(r, 20));
		const before = (await store.get(id))!.leaseUntil!.getTime();
		const stopped = w.stop();
		await new Promise(r => setTimeout(r, 6_000)); // more than one heartbeat (lease / 3 = 5 s)
		const during = (await store.get(id))!.leaseUntil!.getTime();
		release();
		await stopped;
		expect(during).toBeGreaterThan(before);
		expect((await store.get(id))?.state).toBe('completed');
	}, 30_000);

	it('gives back, untouched, jobs a claim brought in after the stop began', async () => {
		const job = defineJob({ name: 'late', handle: async () => undefined });
		const store = new FlakyStore();
		const manager = new JobManager(
			{ getOrm: () => undefined, getLogger: () => getLogger(), panel: null },
			{ jobs: [job] },
		);
		await manager.boot(store);
		const { id } = await job.dispatch(undefined);
		store.claimDelay = 500;
		const w = new Worker(manager, { pollInterval: 20, lease: '15s', schedules: false });
		await w.start();
		await new Promise(r => setTimeout(r, 100)); // the claim is in flight
		await w.stop();
		const after = await store.get(id);
		expect(after?.state).toBe('queued');
		expect(after?.attempts).toBe(0);
	}, 30_000);
});
