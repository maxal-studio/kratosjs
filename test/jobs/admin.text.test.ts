/** What the jobs pages show: found in a real browser, where the raw stored forms looked wrong. */
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteDriver } from '@mikro-orm/sqlite';
import { Panel } from '../../src';
import { InMemoryHttpAdapter } from '../../src/http/testing';
import { describeSpec } from '../../src/jobs/admin/jobsAdmin';
import { defineJob } from '../../src/jobs/defineJob';
import { schedule } from '../../src/jobs/schedule';

let panel: Panel | undefined;
afterEach(async () => {
	await panel?.stop({ closeDatabase: true });
	panel = undefined;
});

describe('what the jobs pages show', () => {
	it('a schedule reads as words, not as its stored form', async () => {
		const job = defineJob({ name: 'j', handle: async () => undefined });
		panel = Panel.make('admin')
			.httpAdapter(new InMemoryHttpAdapter())
			.adminClient(false)
			.orm(
				{
					driver: SqliteDriver,
					dbName: ':memory:',
					entities: [],
					allowGlobalContext: true,
					discovery: { warnWhenNoEntities: false },
				},
				{ migrate: false, updateSchema: true },
			)
			.jobs({ jobs: [job] });
		await panel.start(0);
		const text = (s: ReturnType<typeof schedule>) => describeSpec(s.spec());
		expect(text(schedule('a', job).cron('0 3 * * *', { tz: 'Europe/Tirane' }))).toBe('0 3 * * * (Europe/Tirane)');
		expect(text(schedule('b', job).every('10s'))).toBe('every 10 s');
		expect(text(schedule('c', job).every('15m'))).toBe('every 15 min');
		expect(text(schedule('d', job).every('90m'))).toBe('every 90 min');
		expect(text(schedule('e', job).every('1d'))).toBe('every 1 d');
	});
});
