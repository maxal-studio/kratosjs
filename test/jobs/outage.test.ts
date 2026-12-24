/**
 * Outages: the store goes away for a few seconds while a worker process runs a job and jobs
 * wait. Needs Docker and TEST_JOBS_DOCKER=1: it starts its own throwaway containers (redis with
 * appendonly, postgres 17, mysql 8.4) from local images and removes them after.
 *
 * What must hold: the running job finishes once; the waiting jobs run once each after the
 * outage, on their first try (an outage spends no tries); the worker process survives.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InMemoryHttpAdapter } from '../../src/http/testing';
import type { Panel } from '../../src/Panel';

const APP = path.join(__dirname, 'fixtures', 'app.ts');
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

const until = async (check: () => boolean | Promise<boolean>, ms: number, what: string) => {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		try {
			if (await check()) return;
		} catch {
			// the store may still be coming back
		}
		await sleep(200);
	}
	throw new Error(`timed out waiting for ${what}`);
};

interface Target {
	name: string;
	container: string;
	run: string[];
	ready: () => boolean;
	env: (dir: string) => Record<string, string>;
}

const tag = randomBytes(3).toString('hex');
const targets: Target[] = [
	{
		name: 'redis 7.4 (appendonly) restart',
		container: `kratos-jobs-redis-${tag}`,
		run: ['-p', '127.0.0.1:56379:6379', 'redis:7.4-alpine', 'redis-server', '--appendonly', 'yes'],
		ready: () => {
			try {
				return docker('exec', `kratos-jobs-redis-${tag}`, 'redis-cli', 'ping') === 'PONG';
			} catch {
				return false;
			}
		},
		env: dir => ({
			JOBS_DB: `sqlite:${path.join(dir, 'app.db')}`,
			JOBS_REDIS: 'redis://127.0.0.1:56379',
			JOBS_PREFIX: `kratos-outage:${tag}`,
		}),
	},
	{
		name: 'postgresql 17 restart',
		container: `kratos-jobs-pg-${tag}`,
		run: [
			'-p',
			'127.0.0.1:55432:5432',
			'-e',
			'POSTGRES_PASSWORD=test',
			'-e',
			'POSTGRES_DB=kratos',
			'postgres:17-alpine',
		],
		ready: () => {
			try {
				docker('exec', `kratos-jobs-pg-${tag}`, 'pg_isready', '-U', 'postgres', '-d', 'kratos');
				return true;
			} catch {
				return false;
			}
		},
		env: () => ({ JOBS_DB: 'postgresql://postgres:test@127.0.0.1:55432/kratos' }),
	},
	{
		name: 'mysql 8.4 restart',
		container: `kratos-jobs-mysql-${tag}`,
		run: [
			'-p',
			'127.0.0.1:53306:3306',
			'-e',
			'MYSQL_ALLOW_EMPTY_PASSWORD=yes',
			'-e',
			'MYSQL_DATABASE=kratos',
			'mysql:8.4',
		],
		ready: () => {
			try {
				docker(
					'exec',
					`kratos-jobs-mysql-${tag}`,
					'mysql',
					'-uroot',
					'-h127.0.0.1',
					'-e',
					'select 1',
					'kratos',
				);
				return true;
			} catch {
				return false;
			}
		},
		env: () => ({ JOBS_DB: 'mysql://root@127.0.0.1:53306/kratos' }),
	},
];

describe.runIf(process.env.TEST_JOBS_DOCKER).each(targets)('store outage: %s', target => {
	let dir: string;
	let log: string;
	let env: Record<string, string>;
	let web: Panel;
	let child: ChildProcess;
	let stderr = '';
	const lines = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []);

	beforeAll(async () => {
		docker('run', '-d', '--name', target.container, ...target.run);
		await until(() => target.ready(), 120_000, `${target.container} to start`);
		await sleep(1_000);
		dir = mkdtempSync(path.join(tmpdir(), 'kratos-jobs-outage-'));
		log = path.join(dir, 'runs.log');
		writeFileSync(log, '');
		const inherited = Object.fromEntries(
			Object.entries(process.env as Record<string, string>).filter(([key]) => !key.startsWith('JOBS_')),
		);
		env = { ...inherited, JOBS_LOG: log, ...target.env(dir) };
		for (const key of ['JOBS_REDIS', 'JOBS_PREFIX', 'JOBS_SCHEDULE']) delete process.env[key];
		Object.assign(process.env, { JOBS_LOG: log, ...target.env(dir) });
		const { createPanel } = await import('./fixtures/app');
		web = createPanel('web').httpAdapter(new InMemoryHttpAdapter());
		await web.start(0);
		child = spawn(process.execPath, ['--import', 'tsx', APP, 'worker'], {
			env,
			stdio: ['ignore', 'ignore', 'pipe'],
		});
		child.stderr!.on('data', chunk => (stderr += chunk));
		await until(() => lines().includes(`worker-up ${child.pid}`), 30_000, 'the worker');
	}, 180_000);

	afterAll(async () => {
		if (child && child.exitCode === null) {
			child.kill('SIGKILL');
			await new Promise(r => child.once('exit', r));
		}
		await web?.stop({ closeDatabase: true }).catch(() => undefined);
		try {
			docker('rm', '-f', target.container);
		} catch {
			// already gone
		}
		if (dir) rmSync(dir, { recursive: true, force: true });
	}, 60_000);

	it('a running job finishes once and waiting jobs run once each, on their first try', async () => {
		const { long, record } = await import('./fixtures/app');
		const running = await long.dispatch({ ms: 9_000 });
		const waiting = [];
		for (let n = 0; n < 10; n++) waiting.push(await record.dispatch({ n }, { delay: '4s' }));
		await until(() => lines().some(l => l.startsWith('long-start ')), 20_000, 'the long job to start');

		// The store goes away for 5 s (the container keeps its data), then comes back
		docker('stop', '-t', '2', target.container);
		await sleep(5_000);
		docker('start', target.container);
		await until(() => target.ready(), 120_000, `${target.container} to come back`);

		await until(() => lines().filter(l => l.startsWith('record ')).length >= 10, 90_000, 'the waiting jobs');
		await until(
			() => lines().some(l => l.startsWith('long-done ') || l.startsWith('long-aborted ')),
			60_000,
			'the long job',
		);
		await sleep(2_000);
		const records = lines().filter(l => l.startsWith('record '));
		expect(records).toHaveLength(10);
		expect(records.every(l => l.endsWith(' 1'))).toBe(true);
		expect(child.exitCode).toBe(null);
		await until(
			async () => (await web.getJobs().get(running.id))?.state === 'completed',
			60_000,
			'the long job completed',
		);
		for (const w of waiting) expect((await web.getJobs().get(w.id))?.state).toBe('completed');
		if (child.exitCode !== null) console.error(stderr.slice(-3000));
	}, 300_000);
});
