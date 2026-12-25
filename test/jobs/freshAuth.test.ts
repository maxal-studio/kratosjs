import { afterEach, describe, expect, it } from 'vitest';
import { Panel } from '../../src';
import { InMemoryHttpAdapter, createTestClient } from '../../src/http/testing';
import { MemoryAuthStore } from '../../src/auth/store/memory';
import { memoryUsers } from '../../src/auth/users';
import { newJob } from './storeContract';

let panel: Panel | undefined;
afterEach(async () => {
	await panel?.stop();
	panel = undefined;
});

async function start(freshAuth: any) {
	panel = Panel.make('admin')
		.httpAdapter(new InMemoryHttpAdapter())
		.adminClient(false)
		.auth({
			secret: 'jobs-fresh-auth-secret-0123456789abcdef',
			store: new MemoryAuthStore(),
			users: {
				default: memoryUsers([{ id: 1, email: 'ops@example.com', password: 'ops-password' }], { cost: 4 }),
			},
		})
		.jobs({ driver: 'sync', admin: { access: () => true, freshAuth } });
	await panel.start(0);
	const job = newJob({ runAt: new Date(Date.now() + 60_000) });
	const store = panel.getJobs().store();
	await store.enqueue(job, Date.now());
	await store.syncSchedules([{ name: 's', job: 'x', spec: 'every:60000', nextRunAt: Date.now() + 60_000 }], 0);
	return job.id;
}

const cancel = (id: string) => ({ action: 'cancel', data: { recordIds: [id] } });

describe('jobs({ admin: { freshAuth } })', () => {
	it('the actions ask for a recent sign-in; the pages themselves do not', async () => {
		const id = await start(true);
		// actingAs() is signed in but never fresh
		const stale = await createTestClient(panel!).actingAs({ id: 1 });
		expect((await stale.post('/kratos-jobs/list', {})).status).toBe(200);
		const refused = await stale.post<any>('/kratos-jobs/actions', cancel(id));
		expect(refused.status).toBe(403);
		expect(JSON.stringify(refused.body)).toContain('fresh_auth_required');
		const pause = await stale.post<any>('/kratos-job-schedules/actions', {
			action: 'pause',
			data: { recordIds: ['s'] },
		});
		expect(pause.status).toBe(403);
		expect((await panel!.getJobs().get(id))?.state).toBe('queued');
		expect((await panel!.getJobs().listSchedules())[0].paused).toBe(false);

		const fresh = createTestClient(panel!);
		await fresh.login({ email: 'ops@example.com', password: 'ops-password' });
		expect((await fresh.post('/kratos-jobs/actions', cancel(id))).status).toBe(200);
		expect((await panel!.getJobs().get(id))?.state).toBe('cancelled');
	});

	it('takes options, and tells the admin about them on every action', async () => {
		await start({ within: '2m' });
		const client = await createTestClient(panel!).actingAs({ id: 1 });
		for (const [slug, names] of [
			['kratos-jobs', ['retry', 'cancel']],
			['kratos-job-schedules', ['pause', 'resume', 'runNow']],
		] as const) {
			const { body } = await client.get<any>(`/${slug}/schema/table`);
			expect(body.schema.actions.map((a: any) => a.name)).toEqual(names);
			for (const action of body.schema.actions) expect(action.freshAuth).toMatchObject({ within: 120 });
		}
	});

	it('is off by default; a bad option fails start()', async () => {
		const id = await start(undefined);
		const stale = await createTestClient(panel!).actingAs({ id: 1 });
		expect((await stale.post('/kratos-jobs/actions', cancel(id))).status).toBe(200);
		await panel!.stop();
		await expect(start({ within: 'soon' })).rejects.toThrow();
		panel = undefined;
	});
});
