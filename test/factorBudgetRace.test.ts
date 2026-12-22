import { MikroORM } from '@mikro-orm/core';
import { SqliteDriver } from '@mikro-orm/sqlite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { authEntities, MikroOrmAuthStore, password, type AuthChallengeProvider, type AuthStore } from '../src';
import { MemoryAuthStore, createTestClient, memoryUsers } from '../src/http/testing';
import { verifyPassword } from '../src/auth/password';
import { ALICE, BOB, startAuthPanel } from './authPanel';

const CAROL = { id: 3, email: 'carol@example.com', name: 'Carol', password: 'carol-password' };

/**
 * The factor budget under parallel guesses (W7 core item 1, security): core checked the budget
 * before the answer and counted after it, so N parallel wrong guesses all saw an open budget and
 * were all checked. An attempt is now reserved atomically (one `counters.increment`) before the
 * check, so with a budget of 5 at most 5 answers are checked and the rest answer 429, on the
 * MemoryAuthStore and on the MikroORM store (SQLite).
 */
const MAX = 5;
const PARALLEL = 12;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

let orm: MikroORM;
beforeAll(async () => {
	orm = await MikroORM.init({
		driver: SqliteDriver,
		dbName: ':memory:',
		entities: authEntities('sql') as any,
		allowGlobalContext: true,
	});
	await orm.schema.create();
});
afterAll(async () => {
	await orm?.close(true);
});

const stores: Array<{ name: string; make: () => Promise<AuthStore> }> = [
	{ name: 'MemoryAuthStore', make: async () => new MemoryAuthStore() },
	{
		name: 'MikroOrmAuthStore (sqlite)',
		make: async () => {
			const em = orm.em.fork();
			for (const entity of authEntities('sql')) await em.nativeDelete(entity as any, {});
			return new MikroOrmAuthStore(orm);
		},
	},
];

describe.each(stores)('the factor budget under parallel guesses on $name', ({ make }) => {
	let ctx: Awaited<ReturnType<typeof startAuthPanel>>;
	let verifyCalls = 0;
	let challengeChecks = 0;
	let challengeOn = false;
	let passwordChecks = 0;

	// A password check that takes a while (a real bcrypt cost): parallel sign-ins overlap in it
	const base = memoryUsers([ALICE, BOB, CAROL]);
	const admins = {
		...base,
		bind: (bindCtx: Parameters<typeof base.bind>[0]) => ({
			...base.bind(bindCtx),
			verifyPassword: async (plain: string, hash: string | undefined | null) => {
				passwordChecks++;
				await sleep(15);
				return verifyPassword(plain, hash);
			},
		}),
	};

	const totpChallenge: AuthChallengeProvider = {
		type: '2fa-totp',
		isRequired: async () => challengeOn,
		getChallengeData: async () => ({}),
		verify: async (_user, payload) => {
			challengeChecks++;
			await sleep(15);
			return (payload as { code?: string })?.code === '123456';
		},
	};

	beforeAll(async () => {
		ctx = await startAuthPanel({
			store: (await make()) as MemoryAuthStore,
			auth: {
				users: { admins },
				methods: [password({ cost: 4 })],
				// Wide sign-in and challenge limits: the factor budget is the limit under test
				loginAttempts: { perIdentifier: 1000, perIp: 1000 },
				challengeAttempts: { perChallenge: 1000, perUser: 1000 },
				factorAttempts: { max: MAX, windowSeconds: 900 },
			},
			configure: panel => {
				panel.registerAuthChallenge(totpChallenge);
				panel.registerConfirmMethod({
					name: 'slow',
					isAvailable: () => true,
					verify: async (_user, payload) => {
						verifyCalls++;
						await sleep(15);
						return (payload as { code?: string })?.code === 'right';
					},
				});
				panel.registerConfirmMethod({
					name: 'totp',
					challengeTypes: ['2fa-totp'],
					isAvailable: () => true,
					verify: async () => false,
				});
			},
		});
	});
	afterAll(async () => {
		await ctx?.stop();
	});
	beforeEach(() => {
		verifyCalls = 0;
		challengeChecks = 0;
		passwordChecks = 0;
		challengeOn = false;
	});

	const count = (statuses: number[], status: number) => statuses.filter(s => s === status).length;

	it('POST /auth/confirm: at most `max` parallel wrong answers are checked, the rest answer 429', async () => {
		const client = createTestClient(ctx.panel);
		await client.actingAs({ id: 1 });
		const statuses = (
			await Promise.all(
				Array.from({ length: PARALLEL }, () =>
					client.post('/auth/confirm', { method: 'slow', payload: { code: 'wrong' } }),
				),
			)
		).map(res => res.status);
		expect(verifyCalls).toBeLessThanOrEqual(MAX);
		expect(count(statuses, 401)).toBeLessThanOrEqual(MAX);
		expect(count(statuses, 429)).toBeGreaterThanOrEqual(PARALLEL - MAX);
		expect(count(statuses, 401) + count(statuses, 429)).toBe(PARALLEL);
	});

	it('password sign-in: at most `max` parallel wrong passwords are checked for an account', async () => {
		const statuses = (
			await Promise.all(
				Array.from({ length: PARALLEL }, async () =>
					createTestClient(ctx.panel).post('/auth/login', {
						provider: 'password',
						email: CAROL.email,
						password: 'wrong-password',
					}),
				),
			)
		).map(res => res.status);
		expect(passwordChecks).toBeLessThanOrEqual(MAX);
		expect(count(statuses, 401)).toBeLessThanOrEqual(MAX);
		expect(count(statuses, 429)).toBeGreaterThanOrEqual(PARALLEL - MAX);
	});

	it('password sign-in: an unknown address has the same parallel budget (no enumeration)', async () => {
		const statuses = (
			await Promise.all(
				Array.from({ length: PARALLEL }, async () =>
					createTestClient(ctx.panel).post('/auth/login', {
						provider: 'password',
						email: 'nobody-parallel@example.com',
						password: 'wrong-password',
					}),
				),
			)
		).map(res => res.status);
		expect(count(statuses, 401)).toBeLessThanOrEqual(MAX);
		expect(count(statuses, 429)).toBeGreaterThanOrEqual(PARALLEL - MAX);
	});

	it("a sign-in challenge of a confirm method's factor: at most `max` parallel wrong codes are checked", async () => {
		challengeOn = true;
		const client = createTestClient(ctx.panel);
		const login = await client.login({ email: BOB.email, password: BOB.password });
		expect(login.body).toMatchObject({ status: 'challenge' });
		const statuses = (
			await Promise.all(
				Array.from({ length: PARALLEL }, () =>
					client.post('/auth/challenge', { type: '2fa-totp', payload: { code: '000000' } }),
				),
			)
		).map(res => res.status);
		expect(challengeChecks).toBeLessThanOrEqual(MAX);
		expect(count(statuses, 401)).toBeLessThanOrEqual(MAX);
		expect(count(statuses, 429)).toBeGreaterThanOrEqual(PARALLEL - MAX);
	});

	it('factors.reserve() lets at most `max` parallel attempts through (the API plugins use)', async () => {
		const factors = ctx.panel.auth().factors;
		const answers = await Promise.all(
			Array.from({ length: PARALLEL }, () => factors.reserve('plugin-factor', 'admins', '42')),
		);
		// The SQL store reads the count back after its atomic `hits = hits + 1`, so in a burst it
		// may see a later count and refuse a little early; it never lets more than `max` through
		const through = answers.filter(wait => wait === null).length;
		expect(through).toBeGreaterThanOrEqual(1);
		expect(through).toBeLessThanOrEqual(MAX);
		expect(answers.filter(wait => typeof wait === 'number' && wait > 0)).toHaveLength(PARALLEL - through);
		// A success clears it; a released reservation gives the attempt back
		await factors.succeeded('plugin-factor', 'admins', '42');
		expect(await factors.reserve('plugin-factor', 'admins', '42')).toBeNull();
		await factors.release('plugin-factor', 'admins', '42');
		for (let i = 0; i < MAX; i++) expect(await factors.reserve('plugin-factor', 'admins', '42')).toBeNull();
		expect(await factors.reserve('plugin-factor', 'admins', '42')).not.toBeNull();
	});
});
