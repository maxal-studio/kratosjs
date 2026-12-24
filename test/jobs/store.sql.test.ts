/**
 * The job store contract on every SQL database that can run here: SQLite always, PostgreSQL
 * with TEST_POSTGRES_URL, MySQL with TEST_MYSQL_URL (e.g.
 * TEST_POSTGRES_URL=postgresql://127.0.0.1:5432/kratos_jobs_test
 * TEST_MYSQL_URL=mysql://root@127.0.0.1:3306/kratos_jobs_test).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTableSql } from '../../src/auth/store/mikroOrm/migrations';
import { sqlDialect } from '../../src/orm/sqlSchema';
import { jobsTables } from '../../src/jobs/store/sql/migrations';
import { SqlJobStore } from '../../src/jobs/store/sql/SqlJobStore';
import { jobStoreContract, newJob, type StoreHarness } from './storeContract';

async function harness(init: () => Promise<any>): Promise<StoreHarness> {
	const orm = await init();
	const dialect = sqlDialect(orm.em.getPlatform());
	const em = orm.em.fork();
	for (const table of jobsTables('database')) await em.execute(`drop table if exists ${table.table}`);
	for (const table of jobsTables('database')) for (const sql of createTableSql(dialect, table)) await em.execute(sql);
	const store = new SqlJobStore(() => orm);
	return {
		store,
		reset: async () => {
			const fork = orm.em.fork();
			await fork.execute('delete from kratos_jobs');
			await fork.execute('delete from kratos_job_schedules');
			await fork.execute('delete from kratos_job_workers');
		},
		close: async () => {
			await orm.close();
		},
		rollback: async fn => {
			await orm.em
				.fork()
				.transactional(async (tx: any) => {
					await fn(tx);
					throw new Error('rollback');
				})
				.catch((e: Error) => {
					if (e.message !== 'rollback') throw e;
				});
		},
	};
}

const base = { entities: [], discovery: { warnWhenNoEntities: false }, allowGlobalContext: true };

// A file, not :memory:, so concurrent claims run on separate statements as in production
const dir = mkdtempSync(path.join(tmpdir(), 'kratos-jobs-'));
jobStoreContract('database (sqlite)', async () => {
	const { MikroORM } = await import('@mikro-orm/sqlite');
	const h = await harness(() => MikroORM.init({ ...base, dbName: path.join(dir, 'jobs.db') } as any));
	const close = h.close;
	return { ...h, close: async () => (await close(), rmSync(dir, { recursive: true, force: true })) };
});

describe.runIf(process.env.TEST_POSTGRES_URL)('postgresql', () => {
	jobStoreContract('database (postgresql)', async () => {
		const { MikroORM } = await import('@mikro-orm/' + 'postgresql');
		return harness(() => MikroORM.init({ ...base, clientUrl: process.env.TEST_POSTGRES_URL } as any));
	});
});

describe.runIf(process.env.TEST_MYSQL_URL)('mysql', () => {
	jobStoreContract('database (mysql)', async () => {
		const { MikroORM } = await import('@mikro-orm/' + 'mysql');
		return harness(() => MikroORM.init({ ...base, clientUrl: process.env.TEST_MYSQL_URL } as any));
	});
});

describe('SqlJobStore heartbeat', () => {
	it('holds a claim when an overlapping renewal of it (ctx.heartbeat beside the worker) wrote a later lease', async () => {
		const { MikroORM } = await import('@mikro-orm/sqlite');
		const h = await harness(() => MikroORM.init({ ...base, dbName: ':memory:' } as any));
		try {
			const store = h.store as SqlJobStore;
			const now = Date.now();
			await store.enqueue(newJob({ runAt: new Date(now - 1) }), now);
			const [claimed] = await store.claim('A', ['default'], 1, now, 30_000);
			// Between this renewal's update and its read, another renewal of the same claim lands
			const em = (store as any).em.bind(store);
			let nested = false;
			(store as any).em = () => {
				const real = em();
				return new Proxy(real, {
					get(target, key) {
						if (key !== 'execute') return Reflect.get(target, key);
						return async (sql: string, params: unknown[], mode?: string) => {
							const out = await target.execute(sql, params, mode);
							if (!nested && sql.startsWith('update kratos_jobs set lease_until')) {
								nested = true;
								await em().execute(sql, [now + 2_000 + 30_000, ...params.slice(1)], mode);
							}
							return out;
						};
					},
				});
			};
			const result = await store.heartbeat(
				'A',
				[{ id: claimed.id, token: claimed.claimToken }],
				now + 1_000,
				30_000,
			);
			expect(nested).toBe(true);
			expect(result.get(claimed.id)?.held).toBe(true);
		} finally {
			await h.close();
		}
	});
});
