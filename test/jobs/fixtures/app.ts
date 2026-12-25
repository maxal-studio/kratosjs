/**
 * The app of the multi-process tests: one panel definition that the test process (dispatching)
 * and the worker processes (`tsx test/jobs/fixtures/app.ts worker`) share, as a real app's
 * src/panel.ts is shared by its web and worker processes. Every run of a job appends a line to
 * JOBS_LOG, so the test can count runs across processes.
 *
 * JOBS_DB: sqlite:<file> | postgresql://… | mysql://…; JOBS_REDIS: redis://… (redis driver).
 */
import { appendFileSync } from 'node:fs';
import { MySqlDriver } from '@mikro-orm/mysql';
import { PostgreSqlDriver } from '@mikro-orm/postgresql';
import { SqliteDriver } from '@mikro-orm/sqlite';
import { Panel } from '../../../src/Panel';
import { defineJob } from '../../../src/jobs/defineJob';
import { schedule } from '../../../src/jobs/schedule';

const LOG = process.env.JOBS_LOG!;
const line = (text: string) => appendFileSync(LOG, `${text}\n`);
const sleep = (ms: number, signal?: AbortSignal) =>
	new Promise<void>(resolve => {
		const t = setTimeout(resolve, ms);
		signal?.addEventListener('abort', () => (clearTimeout(t), resolve()));
	});

export const record = defineJob<{ n: number }>({
	name: 'record',
	handle: async (data, ctx) => line(`record ${data.n} ${process.pid} ${ctx.job.attempt}`),
});

/** Starts, then waits a minute on its first try (the test kills its worker meanwhile). */
export const hang = defineJob<{ n: number }>({
	name: 'hang',
	attempts: 3,
	backoff: 0,
	handle: async (data, ctx) => {
		line(`hang-start ${data.n} ${process.pid} ${ctx.job.attempt}`);
		if (ctx.job.attempt === 1) await sleep(60_000, ctx.signal);
		line(`hang-done ${data.n} ${process.pid} ${ctx.job.attempt}`);
	},
});

/** Runs longer than its lease; the worker's heartbeats keep it. */
export const long = defineJob<{ ms: number }>({
	name: 'long',
	attempts: 3,
	handle: async (data, ctx) => {
		line(`long-start ${process.pid} ${ctx.job.attempt}`);
		await sleep(data.ms, ctx.signal);
		if (ctx.signal.aborted) {
			line(`long-aborted ${process.pid} ${ctx.job.attempt}`);
			throw new Error('aborted');
		}
		line(`long-done ${process.pid} ${ctx.job.attempt}`);
	},
});

export const tick = defineJob({ name: 'tick', handle: async () => line(`tick ${process.pid}`) });

function orm(): { config: any; options: any } {
	const db = process.env.JOBS_DB!;
	const base = { entities: [], discovery: { warnWhenNoEntities: false }, allowGlobalContext: true };
	if (db.startsWith('sqlite:')) {
		return { config: { ...base, driver: SqliteDriver, dbName: db.slice('sqlite:'.length) }, options: {} };
	}
	if (db.startsWith('postgresql:')) {
		return { config: { ...base, driver: PostgreSqlDriver, clientUrl: db }, options: {} };
	}
	return { config: { ...base, driver: MySqlDriver, clientUrl: db }, options: {} };
}

export function createPanel(role: 'web' | 'worker'): Panel {
	const { config } = orm();
	const panel = Panel.make('jobs-processes').adminClient(false);
	// The web process creates the tables; workers only check them (as with { migrate: false })
	panel.orm(
		config,
		role === 'web' ? { migrate: false, updateSchema: true } : { migrate: false, updateSchema: false },
	);
	const redis = process.env.JOBS_REDIS;
	panel.jobs({
		driver: redis ? { driver: 'redis', url: redis, prefix: process.env.JOBS_PREFIX } : 'database',
		jobs: [record, hang, long, tick],
		schedules: process.env.JOBS_SCHEDULE ? [schedule('tick', tick).every('1s')] : [],
		admin: false,
		// JOBS_GATE: workers hold while the web process's mark is there
		...(process.env.JOBS_GATE
			? {
					canRun: async ({ em }: any) =>
						(await em.execute('select name from kratos_test_marks')).length === 0,
				}
			: {}),
	});
	return panel;
}

if (process.argv[2] === 'worker') {
	createPanel('worker')
		.work({
			concurrency: Number(process.env.JOBS_CONCURRENCY ?? 4),
			lease: '15s',
			pollInterval: 100,
			shutdownTimeout: '5s',
		})
		.then(
			() => line(`worker-up ${process.pid}`),
			error => {
				console.error(error);
				process.exit(1);
			},
		);
}
