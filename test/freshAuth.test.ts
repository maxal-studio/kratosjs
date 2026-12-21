import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestClient } from '../src/http/testing';
import { EntitySchema } from '@mikro-orm/core';
import { SqliteDriver } from '@mikro-orm/sqlite';
import {
	Action,
	BaseResource,
	emailCode,
	password,
	requireFreshAuth,
	sessionGuard,
	TableBuilder,
	tokenGuard,
} from '../src';
import { ALICE, BOB, startAuthPanel } from './authPanel';

/**
 * Step-up (Gamnoid #8, #38): `requireFreshAuth({ within, methods })` on routes and actions,
 * `POST /auth/confirm { method, payload }` with a password or a registered confirm method
 * (`registerConfirmMethod`, the 2FA plugin's TOTP), one attempt budget per user per factor on
 * store.counters, the session stamped and rotated, tokens never fresh.
 */
const codes: string[] = [];
let totpUsers = new Set<string>(['2']);
let flakyOn = false;
let ctx: Awaited<ReturnType<typeof startAuthPanel>>;

beforeAll(async () => {
	ctx = await startAuthPanel({
		auth: {
			methods: [password({ cost: 4 }), emailCode({ send: async m => void codes.push(m.code) })],
		},
		configure: panel => {
			panel.registerConfirmMethod({
				name: 'totp',
				challengeTypes: ['2fa-totp'],
				isAvailable: user => totpUsers.has(user.id),
				verify: (_user, payload) => (payload as { code?: string })?.code === '123456',
			});
			// A method whose check fails with an error (a provider outage, a bug)
			panel.registerConfirmMethod({
				name: 'flaky',
				isAvailable: () => flakyOn,
				verify: () => {
					throw new Error('the check broke');
				},
			});
			panel.route('post', '/danger', { auth: 'required' }, requireFreshAuth(panel), (_req, reply) =>
				reply.json({ ok: true }),
			);
			panel.route(
				'post',
				'/danger-totp',
				{ auth: 'required', freshAuth: { within: '5m', methods: ['totp'] } },
				(_req, reply) => reply.json({ ok: true }),
			);
			panel.route('post', '/api/danger', { guard: ['admin', 'api'] }, requireFreshAuth(panel), (_req, reply) =>
				reply.json({ ok: true }),
			);
			panel.route('post', '/api/tokens', { auth: 'required' }, async (req, reply) => {
				const created = await panel.auth().tokens.create({ guard: 'api', req, name: 'mine', expiresIn: '1d' });
				reply.json({ id: created.id });
			});
		},
	});
});

afterAll(async () => {
	await ctx.stop();
});

afterEach(async () => {
	codes.length = 0;
	totpUsers = new Set(['2']);
	flakyOn = false;
	vi.useRealTimers();
	for (const key of ctx.store.counterKeys()) await ctx.store.counters.reset(key);
});

const acting = async (id = 1) => {
	const client = createTestClient(ctx.panel);
	await client.actingAs({ id });
	return client;
};

describe('requireFreshAuth()', () => {
	it('answers 403 fresh_auth_required with the methods the user can confirm with (Gamnoid #8)', async () => {
		const client = await acting(1);
		const res = await client.post<{ code: string; details: { methods: Array<{ name: string }> } }>(
			'/danger',
			{},
			{ root: true },
		);
		expect(res.status).toBe(403);
		expect(res.body.code).toBe('fresh_auth_required');
		expect(res.body.details.methods.map(m => m.name).sort()).toEqual(['emailCode', 'password']);
	});

	it('passes right after a password sign-in (the sign-in counts as fresh)', async () => {
		const client = createTestClient(ctx.panel);
		await client.login({ email: ALICE.email, password: ALICE.password });
		expect((await client.post('/danger', {}, { root: true })).status).toBe(200);
	});

	it('passes after POST /auth/confirm with the password, which rotates the session', async () => {
		const client = await acting(1);
		const before = client.cookie('kratos_admin_session');
		const confirm = await client.post<{ status: string; method: string; csrfToken: string }>('/auth/confirm', {
			method: 'password',
			payload: { password: ALICE.password },
		});
		expect(confirm.status).toBe(200);
		expect(confirm.body).toMatchObject({ status: 'confirmed', method: 'password' });
		expect(client.cookie('kratos_admin_session')).not.toBe(before);
		expect((await client.post('/danger', {}, { root: true })).status).toBe(200);
	});

	it('expires after `within`', async () => {
		const client = await acting(1);
		await client.post('/auth/confirm', { method: 'password', payload: { password: ALICE.password } });
		const now = Date.now();
		vi.spyOn(Date, 'now').mockReturnValue(now + 6 * 60_000);
		const res = await client.post<{ code: string }>('/danger', {}, { root: true });
		expect(res.status).toBe(403);
		expect(res.body.code).toBe('fresh_auth_required');
	});

	it('a TOTP requirement: a password confirm does not do, and a user without 2FA gets enrolment_required', async () => {
		const bob = createTestClient(ctx.panel);
		await bob.login({ email: BOB.email, password: BOB.password });
		const needs = await bob.post<{
			code: string;
			details: { methods: Array<{ name: string; challengeType?: string }> };
		}>('/danger-totp', {}, { root: true });
		expect(needs.status).toBe(403);
		expect(needs.body.details.methods).toEqual([{ name: 'totp', challengeType: '2fa-totp' }]);
		const wrong = await bob.post('/auth/confirm', { method: 'totp', payload: { code: '000000' } });
		expect(wrong.status).toBe(401);
		const right = await bob.post('/auth/confirm', { method: 'totp', payload: { code: '123456' } });
		expect(right.status).toBe(200);
		expect((await bob.post('/danger-totp', {}, { root: true })).status).toBe(200);

		const alice = createTestClient(ctx.panel);
		await alice.login({ email: ALICE.email, password: ALICE.password });
		const enrol = await alice.post<{ code: string }>('/danger-totp', {}, { root: true });
		expect(enrol.status).toBe(403);
		expect(enrol.body.code).toBe('enrolment_required');
		// And a TOTP confirm for a user without 2FA never passes
		expect((await alice.post('/auth/confirm', { method: 'totp', payload: { code: '123456' } })).status).toBe(400);
	});

	it('limits wrong confirmations per user and factor on store.counters (Gamnoid #38)', async () => {
		const client = await acting(2);
		const statuses: number[] = [];
		for (let i = 0; i < 11; i++) {
			statuses.push((await client.post('/auth/confirm', { method: 'totp', payload: { code: '000000' } })).status);
		}
		expect(statuses.slice(0, 10).every(status => status === 401)).toBe(true);
		expect(statuses[10]).toBe(429);
		// The right code is refused too while the budget is spent, from any session of the user
		const other = await acting(2);
		expect((await other.post('/auth/confirm', { method: 'totp', payload: { code: '123456' } })).status).toBe(429);
		expect(ctx.store.counterKeys()).toContain('factor:totp:admins:2');
	});

	it('a confirm method whose verify throws counts the attempt as a failure (wave 6)', async () => {
		flakyOn = true;
		const client = await acting(1);
		const statuses: number[] = [];
		for (let i = 0; i < 11; i++) {
			statuses.push((await client.post('/auth/confirm', { method: 'flaky', payload: {} })).status);
		}
		expect(statuses.slice(0, 10).every(status => status === 401)).toBe(true);
		expect(statuses[10]).toBe(429);
		expect(ctx.store.counterKeys()).toContain('factor:flaky:admins:1');
	});

	it('shares the password budget with sign-in', async () => {
		const client = await acting(1);
		for (let i = 0; i < 10; i++) {
			await client.post('/auth/confirm', { method: 'password', payload: { password: 'wrong' } });
		}
		await expect(
			createTestClient(ctx.panel).login({ email: ALICE.email, password: ALICE.password }),
		).rejects.toThrow(/429/);
	});

	it('confirms with an email code (users without a password)', async () => {
		const client = await acting(1);
		const start = await client.post('/auth/confirm/start', { method: 'emailCode' });
		expect(start.status).toBe(200);
		await new Promise(resolve => setTimeout(resolve, 20));
		expect(codes).toHaveLength(1);
		const done = await client.post('/auth/confirm', { method: 'emailCode', payload: { code: codes[0] } });
		expect(done.status).toBe(200);
		expect((await client.post('/danger', {}, { root: true })).status).toBe(200);
	});

	it('a token is never fresh', async () => {
		const token = await ctx.panel
			.auth()
			.tokens.create({ guard: 'api', user: { id: 1 }, name: 't', expiresIn: '1d' });
		const res = await createTestClient(ctx.panel)
			.withToken(token.plainText)
			.post<{ code: string }>('/api/danger', {}, { root: true });
		expect(res.status).toBe(403);
		expect(res.body.code).toBe('fresh_auth_required');
	});

	it('gates tokens.create({ req }) by default', async () => {
		const client = await acting(1);
		const refused = await client.post<{ code: string }>('/api/tokens', {}, { root: true });
		expect(refused.status).toBe(403);
		expect(refused.body.code).toBe('fresh_auth_required');
		await client.post('/auth/confirm', { method: 'password', payload: { password: ALICE.password } });
		expect((await client.post('/api/tokens', {}, { root: true })).status).toBe(200);
	});

	it('emits fresh_auth_passed and fresh_auth_failed', async () => {
		const events: string[] = [];
		const offs = [
			ctx.panel.auth().on('fresh_auth_passed', e => void events.push(`passed:${e.method}:${e.userId}`)),
			ctx.panel.auth().on('fresh_auth_failed', e => void events.push(`failed:${e.method}:${e.reason}`)),
		];
		const client = await acting(1);
		await client.post('/auth/confirm', { method: 'password', payload: { password: 'nope' } });
		await client.post('/auth/confirm', { method: 'password', payload: { password: ALICE.password } });
		offs.forEach(off => off());
		expect(events).toEqual(['failed:password:verification_failed', 'passed:password:1']);
	});

	it('GET /auth/confirm lists the methods the user can confirm with', async () => {
		const bob = await acting(2);
		const res = await bob.get<{ methods: Array<{ name: string }> }>('/auth/confirm');
		expect(res.body.methods.map(m => m.name).sort()).toEqual(['emailCode', 'password', 'totp']);
	});

	it('a sign-in challenge of a confirm method counts as fresh for that method', async () => {
		const panel2 = await startAuthPanel({
			auth: { methods: [password({ cost: 4 })] },
			configure: panel => {
				panel.registerAuthChallenge({
					type: '2fa-totp',
					isRequired: user => user.id === '2',
					verify: (_u, payload) => (payload as { code?: string })?.code === '123456',
				});
				panel.registerConfirmMethod({
					name: 'totp',
					challengeTypes: ['2fa-totp'],
					isAvailable: user => user.id === '2',
					verify: () => false,
				});
				panel.route(
					'post',
					'/danger-totp',
					{ auth: 'required', freshAuth: { methods: ['totp'] } },
					(_r, reply) => reply.json({ ok: true }),
				);
			},
		});
		try {
			const client = createTestClient(panel2.panel);
			await client.login({ email: BOB.email, password: BOB.password });
			await client.post('/auth/challenge', { type: '2fa-totp', payload: { code: '123456' } });
			expect((await client.post('/danger-totp', {}, { root: true })).status).toBe(200);
		} finally {
			await panel2.stop();
		}
	});
});

describe('a throwing sign-in challenge of a confirm method (wave 6)', () => {
	it("spends an attempt of the factor's budget", async () => {
		const panel2 = await startAuthPanel({
			auth: { methods: [password({ cost: 4 })] },
			configure: panel => {
				panel.registerAuthChallenge({
					type: '2fa-totp',
					isRequired: user => user.id === '2',
					verify: () => {
						throw new Error('the check broke');
					},
				});
				panel.registerConfirmMethod({
					name: 'totp',
					challengeTypes: ['2fa-totp'],
					isAvailable: () => true,
					verify: () => false,
				});
			},
		});
		try {
			const client = createTestClient(panel2.panel);
			await client.login({ email: BOB.email, password: BOB.password });
			const res = await client.post('/auth/challenge', { type: '2fa-totp', payload: { code: '1' } });
			expect(res.status).toBeGreaterThanOrEqual(400);
			expect(panel2.store.counterKeys()).toContain('factor:totp:admins:2');
		} finally {
			await panel2.stop();
		}
	});
});

describe('requireFreshAuth on actions', () => {
	it('refuses an action that requires fresh auth until the user confirms', async () => {
		const Thing = new EntitySchema<any>({
			name: 'FreshThing',
			properties: { id: { type: 'number', primary: true, autoincrement: true } } as any,
		});
		const ran: string[] = [];
		class ThingResource extends BaseResource {
			static slug = 'things';
			static entity = Thing;
			static table() {
				return TableBuilder.make().headerActions([
					Action.make('wipe').requireFreshAuth({ within: '5m' }),
					Action.make('export-things').exportsTo('csv').requireFreshAuth({ within: '5m' }),
				]);
			}
			static actions() {
				return {
					wipe: async () => {
						ran.push('wipe');
						return { success: true };
					},
				};
			}
		}
		const panel3 = await startAuthPanel({
			auth: {
				guards: { admin: sessionGuard({ users: 'admins' }), api: tokenGuard({ users: 'admins' }) },
				methods: [password({ cost: 4 })],
			},
			configure: panel => {
				panel
					.orm(
						{ driver: SqliteDriver, dbName: ':memory:', entities: [Thing], allowGlobalContext: true },
						{ migrate: false, updateSchema: true },
					)
					.resources([ThingResource as any])
					.registerExporter('csv', () => ({
						content: 'id',
						contentType: 'text/csv',
						filename: 'things.csv',
					}));
			},
		});
		try {
			const client = createTestClient(panel3.panel);
			await client.actingAs({ id: 1 });
			const schema = await client.get<{
				schema: { headerActions: Array<{ name: string; freshAuth?: unknown }> };
			}>('/things/schema/table');
			expect(schema.body.schema.headerActions.find(a => a.name === 'wipe')?.freshAuth).toEqual({ within: 300 });
			const refused = await client.post<{ code: string }>('/things/actions', {
				action: 'wipe',
				data: { recordIds: [], formData: {} },
			});
			expect(refused.status).toBe(403);
			expect(refused.body.code).toBe('fresh_auth_required');
			expect(ran).toEqual([]);
			// The export endpoint runs an export action too: the same requirement holds there
			const exportRefused = await client.post<{ code: string }>('/things/export', {
				format: 'csv',
				action: 'export-things',
			});
			expect(exportRefused.status).toBe(403);
			expect(exportRefused.body.code).toBe('fresh_auth_required');
			await client.post('/auth/confirm', { method: 'password', payload: { password: ALICE.password } });
			expect((await client.post('/things/export', { format: 'csv', action: 'export-things' })).status).toBe(200);
			const done = await client.post('/things/actions', {
				action: 'wipe',
				data: { recordIds: [], formData: {} },
			});
			expect(done.status).toBe(200);
			expect(ran).toEqual(['wipe']);
		} finally {
			await panel3.stop();
		}
	});
});
