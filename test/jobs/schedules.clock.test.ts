/**
 * Schedules when the clock moves: a DST change (the repeated hour fires once), the store clock
 * jumping forward (missed ticks run once, or not with missed: 'skip') and back (no second run).
 * The clock is the manager's (the store's clock in production); the worker's scheduler ticks
 * every second of real time.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { JobManager } from '../../src/jobs/JobManager';
import { Worker } from '../../src/jobs/Worker';
import { MemoryJobStore } from '../../src/jobs/store/MemoryJobStore';
import { manualClock } from '../../src/jobs/clock';
import { defineJob } from '../../src/jobs/defineJob';
import { schedule } from '../../src/jobs/schedule';
import { getLogger } from '../../src/http/logger';

const tickOnce = () => new Promise(r => setTimeout(r, 1_300));
let worker: Worker | undefined;
afterEach(async () => {
	await worker?.stop();
	worker = undefined;
});

async function setup(at: string, schedules: (job: any) => any[]) {
	const job = defineJob({ name: 'clocked', handle: async () => undefined });
	const manager = new JobManager(
		{ getOrm: () => undefined, getLogger: () => getLogger(), panel: null },
		{
			jobs: [job],
			schedules: schedules(job),
			// The clock jumps days ahead: keep the finished runs the tests count (default 24 h)
			retention: { completed: '365d' },
		},
	);
	const store = new MemoryJobStore();
	await manager.boot(store);
	const clock = manualClock(Date.parse(at));
	manager.setClock(clock);
	worker = new Worker(manager, { pollInterval: 50, lease: '15s' });
	await worker.start();
	const fired = async () =>
		(await store.list({ name: 'clocked' }, { offset: 0, limit: 100, direction: 'asc' })).jobs.map(j =>
			j.createdAt.toISOString(),
		);
	return { clock, fired, store };
}

describe('schedules and clock changes', () => {
	it('DST fall-back (Europe/Tirane, 2027-10-31): 02:30 runs once, not in the repeated hour', async () => {
		const { clock, fired } = await setup('2027-10-31T00:29:00Z', job => [
			schedule('half-past-two', job).cron('30 2 * * *', { tz: 'Europe/Tirane' }),
		]);
		await tickOnce();
		expect(await fired()).toEqual([]);
		clock.set(Date.parse('2027-10-31T00:30:05Z')); // 02:30:05 CEST
		await tickOnce();
		expect(await fired()).toHaveLength(1);
		clock.set(Date.parse('2027-10-31T01:30:05Z')); // 02:30:05 CET, the repeated hour
		await tickOnce();
		expect(await fired()).toHaveLength(1);
		clock.set(Date.parse('2027-11-01T01:30:05Z')); // the next day, 02:30 CET
		await tickOnce();
		expect(await fired()).toHaveLength(2);
	}, 20_000);

	it('the clock jumps 3 days ahead: the missed runs run once; missed: skip runs none of them', async () => {
		const { clock, fired, store } = await setup('2027-06-01T09:59:00Z', job => [
			schedule('hourly-once', job).cron('0 * * * *'),
			schedule('hourly-skip', job).cron('0 * * * *', { missed: 'skip' }),
		]);
		await tickOnce();
		clock.set(Date.parse('2027-06-04T10:20:00Z'));
		await tickOnce();
		const jobs = (await store.list({ name: 'clocked' }, { offset: 0, limit: 100 })).jobs;
		expect(jobs.filter(j => j.schedule === 'hourly-once')).toHaveLength(1);
		expect(jobs.filter(j => j.schedule === 'hourly-skip')).toHaveLength(0);
		const next = Object.fromEntries(
			(await store.listSchedules()).map(s => [s.name, new Date(s.nextRunAt).toISOString()]),
		);
		expect(next).toEqual({ 'hourly-once': '2027-06-04T11:00:00.000Z', 'hourly-skip': '2027-06-04T11:00:00.000Z' });
		expect(await fired()).toHaveLength(1);
	}, 20_000);

	it('the clock goes back an hour: nothing runs twice', async () => {
		const { clock, fired } = await setup('2027-06-01T09:59:58Z', job => [
			schedule('hourly', job).cron('0 * * * *'),
		]);
		clock.set(Date.parse('2027-06-01T10:00:01Z'));
		await tickOnce();
		expect(await fired()).toHaveLength(1);
		clock.set(Date.parse('2027-06-01T09:00:01Z'));
		await tickOnce();
		clock.set(Date.parse('2027-06-01T10:00:30Z'));
		await tickOnce();
		expect(await fired()).toHaveLength(1);
		clock.set(Date.parse('2027-06-01T11:00:01Z'));
		await tickOnce();
		expect(await fired()).toHaveLength(2);
	}, 20_000);
});
