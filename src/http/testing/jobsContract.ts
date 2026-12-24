/**
 * The contract suite's JOBS section: the jobs pages are core resources served by every adapter.
 * A real `Panel` (memory auth store and users, the `sync` driver's memory job store; no
 * database) checks that the pages are closed by default, open only to whom `admin.access`
 * lets in, never send job data or (unless asked) error texts, and that the row actions work.
 *
 * Like the rest of the suite it must NOT import vitest: the caller injects the test tools.
 */
import { Panel } from '../../Panel';
import { sessionGuard } from '../../auth/guards';
import { memoryUsers } from '../../auth/users';
import { MemoryAuthStore } from '../../auth/store/memory';
import { defineJob } from '../../jobs/defineJob';
import type { NewJob } from '../../jobs/types';
import type { KratosHttpAdapter } from '../KratosHttpAdapter';
import { createTestClient } from './testClient';
import type { ContractSuiteTestTools } from './contractSuite';

const SECRET = 'contract-suite-jobs-secret-0123456789abcdef';

function job(id: string, data: unknown): NewJob {
	return {
		id,
		name: 'contract-job',
		queue: 'default',
		data,
		priority: 0,
		maxAttempts: 1,
		runAt: new Date(),
		createdAt: new Date(),
		uniqueKey: null,
		uniqueUntil: null,
		uniqueWhile: null,
		locale: null,
		schedule: null,
		giveUpAt: null,
		description: 'Invoice #7',
	};
}

export function runJobsContractSection(
	name: string,
	createAdapter: () => KratosHttpAdapter,
	tools: ContractSuiteTestTools,
): void {
	const { describe, it, beforeAll, afterAll, expect } = tools;

	for (const variant of ['closed by default', 'admin.access'] as const) {
		describe(`HTTP adapter contract: ${name} — jobs pages (${variant})`, () => {
			let panel: Panel;
			const users = memoryUsers(
				[
					{ id: 1, email: 'admin@example.com', name: 'Admin', password: 'admin-password' },
					{ id: 2, email: 'staff@example.com', name: 'Staff', password: 'staff-password' },
				],
				{ cost: 4 },
			);

			beforeAll(async () => {
				const contractJob = defineJob({ name: 'contract-job', handle: async () => undefined });
				panel = Panel.make('contract-jobs').httpAdapter(createAdapter()).adminClient(false);
				panel.http({ host: '127.0.0.1' });
				panel
					.auth({
						secret: SECRET,
						users: { admins: users },
						guards: { admin: sessionGuard({ users: 'admins' }) },
						store: new MemoryAuthStore(),
					})
					.jobs({
						driver: 'sync',
						jobs: [contractJob],
						...(variant === 'admin.access'
							? { admin: { access: (user: any) => user?.email === 'admin@example.com' } }
							: {}),
					});
				await panel.start(0);
				const store = panel.getJobs().store();
				// A waits (a day away), so the claim below takes B
				const waiting = job('01J0000000000000000000000A', { secret: 'card-4242' });
				waiting.runAt = new Date(Date.now() + 86_400_000);
				await store.enqueue(waiting, Date.now());
				const failed = job('01J0000000000000000000000B', { secret: 'token-xyz' });
				await store.enqueue(failed, Date.now());
				const [claimed] = await store.claim('w', ['default'], 1, Date.now() + 1, 30_000);
				if (claimed?.id !== failed.id) throw new Error('jobs contract: the seed claimed the wrong job');
				await store.fail(
					claimed.id,
					claimed.claimToken,
					Date.now(),
					{ name: 'PaymentError', message: 'card 4242 declined' },
					null,
				);
			});

			afterAll(async () => {
				await panel?.stop();
			});

			const signedIn = async (email: string, password: string) => {
				const client = createTestClient(panel);
				await client.login({ email, password });
				return client;
			};

			if (variant === 'closed by default') {
				it('a signed-in user does not see the jobs pages: not in the navigation, 403 on the API', async () => {
					const client = await signedIn('admin@example.com', 'admin-password');
					const meta = await client.get<any>('/meta');
					expect(meta.status).toBe(200);
					expect(meta.body.resources.map((r: any) => r.slug)).not.toContain('kratos-jobs');
					expect((await client.get('/kratos-jobs/schema/table')).status).toBe(403);
					expect((await client.post('/kratos-jobs/list', {})).status).toBe(403);
					expect((await client.get('/kratos-jobs/01J0000000000000000000000A')).status).toBe(403);
					expect((await client.get('/kratos-job-workers/schema/table')).status).toBe(403);
				});
				it('signed out: 401', async () => {
					const client = createTestClient(panel);
					expect((await client.post('/kratos-jobs/list', {})).status).toBe(401);
				});
				return;
			}

			it('admin.access lets one user in; the list carries no job data and only error names', async () => {
				const admin = await signedIn('admin@example.com', 'admin-password');
				const meta = await admin.get<any>('/meta');
				const slugs: string[] = meta.body.resources.map((r: any) => r.slug);
				for (const slug of ['kratos-jobs', 'kratos-job-schedules', 'kratos-job-workers']) {
					expect(slugs).toContain(slug);
				}
				const list = await admin.post<any>('/kratos-jobs/list', {});
				expect(list.status).toBe(200);
				const text = JSON.stringify(list.body);
				expect(text).not.toContain('card-4242');
				expect(text).not.toContain('token-xyz');
				expect(text).not.toContain('declined');
				expect(text).toContain('Invoice #7');
				const failed = list.body.data.find((row: any) => row.id === '01J0000000000000000000000B');
				expect(failed.state).toBe('Failed'); // the badge's text
				expect(failed.error).toBe('PaymentError');
				const one = await admin.get<any>('/kratos-jobs/01J0000000000000000000000A');
				expect(one.status).toBe(200);
				expect(JSON.stringify(one.body)).not.toContain('card-4242');
				// The admin adds its own "All" tab, so the list must not bring a second one
				const table = await admin.get<any>('/kratos-jobs/schema/table');
				const schema = table.body.schema ?? table.body;
				const tabs = schema.tabs.map((tab: any) => tab.key);
				expect(tabs).toEqual(['queued', 'running', 'completed', 'failed', 'cancelled']);
				// The badge colour is looked up by the text shown; an action's colour is a CSS class
				const state = schema.columns.find((column: any) => column.name === 'state');
				expect(state.color[failed.state]).toBe('danger');
				const cancel = schema.actions.find((action: any) => action.name === 'cancel');
				expect(cancel.color).toBe('text-danger');
				expect(cancel.hasHandler).toBe(true); // or the admin's button does nothing
				// No writes through the CRUD routes
				expect((await admin.post('/kratos-jobs', { name: 'x' })).status).toBe(403);
				expect(
					(await admin.post('/kratos-jobs/bulk-delete', { ids: ['01J0000000000000000000000A'] })).status,
				).toBe(403);
			});

			it('retry and cancel run as row actions', async () => {
				const admin = await signedIn('admin@example.com', 'admin-password');
				const retried = await admin.post<any>('/kratos-jobs/actions', {
					action: 'retry',
					data: { recordIds: ['01J0000000000000000000000B'] },
				});
				expect(retried.status).toBe(200);
				expect((await panel.getJobs().get('01J0000000000000000000000B'))?.state).toBe('queued');
				const cancelled = await admin.post<any>('/kratos-jobs/actions', {
					action: 'cancel',
					data: { recordIds: ['01J0000000000000000000000A'] },
				});
				expect(cancelled.status).toBe(200);
				expect((await panel.getJobs().get('01J0000000000000000000000A'))?.state).toBe('cancelled');
			});

			it('a user admin.access refuses gets 403 everywhere, actions included', async () => {
				const staff = await signedIn('staff@example.com', 'staff-password');
				const meta = await staff.get<any>('/meta');
				expect(meta.body.resources.map((r: any) => r.slug)).not.toContain('kratos-jobs');
				expect((await staff.post('/kratos-jobs/list', {})).status).toBe(403);
				expect((await staff.get('/kratos-job-schedules/schema/form')).status).toBe(403);
				const action = await staff.post('/kratos-jobs/actions', {
					action: 'retry',
					data: { recordIds: ['01J0000000000000000000000B'] },
				});
				expect(action.status).toBe(403);
			});
		});
	}
}
