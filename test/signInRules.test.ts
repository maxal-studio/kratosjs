import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HttpError, defineSignInMethod, password, sessionGuard } from '../src';
import type { AuthChallengeProvider, AuthHooks } from '../src';
import { ALICE, BOB, startAuthPanel } from './authPanel';

/**
 * Sign-in rules carried over from 4.x (authHardening, authManager, authChallengeRoute,
 * challengeSteps and authErrorMessages tested them on AuthManager and JWT challenge tokens):
 * login attempt limits, hooks, errors, malformed bodies, chained challenges, step lifetimes
 * and the challenge answers that say what to do next, on 5.0 guards and pending sessions.
 */
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** POST a sign-in with a fresh pre-session CSRF token (one browser per call). */
async function signIn(ctx: Awaited<ReturnType<typeof startAuthPanel>>, body: Record<string, unknown>) {
	const client = ctx.client();
	const res = await client.post<any>('/auth/login', { provider: 'password', ...body });
	return { ...res, client };
}

describe('login attempt limits', () => {
	let ctx: Awaited<ReturnType<typeof startAuthPanel>>;
	beforeAll(async () => {
		ctx = await startAuthPanel({ auth: { loginAttempts: { perIdentifier: 3, perIp: 6 } } });
	});
	afterAll(() => ctx.stop());

	it('answers 429 with Retry-After once an identifier has too many failures', async () => {
		for (let i = 0; i < 3; i++) {
			expect((await signIn(ctx, { email: BOB.email, password: 'nope' })).status).toBe(401);
		}
		const blocked = await signIn(ctx, { email: BOB.email, password: BOB.password });
		expect(blocked.status).toBe(429);
		expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
		expect(blocked.body.code).toBe('too_many_attempts');
	});

	it('limits by client IP across identifiers', async () => {
		// 3 failures above + 3 more for other identifiers reach the per-IP limit of 6
		for (const email of ['x1@example.com', 'x2@example.com', 'x3@example.com']) {
			expect((await signIn(ctx, { email, password: 'nope' })).status).toBe(401);
		}
		expect((await signIn(ctx, { email: ALICE.email, password: ALICE.password })).status).toBe(429);
	});

	it('can be turned off', async () => {
		const open = await startAuthPanel({ auth: { loginAttempts: false } });
		try {
			for (let i = 0; i < 12; i++) await signIn(open, { email: BOB.email, password: 'nope' });
			expect((await signIn(open, { email: BOB.email, password: BOB.password })).status).toBe(200);
		} finally {
			await open.stop();
		}
	});

	it('counts an attempt before the password check, so parallel guesses stop at the limit', async () => {
		let checked = 0;
		const slow = await startAuthPanel({
			auth: {
				methods: [
					password({
						limits: { perIdentifier: 5, perIp: 1000 },
						validateCredentials: async () => {
							checked++;
							await sleep(20);
							return null;
						},
					}),
				],
			},
		});
		try {
			const statuses = await Promise.all(
				Array.from({ length: 30 }, () => signIn(slow, { email: 'dave@example.com', password: 'x' })),
			).then(all => all.map(res => res.status));
			expect(checked).toBeLessThanOrEqual(5);
			expect(statuses.filter(s => s === 429).length).toBeGreaterThanOrEqual(25);
		} finally {
			await slow.stop();
		}
	});

	it('successful sign-ins do not use up the per-IP limit', async () => {
		const r = await startAuthPanel({ auth: { loginAttempts: { perIdentifier: 10, perIp: 3 } } });
		try {
			for (let i = 0; i < 6; i++) {
				expect((await signIn(r, { email: ALICE.email, password: ALICE.password })).status).toBe(200);
			}
		} finally {
			await r.stop();
		}
	});

	it('a successful sign-in clears the identifier count', async () => {
		const r = await startAuthPanel({ auth: { loginAttempts: { perIdentifier: 2, perIp: 100 } } });
		try {
			await signIn(r, { email: ALICE.email, password: 'nope' });
			expect((await signIn(r, { email: ALICE.email, password: ALICE.password })).status).toBe(200);
			await signIn(r, { email: ALICE.email, password: 'nope' });
			expect((await signIn(r, { email: ALICE.email, password: ALICE.password })).status).toBe(200);
		} finally {
			await r.stop();
		}
	});
});

describe('the password factor budget answers alike for unknown accounts (wave 6)', () => {
	let ctx: Awaited<ReturnType<typeof startAuthPanel>>;
	beforeAll(async () => {
		// More sign-in tries per address than per factor: the factor budget says 429 first
		ctx = await startAuthPanel({
			auth: { loginAttempts: { perIdentifier: 20, perIp: 1000 }, factorAttempts: { max: 3 } },
		});
	});
	afterAll(() => ctx.stop());

	it('an unknown email is blocked after as many failures as a known one', async () => {
		const answers = async (email: string) => {
			const statuses: number[] = [];
			for (let i = 0; i < 5; i++) statuses.push((await signIn(ctx, { email, password: 'nope' })).status);
			return statuses;
		};
		const known = await answers(BOB.email);
		const unknown = await answers('nobody@example.com');
		expect(known).toEqual([401, 401, 401, 429, 429]);
		expect(unknown).toEqual(known);
	});
});

describe('hooks, errors and malformed requests', () => {
	let ctx: Awaited<ReturnType<typeof startAuthPanel>>;
	const calls: string[] = [];
	let refuse = false;

	beforeAll(async () => {
		ctx = await startAuthPanel({
			auth: {
				methods: [
					password(),
					defineSignInMethod({
						name: 'boom',
						authenticate: async () => {
							throw new Error('SQLITE_ERROR: secret table detail');
						},
					}),
					defineSignInMethod({
						name: 'typed',
						authenticate: async () => {
							throw new HttpError(403, 'Your trial ended', { code: 'trial_ended' });
						},
					}),
				],
			},
			configure: panel => {
				const hooks = (tag: string): AuthHooks => ({
					beforeAuthenticate: async () => {
						calls.push(`${tag}:before`);
						if (refuse && tag === 'a') throw new HttpError(403, 'Sign-in is closed', { code: 'closed' });
					},
					afterAuthenticate: async () => void calls.push(`${tag}:after`),
					beforeIssueTokens: async () => void calls.push(`${tag}:issue`),
					onLoginSuccess: async () => void calls.push(`${tag}:success`),
					onLoginFailure: async () => void calls.push(`${tag}:failure`),
				});
				panel.registerAuthHook(hooks('a'));
				panel.registerAuthHook(hooks('b'));
			},
		});
	});
	afterAll(() => ctx.stop());
	beforeEach(() => {
		calls.length = 0;
		refuse = false;
	});

	it('runs lifecycle hooks in registration order', async () => {
		expect((await signIn(ctx, { email: ALICE.email, password: ALICE.password })).status).toBe(200);
		expect(calls).toEqual([
			'a:before',
			'b:before',
			'a:after',
			'b:after',
			'a:issue',
			'b:issue',
			'a:success',
			'b:success',
		]);
	});

	it('refuses a sign-in when beforeAuthenticate throws, with its status', async () => {
		refuse = true;
		const res = await signIn(ctx, { email: ALICE.email, password: ALICE.password });
		expect(res.status).toBe(403);
		expect(res.body.code).toBe('closed');
		expect(res.client.cookie('kratos_admin_session')).toBeUndefined();
	});

	it('hides unexpected errors behind a generic message', async () => {
		const res = await signIn(ctx, { provider: 'boom' });
		expect(res.status).toBe(401);
		expect(JSON.stringify(res.body)).not.toContain('SQLITE');
		expect(res.body.message).toBe('Sign-in failed');
	});

	it('keeps typed errors: their message and status', async () => {
		const res = await signIn(ctx, { provider: 'typed' });
		expect(res.status).toBe(403);
		expect(res.body).toMatchObject({ message: 'Your trial ended', code: 'trial_ended' });
	});

	it('answers 400, not 500, for a sign-in or challenge without a body', async () => {
		const client = ctx.client();
		const token = await client.csrfToken();
		for (const path of ['/auth/login', '/auth/challenge']) {
			const res = await fetch(ctx.url(`/kratosjs/api${path}`), {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Origin: ctx.url(''),
					Cookie: `kratos_flow=${client.cookie('kratos_flow')}`,
					'X-Kratos-CSRF': token,
				},
			});
			expect({ path, status: res.status }).toEqual({ path, status: 400 });
		}
		const odd = await client.post('/auth/challenge', { type: { $ne: 1 }, payload: {} });
		expect(odd.status).toBe(400);
	});
});

describe('chained challenges and step lifetimes', () => {
	let ctx: Awaited<ReturnType<typeof startAuthPanel>>;
	const setup: AuthChallengeProvider = {
		type: 'setup',
		ttlSeconds: 1200,
		isRequired: async user => user.id === '2',
		verify: async (_user, payload) => (payload as any)?.code === 'ok',
	};
	const otp: AuthChallengeProvider = {
		type: 'otp',
		isRequired: async () => true,
		verify: async (_user, payload) => (payload as any)?.code === '424242',
	};

	beforeAll(async () => {
		ctx = await startAuthPanel({
			users: [ALICE, BOB, { id: 3, email: 'carol@example.com', password: 'carol-password' }],
			auth: {
				challengeAttempts: { perChallenge: 2, perUser: 3, windowSeconds: 600 },
				guards: { admin: sessionGuard({ users: 'admins' }) },
			},
			configure: panel => {
				panel.registerAuthChallenge(setup);
				panel.registerAuthChallenge(otp);
			},
		});
	});
	afterAll(() => ctx.stop());

	/** The pending row's lifetime in seconds. */
	const pendingLifetime = async (userId: string) => {
		const rows = (await ctx.store.sessions.listForUser('admins', userId)).filter(row => row.stage === 'pending');
		const row = rows[rows.length - 1];
		return Math.round((row.expiresAt.getTime() - Date.now()) / 1000);
	};

	it('lasts 5 minutes by default, a step may ask for longer, and steps chain', async () => {
		const plain = await signIn(ctx, { email: ALICE.email, password: ALICE.password });
		expect(plain.body.challenge.type).toBe('otp');
		expect(await pendingLifetime('1')).toBeGreaterThanOrEqual(299);
		expect(await pendingLifetime('1')).toBeLessThanOrEqual(300);

		const first = await signIn(ctx, { email: BOB.email, password: BOB.password });
		expect(first.body.challenge.type).toBe('setup');
		expect(await pendingLifetime('2')).toBeGreaterThanOrEqual(1199);

		// The next step gets its own lifetime; the session comes after the last one
		const next = await first.client.post<any>('/auth/challenge', { type: 'setup', payload: { code: 'ok' } });
		expect(next.body.challenge.type).toBe('otp');
		expect(await pendingLifetime('2')).toBeLessThanOrEqual(300);
		expect(first.client.cookie('kratos_admin_session')).toBeUndefined();
		const done = await first.client.post<any>('/auth/challenge', { type: 'otp', payload: { code: '424242' } });
		expect(done.body.status).toBe('authenticated');
		expect(first.client.cookie('kratos_admin_session')).toBeDefined();
	});

	it('an expired or unknown pending sign-in answers challenge_expired', async () => {
		const res = await ctx.client().post<any>('/auth/challenge', { type: 'otp', payload: { code: '1' } });
		expect(res.status).toBe(401);
		expect(res.body.code).toBe('challenge_expired');
		expect(res.body.message).toMatch(/sign in again/i);
	});

	it('too many wrong answers on one step: challenge_locked, sign in again (no wait)', async () => {
		const { client } = await signIn(ctx, { email: 'carol@example.com', password: 'carol-password' });
		const answer = (code: string) => client.post<any>('/auth/challenge', { type: 'otp', payload: { code } });
		expect((await answer('0')).status).toBe(401);
		expect((await answer('0')).status).toBe(401);
		const blocked = await answer('424242');
		expect(blocked.status).toBe(429);
		expect(blocked.body.code).toBe('challenge_locked');
		expect(blocked.body.message).toMatch(/sign in again/i);
		expect(blocked.headers.get('retry-after')).toBeNull();
	});

	it('too many wrong answers for the user: too_many_attempts with Retry-After and the wait', async () => {
		const first = await signIn(ctx, { email: ALICE.email, password: ALICE.password });
		const wrong = (client: typeof first.client) =>
			client.post<any>('/auth/challenge', { type: 'otp', payload: { code: '0' } });
		await wrong(first.client);
		await wrong(first.client);
		const second = await signIn(ctx, { email: ALICE.email, password: ALICE.password });
		expect((await wrong(second.client)).status).toBe(401);
		const blocked = await second.client.post<any>('/auth/challenge', { type: 'otp', payload: { code: '424242' } });
		expect(blocked.status).toBe(429);
		expect(blocked.body.code).toBe('too_many_attempts');
		expect(blocked.body.message).toMatch(/10 minutes/);
		expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
	});

	it('a right answer within the limit passes and resets the user counter', async () => {
		// perUser 3: a wrong answer, then the right one, three times over (3 wrong in all)
		for (let round = 0; round < 3; round++) {
			const { client } = await signIn(ctx, { email: BOB.email, password: BOB.password });
			await client.post('/auth/challenge', { type: 'setup', payload: { code: 'ok' } });
			expect((await client.post('/auth/challenge', { type: 'otp', payload: { code: '0' } })).status).toBe(401);
			const done = await client.post<any>('/auth/challenge', { type: 'otp', payload: { code: '424242' } });
			expect(done.body.status).toBe('authenticated');
		}
	});

	it('counts parallel answers before checking them: at most the limit are checked', async () => {
		let checked = 0;
		const slowOtp: AuthChallengeProvider = {
			type: 'otp',
			isRequired: async () => true,
			verify: async () => {
				checked++;
				await sleep(20);
				return false;
			},
		};
		const slow = await startAuthPanel({ configure: panel => void panel.registerAuthChallenge(slowOtp) });
		try {
			const { client } = await signIn(slow, { email: ALICE.email, password: ALICE.password });
			const codes = await Promise.all(
				Array.from({ length: 12 }, () =>
					client.post<any>('/auth/challenge', { type: 'otp', payload: { code: '1' } }),
				),
			).then(all => all.map(res => res.body.code));
			expect(checked).toBeLessThanOrEqual(5);
			// The rest: challenge_locked (the pending row is then gone: challenge_expired)
			expect(codes.filter(code => code === 'verification_failed').length).toBeLessThanOrEqual(5);
			expect(
				codes.filter(code => code === 'challenge_locked' || code === 'challenge_expired').length,
			).toBeGreaterThanOrEqual(7);
		} finally {
			await slow.stop();
		}
	});
});

describe('the public user (4.x authManager "shapes the raw entity via serializeUser")', () => {
	it('normalises a role relation to its id and keeps extra fields; no role when the user has none', async () => {
		const { memoryUsers } = await import('../src/http/testing');
		const ctx = await startAuthPanel({
			auth: {
				users: {
					admins: memoryUsers(
						[
							{
								id: 1,
								email: 'bob@example.com',
								password: 'bob-password',
								role: { id: 7 },
								department: 'eng',
							},
							{ id: 9, email: 'norole@example.com', password: 'no-role-password' },
						],
						{
							serializeUser: (row: any) => ({
								id: String(row.id),
								email: row.email,
								...(row.role ? { role: row.role } : {}),
								...(row.department ? { department: row.department } : {}),
							}),
						},
					),
				},
			},
			configure: panel =>
				void panel.route('get', '/whoami', { auth: 'required' }, (req, reply) => reply.json(req.auth!.user)),
		});
		try {
			const bob = ctx.client();
			const session = await bob.login({ email: 'bob@example.com', password: 'bob-password' });
			expect(session.user).toEqual({ id: '1', email: 'bob@example.com', role: '7', department: 'eng' });
			// req.auth.user on the next request is the same full user /me answers
			expect((await bob.get('/whoami', { root: true })).body).toEqual(session.user);
			expect((await bob.get<any>('/auth/me')).body.user).toEqual(session.user);

			const none = ctx.client();
			const plain = await none.login({ email: 'norole@example.com', password: 'no-role-password' });
			expect(plain.user).toEqual({ id: '9', email: 'norole@example.com' });
			expect('role' in (plain.user as object)).toBe(false);
		} finally {
			await ctx.stop();
		}
	});
});

describe('durations (4.x authHardening "parses lifetimes such as 2w")', () => {
	it('parses lifetimes such as 2w and refuses typos', async () => {
		const { parseDuration, Panel } = await import('../src');
		const { MemoryAuthStore, memoryUsers } = await import('../src/http/testing');
		expect(parseDuration('2w')).toBe(14 * 24 * 3600);
		expect(parseDuration('15m')).toBe(900);
		expect(() => parseDuration('2 weeks-ish')).toThrow();
		// A typo in a guard's lifetime fails at panel.auth(), not at the first sign-in
		expect(() =>
			Panel.make('x').auth({
				secret: 'a-test-secret-that-is-long-enough-0123456789',
				users: { default: memoryUsers([]) },
				guards: { admin: sessionGuard({ users: 'default', idle: '2hh' }) },
				store: new MemoryAuthStore(),
			}),
		).toThrow();
	});
});

describe("route rate limits by: 'user'", () => {
	it('count per (user source, id): user 1 of the players is not admin 1', async () => {
		const { memoryUsers } = await import('../src/http/testing');
		const ctx = await startAuthPanel({
			auth: {
				users: {
					admins: memoryUsers([ALICE]),
					players: memoryUsers([{ id: 1, email: 'player@example.com', password: 'player-password' }]),
				},
				guards: { admin: sessionGuard({ users: 'admins' }), web: sessionGuard({ users: 'players' }) },
			},
			configure: panel =>
				void panel.route(
					'get',
					'/limited',
					{ guard: ['admin', 'web'], rateLimit: { limit: 1, windowSeconds: 60, by: 'user' } },
					(req, reply) => reply.json({ source: req.auth!.userSource }),
				),
		});
		try {
			const admin = ctx.client();
			await admin.login({ email: ALICE.email, password: ALICE.password });
			const player = ctx.client();
			await player.login({ guard: 'web', email: 'player@example.com', password: 'player-password' });
			expect((await admin.get('/limited', { root: true })).status).toBe(200);
			expect((await player.get('/limited', { root: true })).status).toBe(200);
			expect((await admin.get('/limited', { root: true })).status).toBe(429);
		} finally {
			await ctx.stop();
		}
	});
});
