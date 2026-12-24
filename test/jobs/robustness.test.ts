/** One bad job or schedule holds up nothing else. */
import { afterEach, describe, expect, it } from 'vitest';
import { JobManager } from '../../src/jobs/JobManager';
import { Worker } from '../../src/jobs/Worker';
import { MemoryJobStore } from '../../src/jobs/store/MemoryJobStore';
import { defineJob } from '../../src/jobs/defineJob';
import { schedule } from '../../src/jobs/schedule';
import { getLogger } from '../../src/http/logger';

let worker: Worker | undefined;
afterEach(async () => {
	await worker?.stop();
	worker = undefined;
});

describe('job definitions', () => {
	it('refuse a bad duration at definition, not in a worker', () => {
		expect(() => defineJob({ name: 'bad-timeout', timeout: 'soon' as any, handle: () => undefined })).toThrow(
			/timeout/,
		);
		expect(() => defineJob({ name: 'bad-give-up', giveUpAfter: '-' as any, handle: () => undefined })).toThrow(
			/giveUpAfter/,
		);
		expect(() => defineJob({ name: 'job-lease', lease: '10m', handle: () => undefined } as any)).toThrow(
			/panel\.work\(\{ lease \}\)/,
		);
	});
});

describe('schedules', () => {
	it('one whose data its job refuses neither blocks the others nor stays stuck', async () => {
		const ran: string[] = [];
		const strict = defineJob<{ n: number }>({
			name: 'strict',
			schema: {
				'~standard': {
					version: 1,
					vendor: 'test',
					validate: (v: any) =>
						typeof v?.n === 'number' ? { value: v } : { issues: [{ message: 'n must be a number' }] },
				},
			} as any,
			handle: async () => void ran.push('strict'),
		});
		const fine = defineJob({ name: 'fine', handle: async () => void ran.push('fine') });
		const manager = new JobManager(
			{ getOrm: () => undefined, getLogger: () => getLogger(), panel: null },
			{
				jobs: [strict, fine],
				// 'a-broken' sorts first among due schedules
				schedules: [
					schedule('a-broken', strict, { n: 'x' } as any).every('1s'),
					schedule('b-fine', fine).every('1s'),
				],
			},
		);
		const store = new MemoryJobStore();
		await manager.boot(store);
		worker = new Worker(manager, { pollInterval: 20, lease: '15s' });
		await worker.start();
		await new Promise(r => setTimeout(r, 3_500));
		expect(ran).toContain('fine');
		expect(ran).not.toContain('strict');
		const broken = (await store.listSchedules()).find(s => s.name === 'a-broken')!;
		expect(broken.nextRunAt).toBeGreaterThan(Date.now() - 1_500); // it moves on
	}, 20_000);

	it('a running worker writes back schedules the store lost, and leaves the others alone', async () => {
		const job = defineJob({ name: 'j', handle: async () => undefined });
		const manager = new JobManager(
			{ getOrm: () => undefined, getLogger: () => getLogger(), panel: null },
			{ jobs: [job], schedules: [schedule('lost', job).every('1h'), schedule('newer', job).every('1h')] },
		);
		const store = new MemoryJobStore();
		await manager.boot(store);
		worker = new Worker(manager, { pollInterval: 20, lease: '15s' });
		await worker.start();
		// Redis restarted without persistence; a newer version of the app then wrote 'newer'
		(store as any).schedules.clear();
		await store.syncSchedules([{ name: 'newer', job: 'j', spec: 'every:60000', nextRunAt: 5 }], Date.now());
		await (worker as any).syncSchedules(true); // what the worker does every 30 s
		const stored = Object.fromEntries((await store.listSchedules()).map(s => [s.name, s.spec]));
		expect(stored).toEqual({ lost: 'every:3600000', newer: 'every:60000' });
	});
});
