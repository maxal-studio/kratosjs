/**
 * Jobs across real processes: separate worker processes (`panel.work()`) on one store, a worker
 * killed mid-job, a job longer than its lease, SIGTERM, one schedule among several workers.
 * Slow (about a minute per backend), so it runs with TEST_JOBS_PROCESSES=1, on SQLite and on
 * every backend whose URL is set (TEST_POSTGRES_URL, TEST_MYSQL_URL, TEST_REDIS_URL).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { InMemoryHttpAdapter } from '../../src/http/testing';
import type { Panel } from '../../src/Panel';

const APP = path.join(__dirname, 'fixtures', 'app.ts');

interface Backend {
	name: string;
	db: (dir: string) => string;
	redis?: string;
	reset?: (panel: Panel) => Promise<void>;
}

const sqlReset = async (panel: Panel) => {
	const em: any = (panel as any)._ormManager.getOrm().em.fork();
	for (const table of ['kratos_jobs', 'kratos_job_schedules', 'kratos_job_workers', 'kratos_job_outbox']) {
		await em.execute(`delete from ${table}`).catch(() => undefined);
	}
};

const backends: Backend[] = [
	{ name: 'database (sqlite)', db: dir => `sqlite:${path.join(dir, 'app.db')}` },
	...(process.env.TEST_POSTGRES_URL
		? [{ name: 'database (postgresql)', db: () => process.env.TEST_POSTGRES_URL!, reset: sqlReset }]
		: []),
	...(process.env.TEST_MYSQL_URL
		? [{ name: 'database (mysql)', db: () => process.env.TEST_MYSQL_URL!, reset: sqlReset }]
		: []),
	...(process.env.TEST_REDIS_URL
		? [
				{
					name: 'redis',
					db: (dir: string) => `sqlite:${path.join(dir, 'app.db')}`,
					redis: process.env.TEST_REDIS_URL,
				},
			]
		: []),
];

const until = async (check: () => boolean | Promise<boolean>, ms: number, what: string) => {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (await check()) return;
		await new Promise(r => setTimeout(r, 100));
	}
	throw new Error(`timed out waiting for ${what}`);
};

describe.runIf(process.env.TEST_JOBS_PROCESSES).each(backends)('jobs across processes: %s', backend => {
	let dir: string;
	let log: string;
	let env: Record<string, string>;
	let web: Panel | undefined;
	const children: ChildProcess[] = [];

	const lines = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []);

	async function setup(extra: Record<string, string> = {}) {
		dir = mkdtempSync(path.join(tmpdir(), 'kratos-jobs-proc-'));
		log = path.join(dir, 'runs.log');
		writeFileSync(log, '');
		// The fixture's own settings come only from this test, never from an earlier one
		const inherited = Object.fromEntries(
			Object.entries(process.env as Record<string, string>).filter(([key]) => !key.startsWith('JOBS_')),
		);
		env = {
			...inherited,
			JOBS_LOG: log,
			JOBS_DB: backend.db(dir),
			...(backend.redis
				? { JOBS_REDIS: backend.redis, JOBS_PREFIX: `kratos-proc:${randomBytes(4).toString('hex')}` }
				: {}),
			...extra,
		};
		Object.assign(process.env, { JOBS_LOG: env.JOBS_LOG, JOBS_DB: env.JOBS_DB });
		if (env.JOBS_REDIS) Object.assign(process.env, { JOBS_REDIS: env.JOBS_REDIS, JOBS_PREFIX: env.JOBS_PREFIX });
		else delete process.env.JOBS_REDIS;
		if (extra.JOBS_SCHEDULE) process.env.JOBS_SCHEDULE = '1';
		else delete process.env.JOBS_SCHEDULE;
		const { createPanel } = await import('./fixtures/app');
		web = createPanel('web').httpAdapter(new InMemoryHttpAdapter());
		await web.start(0);
		await backend.reset?.(web);
		return web;
	}

	function worker(extra: Record<string, string> = {}): ChildProcess {
		const child = spawn(process.execPath, ['--import', 'tsx', APP, 'worker'], {
			env: { ...env, ...extra },
			stdio: ['ignore', 'ignore', 'pipe'],
		});
		let stderr = '';
		child.stderr!.on('data', chunk => (stderr += chunk));
		(child as any).stderrText = () => stderr;
		child.on('exit', code => {
			if (code && code !== 0 && code !== null)
				console.error(`worker ${child.pid} exited ${code}: ${stderr.slice(-2000)}`);
		});
		children.push(child);
		return child;
	}

	const up = (child: ChildProcess) =>
		until(() => lines().includes(`worker-up ${child.pid}`), 30_000, `worker ${child.pid} to start`).catch(error => {
			throw new Error(`${error.message}; its stderr: ${(child as any).stderrText?.().slice(-3000)}`);
		});

	const exited = (child: ChildProcess) =>
		new Promise<number | null>(resolve =>
			child.exitCode !== null ? resolve(child.exitCode) : child.once('exit', code => resolve(code)),
		);

	afterEach(async () => {
		for (const child of children.splice(0)) {
			if (child.exitCode === null && child.signalCode === null) {
				child.kill('SIGKILL');
				await exited(child);
			}
		}
		await web?.stop({ closeDatabase: true });
		web = undefined;
		rmSync(dir, { recursive: true, force: true });
	});

	it('two workers run 60 jobs, each exactly once', async () => {
		await setup();
		const [a, b] = [worker(), worker()];
		await Promise.all([up(a), up(b)]);
		const { record } = await import('./fixtures/app');
		for (let n = 0; n < 60; n++) await record.dispatch({ n });
		await until(() => lines().filter(l => l.startsWith('record ')).length >= 60, 60_000, '60 runs');
		await new Promise(r => setTimeout(r, 1000));
		const runs = lines().filter(l => l.startsWith('record '));
		expect(runs).toHaveLength(60);
		expect(new Set(runs.map(l => l.split(' ')[1])).size).toBe(60);
		expect(runs.every(l => l.endsWith(' 1'))).toBe(true);
		const pids = new Set(runs.map(l => l.split(' ')[2]));
		expect([...pids].every(pid => [String(a.pid), String(b.pid)].includes(pid))).toBe(true);
		expect((await web!.getJobs().counts()).completed).toBe(60);
	}, 120_000);

	it('a worker killed mid-job: the other worker runs it again, and the crash counted as a try', async () => {
		await setup();
		const [a, b] = [worker(), worker()];
		await Promise.all([up(a), up(b)]);
		const { hang } = await import('./fixtures/app');
		const { id } = await hang.dispatch({ n: 1 });
		await until(() => lines().some(l => l.startsWith('hang-start 1 ')), 20_000, 'the job to start');
		const pid = lines()
			.find(l => l.startsWith('hang-start 1 '))!
			.split(' ')[2];
		const victim = [a, b].find(c => String(c.pid) === pid)!;
		const survivor = victim === a ? b : a;
		victim.kill('SIGKILL');
		await exited(victim);
		// The lease (15 s) runs out, the survivor's reaper puts it back, the survivor runs it
		await until(() => lines().some(l => l.startsWith('hang-done 1 ')), 45_000, 'the job to run again');
		const done = lines().find(l => l.startsWith('hang-done 1 '))!;
		expect(done).toBe(`hang-done 1 ${survivor.pid} 2`);
		expect(lines().filter(l => l.startsWith('hang-start 1 '))).toHaveLength(2);
		await until(async () => (await web!.getJobs().get(id))?.state === 'completed', 5_000, 'completed');
		expect((await web!.getJobs().get(id))?.attempts).toBe(2);
	}, 120_000);

	it('a job longer than its lease runs once: heartbeats keep it', async () => {
		await setup();
		const a = worker();
		const b = worker();
		await Promise.all([up(a), up(b)]);
		const { long } = await import('./fixtures/app');
		const { id } = await long.dispatch({ ms: 35_000 });
		await until(() => lines().some(l => l.startsWith('long-done ')), 60_000, 'the long job');
		expect(lines().filter(l => l.startsWith('long-start '))).toHaveLength(1);
		await until(async () => (await web!.getJobs().get(id))?.state === 'completed', 5_000, 'completed');
		expect((await web!.getJobs().get(id))?.attempts).toBe(1);
	}, 120_000);

	it('SIGTERM: a job that finishes in time completes; one that does not goes back with its try refunded', async () => {
		await setup();
		const a = worker();
		await up(a);
		const { long } = await import('./fixtures/app');
		const quick = await long.dispatch({ ms: 1_500 });
		await until(() => lines().some(l => l.startsWith('long-start ')), 20_000, 'the quick job');
		a.kill('SIGTERM');
		expect(await exited(a)).toBe(0);
		expect((await web!.getJobs().get(quick.id))?.state).toBe('completed');

		const b = worker();
		await up(b);
		const slow = await long.dispatch({ ms: 30_000 });
		await until(() => lines().filter(l => l.startsWith('long-start ')).length === 2, 20_000, 'the slow job');
		b.kill('SIGTERM'); // shutdownTimeout 5 s: aborted, then released
		expect(await exited(b)).toBe(0);
		const back = await web!.getJobs().get(slow.id);
		expect(back?.state).toBe('queued');
		expect(back?.attempts).toBe(0);
	}, 120_000);

	it('canRun holds the workers of every process until the mark is gone; then each job runs once', async () => {
		await setup({ JOBS_GATE: '1' });
		const sql = (text: string) => (web!.getEm().fork() as any).execute(text);
		await sql('drop table if exists kratos_test_marks');
		await sql('create table kratos_test_marks (name varchar(20))');
		await sql("insert into kratos_test_marks values ('restore')");
		const workers = [worker(), worker()];
		await Promise.all(workers.map(up));
		const { record } = await import('./fixtures/app');
		for (let n = 0; n < 40; n++) await record.dispatch({ n });
		await new Promise(r => setTimeout(r, 2_000));
		expect(lines().filter(l => l.startsWith('record '))).toEqual([]);
		expect((await web!.getJobs().counts()).queued).toBe(40);
		await sql('delete from kratos_test_marks');
		await until(async () => (await web!.getJobs().counts()).completed === 40, 30_000, '40 runs');
		const runs = lines().filter(l => l.startsWith('record '));
		expect(runs).toHaveLength(40);
		expect(runs.every(l => l.endsWith(' 1'))).toBe(true); // first try: holding spent none
	}, 120_000);

	it('one schedule, three workers: it fires once a second, not once per worker', async () => {
		await setup({ JOBS_SCHEDULE: '1' });
		const workers = [worker(), worker(), worker()];
		await Promise.all(workers.map(up));
		const start = lines().filter(l => l.startsWith('tick ')).length;
		await new Promise(r => setTimeout(r, 6_000));
		const ticks = lines().filter(l => l.startsWith('tick ')).length - start;
		expect(ticks).toBeGreaterThanOrEqual(4);
		expect(ticks).toBeLessThanOrEqual(8);
	}, 120_000);
});
