import { describe, expect, it } from 'vitest';
import { Panel, Plugin } from '../src';
import { InMemoryHttpAdapter, createTestClient } from '../src/http/testing';
import { MemoryAuthStore } from '../src/auth/store/memory';
import { memoryUsers } from '../src/auth/users';

/**
 * A panel kept one action access hook: a permissions plugin's (registered in start()) replaced the
 * app's without a word. Now every hook has a say, and all must allow the action.
 */
type Role = Record<string, string[]>;

/** Like the official permissions plugin: a role runs only the actions its grant names. */
class RolesPlugin extends Plugin {
	constructor(private readonly roles: Record<string, Role>) {
		super();
	}
	getName() {
		return 'permissions';
	}
	register(panel: Panel): void {
		const grant = (user: any, slug: string) => this.roles[user?.email]?.[slug];
		panel.registerCapabilitiesFilterHook((capabilities, slug, user) =>
			grant(user, slug) ? capabilities : { canCreate: false, canEdit: false, canDelete: false, canView: false },
		);
		panel.registerActionAccessCheckHook((action, slug, user) => grant(user, slug)?.includes(action) ?? false);
	}
}

const FAILED = '01J0000000000000000000000B';

async function start(configure: (panel: Panel) => void = () => undefined) {
	const panel = Panel.make('admin')
		.httpAdapter(new InMemoryHttpAdapter())
		.adminClient(false)
		.auth({
			secret: 'action-access-hooks-secret-0123456789abcdef',
			store: new MemoryAuthStore(),
			users: {
				default: memoryUsers(
					[
						{ id: 1, email: 'viewer@example.com', password: 'viewer-password' },
						{ id: 2, email: 'operator@example.com', password: 'operator-password' },
					],
					{ cost: 4 },
				),
			},
		})
		.jobs({ driver: 'sync' })
		.plugins([
			new RolesPlugin({
				'viewer@example.com': { 'kratos-jobs': [] },
				'operator@example.com': { 'kratos-jobs': ['retry', 'cancel'] },
			}),
		]);
	configure(panel);
	await panel.start(0);
	const store = panel.getJobs().store();
	await store.enqueue(
		{
			id: FAILED,
			name: 'mail',
			queue: 'default',
			data: null,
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
		},
		Date.now(),
	);
	const [claimed] = await store.claim('w', ['default'], 1, Date.now() + 1, 30_000);
	await store.fail(FAILED, claimed.claimToken, Date.now(), { name: 'E', message: '' }, null);
	const as = async (name: string) => {
		const client = createTestClient(panel);
		await client.login({ email: `${name}@example.com`, password: `${name}-password` });
		return client;
	};
	const retry = async (name: string) =>
		(await (await as(name)).post('/kratos-jobs/actions', { action: 'retry', data: { recordIds: [FAILED] } }))
			.status;
	const state = async () => (await panel.getJobs().get(FAILED))?.state;
	return { panel, as, retry, state };
}

describe('action access hooks', () => {
	it('a role that may only view the jobs page sees it and runs none of its actions', async () => {
		const { panel, as, retry, state } = await start();
		expect((await (await as('viewer')).post('/kratos-jobs/list', {})).status).toBe(200);
		expect(await retry('viewer')).toBe(403);
		expect(await state()).toBe('failed');
		expect(await retry('operator')).toBe(200);
		expect(await state()).toBe('queued');
		await panel.stop();
	});

	it("the app's hook keeps its say beside a plugin's", async () => {
		const asked: string[] = [];
		const { panel, retry, state } = await start(p =>
			p.registerActionAccessCheckHook(async (action, slug, user) => {
				asked.push(`${slug}.${action} ${user?.email}`);
				return action !== 'retry';
			}),
		);
		expect(await retry('operator')).toBe(403);
		expect(await state()).toBe('failed');
		expect(asked).toEqual(['kratos-jobs.retry operator@example.com']);
		await panel.stop();
	});

	it("an app hook that allows doesn't overrule the plugin's no, before or after it", async () => {
		const { panel, retry } = await start(p => p.registerActionAccessCheckHook(() => true));
		expect(await retry('viewer')).toBe(403);
		expect(await retry('operator')).toBe(200);
		panel.registerActionAccessCheckHook(() => true);
		expect(await retry('viewer')).toBe(403);
		await panel.stop();
	});
});
