/**
 * What a Redis that fails does to the jobs driver, on a real server this file starts and kills
 * itself: SIGKILL under load (scripts cut off), a restart without persistence, memory full with
 * `noeviction`, and evicted keys.
 *
 * TEST_REDIS_FAILURES=local uses the `redis-server` on the PATH; =docker uses the image
 * TEST_REDIS_IMAGE (default redis:7.4-alpine). Off by default.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { connect, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createClient } from '@redis/client';
import { afterEach, describe, expect, it } from 'vitest';
import { Panel } from '../../src';
import { InMemoryHttpAdapter } from '../../src/http/testing';
import { defineJob } from '../../src/jobs/defineJob';
import { schedule } from '../../src/jobs/schedule';

const mode = process.env.TEST_REDIS_FAILURES;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async (check: () => boolean | Promise<boolean>, ms: number, what: string) => {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		try {
			if (await check()) return;
		} catch {
			// Redis may still be away
		}
		await sleep(50);
	}
	throw new Error(`timed out waiting for ${what}`);
};

/** A port nothing listens on: a server left over from a stopped run must not be mistaken for ours. */
const freePort = () =>
	new Promise<number>((resolve, reject) => {
		const probe = createServer();
		probe.once('error', reject);
		probe.listen(0, '127.0.0.1', () => {
			const { port } = probe.address() as { port: number };
			probe.close(() => resolve(port));
		});
	});

const children = new Set<ChildProcess>();
process.once('exit', () => children.forEach(child => child.kill('SIGKILL')));

/** A Redis server that can be killed (SIGKILL) and started again on the same data. */
class Server {
	port = 0;
	private readonly dir = mkdtempSync(path.join(tmpdir(), 'kratos-redis-'));
	private readonly container = `kratos-jobs-redisfail-${randomBytes(3).toString('hex')}`;
	private child?: ChildProcess;
	private created = false;

	constructor(private readonly config: string[]) {}

	get url(): string {
		return `redis://127.0.0.1:${this.port}`;
	}

	async start(): Promise<void> {
		this.port ||= await freePort();
		const args = ['--save', '', ...this.config];
		if (mode === 'docker') {
			if (this.created) execFileSync('docker', ['start', this.container]);
			else {
				const image = process.env.TEST_REDIS_IMAGE ?? 'redis:7.4-alpine';
				const run = [
					'run',
					'-d',
					'--pull',
					'never',
					'--name',
					this.container,
					'-p',
					`127.0.0.1:${this.port}:6379`,
				];
				execFileSync('docker', [...run, image, 'redis-server', ...args]);
				this.created = true;
			}
		} else {
			const child = spawn('redis-server', ['--port', String(this.port), '--dir', this.dir, ...args], {
				stdio: 'ignore',
			});
			this.child = child;
			children.add(child);
			child.once('exit', () => children.delete(child));
		}
		await until(async () => (await this.command('PING')) === 'PONG', 15_000, 'redis to start');
	}

	async kill(): Promise<void> {
		if (mode === 'docker') {
			execFileSync('docker', ['kill', '-s', 'KILL', this.container]);
			return;
		}
		const child = this.child!;
		if (child.exitCode !== null || child.signalCode !== null) throw new Error('redis-server is not running');
		const gone = new Promise(r => child.once('exit', r));
		child.kill('SIGKILL');
		await gone;
	}

	/** One command on a connection of its own. */
	async command(...args: string[]): Promise<any> {
		const client = createClient({ url: this.url, socket: { reconnectStrategy: false } });
		client.on('error', () => undefined);
		await client.connect();
		try {
			return await client.sendCommand(args);
		} finally {
			client.destroy();
		}
	}

	async remove(): Promise<void> {
		if (mode === 'docker') execFileSync('docker', ['rm', '-f', this.container]);
		else this.child?.kill('SIGKILL');
		rmSync(this.dir, { recursive: true, force: true });
	}
}

const BASE = '{t}';

describe.runIf(mode)(`Redis failures (${mode})`, () => {
	let server: Server;
	let panels: Panel[] = [];

	afterEach(async () => {
		await Promise.all(panels.map(p => p.stop().catch(() => undefined)));
		panels = [];
		await server?.remove();
	});

	async function panelOn(jobs: any[], extra: Record<string, unknown> = {}): Promise<Panel> {
		const panel = Panel.make('admin')
			.httpAdapter(new InMemoryHttpAdapter())
			.adminClient(false)
			.jobs({
				driver: { driver: 'redis', url: server.url, prefix: 't' },
				jobs,
				runInProcess: { pollInterval: 50, lease: '15s' },
				...extra,
			});
		await panel.start(0);
		panels.push(panel);
		return panel;
	}

	/**
	 * Every index agrees with the jobs' own records: nothing half-written. One script, so the
	 * workers can't change anything while it looks.
	 */
	async function expectConsistent(): Promise<void> {
		const wrong = await server.command(
			'EVAL',
			`local base, wrong, n = ARGV[1], {}, {}
			local function has(key, id) return redis.call('ZSCORE', base .. ':' .. key, id) end
			for _, state in ipairs({ 'queued', 'running', 'completed', 'failed', 'cancelled' }) do n[state] = 0 end
			for _, key in ipairs(redis.call('KEYS', base .. ':j:*')) do
				local id = string.sub(key, #base + 4)
				local m = redis.call('HGET', key, 'm')
				if not m then table.insert(wrong, id .. ' has no record') else
					local r = cjson.decode(m)
					n[r.state] = n[r.state] + 1
					if not has('s:' .. r.state, id) then table.insert(wrong, id .. ' not in s:' .. r.state) end
					if (r.state == 'queued') ~= ((has('q:' .. r.queue, id) or has('delayed', id)) and true or false) then
						table.insert(wrong, id .. ' ' .. r.state .. ': wrong queue entry')
					end
					if (r.state == 'running') ~= (has('leases', id) and true or false) then
						table.insert(wrong, id .. ' ' .. r.state .. ': wrong lease entry')
					end
				end
			end
			for state, count in pairs(n) do
				if redis.call('ZCARD', base .. ':s:' .. state) ~= count then table.insert(wrong, 's:' .. state .. ' has extra entries') end
			end
			return wrong`,
			'0',
			BASE,
		);
		expect(wrong).toEqual([]);
	}

	it('SIGKILL under load, with appendonly: every accepted job completes, nothing is half-written', async () => {
		// `always`: with `everysec` Redis itself, busy syncing, confirms writes it has not written yet
		server = new Server(['--appendonly', 'yes', '--appendfsync', 'always']);
		await server.start();
		const runs = new Map<number, number>();
		const job = defineJob<{ n: number }>({
			name: 'load',
			attempts: 5,
			backoff: 100,
			handle: async ({ n }) => {
				await sleep(5);
				runs.set(n, (runs.get(n) ?? 0) + 1);
			},
		});
		const a = await panelOn([job]);
		await panelOn([job]);
		const accepted: string[] = [];
		let n = 0;
		for (let round = 0; round < 3; round++) {
			let dispatching = true;
			const dispatchers = Array.from({ length: 8 }, async () => {
				while (dispatching) {
					try {
						accepted.push((await job.dispatch({ n: n++ })).id);
						await sleep(10);
					} catch {
						await sleep(20); // Redis is gone: refused, and the caller knows
					}
				}
			});
			await sleep(700);
			await server.kill();
			dispatching = false;
			await Promise.all(dispatchers);
			await server.start();
			await expectConsistent();
		}
		expect(accepted.length).toBeGreaterThan(50);
		await until(
			async () => {
				const counts = await a.getJobs().counts();
				return counts.queued === 0 && counts.running === 0;
			},
			90_000,
			'every job to finish',
		);
		await expectConsistent();
		const states = await Promise.all(accepted.map(async id => (await a.getJobs().get(id))?.state));
		expect(states.filter(state => state !== 'completed')).toEqual([]);
	}, 180_000);

	it('a restart that loses everything: the worker lives, schedules come back, new jobs run', async () => {
		server = new Server(['--appendonly', 'no']);
		await server.start();
		let ticks = 0;
		let aborted = false;
		const ran: number[] = [];
		const tick = defineJob({ name: 'tick', handle: async () => void ticks++ });
		const work = defineJob<{ n: number }>({ name: 'work', handle: async d => void ran.push(d.n) });
		const long = defineJob({
			name: 'long',
			handle: (_d, ctx) =>
				new Promise<void>(resolve => {
					ctx.signal.addEventListener('abort', () => {
						aborted = true;
						resolve();
					});
				}),
		});
		const panel = await panelOn([tick, work, long], {
			schedules: [schedule('every-second', tick).every('1s')],
		});
		await long.dispatch({});
		await until(() => ticks >= 2, 10_000, 'the schedule to run');
		await server.kill();
		await server.start();
		const before = ticks;
		await until(async () => (await work.dispatch({ n: 1 })) && true, 20_000, 'dispatch to work again');
		await until(() => ran.includes(1), 20_000, 'a new job to run');
		await until(() => aborted, 20_000, 'the job whose claim is gone to be aborted');
		await until(() => ticks >= before + 3, 60_000, 'the schedule to run again');
		expect((await panel.getJobs().listSchedules()).map(s => s.name)).toEqual(['every-second']);
		await until(async () => (await panel.getJobs().listWorkers()).length === 1, 15_000, 'the worker to be listed');
	}, 150_000);

	it('memory full (noeviction): dispatch fails whole, a running job keeps its lease, waiting jobs drain', async () => {
		server = new Server(['--appendonly', 'no', '--maxmemory-policy', 'noeviction']);
		await server.start();
		const done: string[] = [];
		let longRuns = 0;
		const long = defineJob({
			name: 'long',
			handle: async (_d, ctx) => {
				longRuns++;
				await sleep(20_000); // longer than the 15 s lease
				if (!ctx.signal.aborted) done.push('long');
			},
		});
		const small = defineJob<{ n: number }>({ name: 'small', handle: async d => void done.push(`small-${d.n}`) });
		const panel = await panelOn([long, small]);
		const { id } = await long.dispatch({});
		await until(() => longRuns === 1, 10_000, 'the long job to start');
		await small.dispatch({ n: 1 }, { delay: 3_000 });
		await server.command('CONFIG', 'SET', 'maxmemory', '1mb');
		await expect(small.dispatch({ n: 2 }, { unique: 'k' })).rejects.toThrow(/OOM|maxmemory/);
		await expectConsistent();
		expect(await server.command('KEYS', `${BASE}:u:*`)).toEqual([]);
		await until(() => done.includes('small-1'), 15_000, 'the waiting job to run');
		await until(
			async () => (await panel.getJobs().get(id))?.state === 'completed',
			30_000,
			'the long job to complete',
		);
		expect(done).toContain('long');
		expect(longRuns).toBe(1);
		await server.command('CONFIG', 'SET', 'maxmemory', '0');
		await small.dispatch({ n: 3 }, { unique: 'k' });
		await until(() => done.includes('small-3'), 10_000, 'dispatch to work again');
		await expectConsistent();
	}, 90_000);

	it('evicted jobs are lost alone: other jobs, their unique keys and their schedule go on', async () => {
		server = new Server(['--appendonly', 'no']);
		await server.start();
		const ran: string[] = [];
		let ticks = 0;
		let block = true;
		const work = defineJob<{ tag: string }>({ name: 'work', handle: async d => void ran.push(d.tag) });
		const tick = defineJob({
			name: 'tick',
			handle: async (_d, ctx) => {
				ticks++;
				while (block && !ctx.signal.aborted) await sleep(50);
			},
		});
		const panel = await panelOn([work, tick], { schedules: [schedule('every-second', tick).every('1s')] });
		// A waiting job with a unique key, and the schedule's running job: Redis evicts both
		const waiting = await work.dispatch({ tag: 'evicted' }, { delay: 2_000, unique: 'k' });
		await until(() => ticks === 1, 10_000, 'the schedule to run');
		const [running] = (await panel.getJobs().list({ state: 'running' }, { offset: 0, limit: 10 })).jobs;
		await server.command('DEL', `${BASE}:j:${waiting.id}`, `${BASE}:j:${running.id}`);
		block = false;
		expect((await work.dispatch({ tag: 'same-key' }, { unique: 'k' })).duplicate).toBe(false);
		await until(() => ran.includes('same-key'), 10_000, 'the next job with that key');
		await until(() => ticks >= 3, 20_000, 'the schedule to run again');
		expect(ran).not.toContain('evicted');
	}, 60_000);

	it('a connection that goes silent is replaced: dispatch fails in time, jobs run again', async () => {
		server = new Server(['--appendonly', 'no']);
		await server.start();
		// Stands for a NAT or load balancer: `mute` keeps open sockets open and drops what they carry
		const muted = new Set<Socket>();
		const open = new Set<Socket>();
		const proxy = createServer(socket => {
			const upstream = connect(server.port, '127.0.0.1');
			open.add(socket).add(upstream);
			for (const [from, to] of [
				[socket, upstream],
				[upstream, socket],
			]) {
				from.on('data', chunk => void (muted.has(socket) || to.write(chunk)));
				from.on('error', () => undefined);
				from.on('close', () => to.destroy());
			}
			upstream.on('connect', () => clients.add(socket));
		});
		const clients = new Set<Socket>();
		await new Promise<void>(r => proxy.listen(0, '127.0.0.1', r));
		try {
			const ran: number[] = [];
			const work = defineJob<{ n: number }>({ name: 'work', handle: async d => void ran.push(d.n) });
			await panelOn([work], {
				driver: { driver: 'redis', url: `redis://127.0.0.1:${(proxy.address() as any).port}`, prefix: 't' },
			});
			await work.dispatch({ n: 1 });
			await until(() => ran.includes(1), 10_000, 'the first job');
			for (const socket of clients) muted.add(socket);
			const at = Date.now();
			await expect(work.dispatch({ n: 2 })).rejects.toThrow();
			expect(Date.now() - at).toBeLessThan(12_000);
			await until(async () => (await work.dispatch({ n: 3 })) && true, 10_000, 'dispatch to work again');
			await until(() => ran.includes(3), 15_000, 'the worker to take jobs again');
		} finally {
			await Promise.all(panels.map(p => p.stop().catch(() => undefined)));
			panels = [];
			for (const socket of open) socket.destroy();
			proxy.close();
		}
	}, 90_000);

	it('memory full: a new worker still starts, with a changed schedule, and drains the queue', async () => {
		server = new Server(['--appendonly', 'no']);
		await server.start();
		const ran: number[] = [];
		const work = defineJob<{ n: number }>({ name: 'work', handle: async d => void ran.push(d.n) });
		const web = await panelOn([work], { runInProcess: false });
		await work.dispatch({ n: 1 });
		await server.command('CONFIG', 'SET', 'maxmemory', '1mb');
		await expect(work.dispatch({ n: 2 })).rejects.toThrow(/OOM/);
		await panelOn([work], { schedules: [schedule('new', work, { n: 9 }).every('1h')] });
		await until(() => ran.includes(1), 10_000, 'the waiting job to run');
		expect(await web.getJobs().listWorkers()).toHaveLength(1);
	}, 60_000);
});
