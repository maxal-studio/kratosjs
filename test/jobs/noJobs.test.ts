/**
 * An app that does not use jobs pays nothing: no tables, no pages, no Redis client. And the
 * setups that cannot work fail at start with what to do.
 */
import { SqliteDriver } from '@mikro-orm/sqlite';
import { describe, expect, it } from 'vitest';
import { Panel } from '../../src';
import { InMemoryHttpAdapter } from '../../src/http/testing';
import { defineJob } from '../../src/jobs/defineJob';

const sqlite = () =>
	[
		{
			driver: SqliteDriver,
			dbName: ':memory:',
			entities: [],
			discovery: { warnWhenNoEntities: false },
			allowGlobalContext: true,
		},
		{ migrate: false, updateSchema: true },
	] as const;

describe('apps without jobs', () => {
	it('no jobs(): no jobs tables, no jobs pages, getJobs() says how to configure them', async () => {
		const panel = Panel.make('admin')
			.httpAdapter(new InMemoryHttpAdapter())
			.adminClient(false)
			.orm(...sqlite());
		await panel.start(0);
		try {
			const em: any = (panel as any)._ormManager.getOrm().em.fork();
			const tables: Array<{ name: string }> = await em.execute(
				"select name from sqlite_master where type = 'table'",
			);
			expect(tables.map(t => t.name).filter(n => n.startsWith('kratos_job'))).toEqual([]);
			expect([...panel.getResources().keys()].filter(slug => slug.startsWith('kratos-job'))).toEqual([]);
			expect(panel.hasJobs()).toBe(false);
			expect(() => panel.getJobs()).toThrow(/panel\.jobs\(/);
		} finally {
			await panel.stop({ closeDatabase: true });
		}
	});

	it('a panel without a database still starts without jobs', async () => {
		const panel = Panel.make('admin').httpAdapter(new InMemoryHttpAdapter()).adminClient(false);
		await panel.start(0);
		await panel.stop();
	});

	it('the database driver without panel.orm() fails at start, pointing at the redis driver', async () => {
		const job = defineJob({ name: 'needs-db', handle: async () => undefined });
		const panel = Panel.make('admin')
			.httpAdapter(new InMemoryHttpAdapter())
			.adminClient(false)
			.jobs({ jobs: [job], admin: false });
		await expect(panel.start(0)).rejects.toThrow(/panel\.jobs\(\) \(its jobs tables; use the redis driver/);
	});

	it('jobs({ admin: false }) registers no pages; the database driver creates its tables', async () => {
		const job = defineJob({ name: 'tables', handle: async () => undefined });
		const panel = Panel.make('admin')
			.httpAdapter(new InMemoryHttpAdapter())
			.adminClient(false)
			.orm(...sqlite())
			.jobs({ jobs: [job], admin: false });
		await panel.start(0);
		try {
			const em: any = (panel as any)._ormManager.getOrm().em.fork();
			const tables: Array<{ name: string }> = await em.execute(
				"select name from sqlite_master where type = 'table'",
			);
			expect(
				tables
					.map(t => t.name)
					.filter(n => n.startsWith('kratos_job'))
					.sort(),
			).toEqual(['kratos_job_schedules', 'kratos_job_workers', 'kratos_jobs']);
			expect([...panel.getResources().keys()].filter(slug => slug.startsWith('kratos-job'))).toEqual([]);
		} finally {
			await panel.stop({ closeDatabase: true });
		}
	});

	it('the sync driver needs no database and runs a job at dispatch, errors reaching the caller', async () => {
		const ran: number[] = [];
		const ok = defineJob<{ n: number }>({ name: 'sync-ok', handle: async d => void ran.push(d.n) });
		const bad = defineJob({
			name: 'sync-bad',
			handle: async () => {
				throw new Error('sync boom');
			},
		});
		const panel = Panel.make('admin')
			.httpAdapter(new InMemoryHttpAdapter())
			.adminClient(false)
			.jobs({ driver: 'sync', jobs: [ok, bad] });
		await panel.start(0);
		try {
			await ok.dispatch({ n: 7 }, { delay: '1h' });
			expect(ran).toEqual([7]);
			await expect(bad.dispatch(undefined as any)).rejects.toThrow('sync boom');
			await expect(panel.work()).rejects.toThrow(/sync/);
		} finally {
			await panel.stop();
		}
	});
});
