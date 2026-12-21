import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AuthChallengeProvider } from '../src';
import { ALICE, BOB, startAuthPanel } from './authPanel';

/**
 * Challenges on pending session rows (5.0, plan section 3): the `registerAuthChallenge` /
 * `AuthChallengeProvider` contract is unchanged (the 2FA plugin keeps working), but the pending
 * sign-in is a session row with its own short-lived HttpOnly cookie (4.x: a client-held JWT), so
 * `afterAuthenticate` output is kept, attempts are counted per pending row in the store, and the
 * session is created under a new id. Auth events report 2FA enrolment and the failing step
 * (Gamnoid #49).
 */
let ctx: Awaited<ReturnType<typeof startAuthPanel>>;
const events: Array<[string, any]> = [];
let required: string[] = [];
let enabled = true;

const otp: AuthChallengeProvider = {
	type: 'otp',
	isRequired: async user => enabled && required.includes('otp') && user.id !== '2',
	getChallengeData: async () => ({ digits: 6 }),
	verify: async (_user, payload) => (payload as { code?: string })?.code === '123456',
};
const enroll: AuthChallengeProvider = {
	type: '2fa-enroll',
	ttlSeconds: 600,
	isRequired: async () => required.includes('2fa-enroll'),
	getChallengeData: async user => ({ secretFor: user.email }),
	verify: async (_user, payload) => (payload as { code?: string })?.code === '654321',
};

beforeAll(async () => {
	ctx = await startAuthPanel({
		configure: panel => {
			panel.registerAuthHook({
				afterAuthenticate: async user => {
					(user as any).team = 'blue'; // kept across the challenge (4.x lost it)
				},
			});
			panel.registerAuthChallenge(otp);
			panel.registerAuthChallenge(enroll);
			panel.route('get', '/whoami', { auth: 'required' }, (req, reply) => reply.json(req.auth!.user));
			for (const name of ['signed_in', 'sign_in_failed', 'challenge_passed', 'challenge_failed'] as const) {
				panel.auth().on(name, event => void events.push([name, event]));
			}
		},
	});
});

afterAll(async () => {
	await ctx.stop();
});

beforeEach(() => {
	events.length = 0;
	required = ['otp'];
	enabled = true;
});

describe('challenges on a pending session', () => {
	it('answers with the challenge and a pending cookie that never authenticates', async () => {
		const client = ctx.client();
		const session = await client.login({ email: ALICE.email, password: 'alice-password' });
		expect(session.body).toMatchObject({ status: 'challenge', challenge: { type: 'otp', data: { digits: 6 } } });
		expect(session.body).not.toHaveProperty('tokens');
		expect(session.body).not.toHaveProperty('challenge.challengeToken');
		const pending = client.cookie('kratos_admin_session_pending');
		expect(pending).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(client.cookie('kratos_admin_session')).toBeUndefined();
		expect((await client.get('/whoami', { root: true })).status).toBe(401);
		// The pending id in the session cookie is refused too
		const pasted = await fetch(ctx.url('/whoami'), { headers: { Cookie: `kratos_admin_session=${pending}` } });
		expect(pasted.status).toBe(401);
	});

	it('creates the session under a new id once answered, keeping afterAuthenticate output', async () => {
		const client = ctx.client();
		await client.login({ email: ALICE.email, password: 'alice-password' });
		const pending = client.cookie('kratos_admin_session_pending')!;
		const res = await client.post<any>('/auth/challenge', { type: 'otp', payload: { code: '123456' } });
		expect(res.status).toBe(200);
		expect(res.body).toMatchObject({ status: 'authenticated', user: { id: '1', team: 'blue' } });
		expect(res.body.csrfToken).toEqual(expect.any(String));
		const session = client.cookie('kratos_admin_session')!;
		expect(session).not.toBe(pending);
		expect(client.cookie('kratos_admin_session_pending')).toBeUndefined();
		expect((await client.get('/whoami', { root: true })).status).toBe(200);
		// The pending row is gone: answering again fails
		const replay = await fetch(ctx.url('/kratosjs/api/auth/challenge'), {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				Origin: ctx.url(''),
				Cookie: `kratos_admin_session_pending=${pending}`,
			},
			body: JSON.stringify({ type: 'otp', payload: { code: '123456' } }),
		});
		expect(replay.status).toBe(401);
		expect(events.map(([name]) => name)).toEqual(['challenge_passed', 'signed_in', 'sign_in_failed']);
	});

	it('needs the pending sign-in’s CSRF token (419) and the Origin check (403)', async () => {
		const client = ctx.client();
		await client.login({ email: ALICE.email, password: 'alice-password' });
		const noToken = await client.post(
			'/auth/challenge',
			{ type: 'otp', payload: { code: '123456' } },
			{ csrf: false },
		);
		expect(noToken.status).toBe(419);
		const noOrigin = await client.post(
			'/auth/challenge',
			{ type: 'otp', payload: { code: '123456' } },
			{ origin: false },
		);
		expect(noOrigin.status).toBe(403);
	});

	it('gives a reloaded challenge page the pending sign-in’s token from GET /auth/csrf', async () => {
		const client = ctx.client();
		const session = await client.login({ email: ALICE.email, password: 'alice-password' });
		// The page lost the token (reload, OAuth redirect): /auth/csrf names it again
		const csrf = await client.get<{ csrfToken: string; pendingCsrfToken?: string }>('/auth/csrf');
		expect(csrf.body.pendingCsrfToken).toBe(session.csrfToken);
		expect(csrf.body.csrfToken).not.toBe(session.csrfToken);
		const done = await client.post<any>(
			'/auth/challenge',
			{ type: 'otp', payload: { code: '123456' } },
			{ csrf: false, headers: { 'X-Kratos-CSRF': csrf.body.pendingCsrfToken! } },
		);
		expect(done.body.status).toBe('authenticated');
		// Signed in: no pending sign-in any more
		expect((await client.get<any>('/auth/csrf')).body.pendingCsrfToken).toBeUndefined();
	});

	it('counts wrong answers on the pending row and locks it after 5', async () => {
		const client = ctx.client();
		await client.login({ email: ALICE.email, password: 'alice-password' });
		for (let i = 0; i < 5; i++) {
			const wrong = await client.post<any>('/auth/challenge', { type: 'otp', payload: { code: '000000' } });
			expect(wrong.status).toBe(401);
			expect(wrong.body.code).toBe('verification_failed');
		}
		const locked = await client.post<any>('/auth/challenge', { type: 'otp', payload: { code: '123456' } });
		expect(locked.status).toBe(429);
		expect(locked.body.code).toBe('challenge_locked');
		expect(client.cookie('kratos_admin_session_pending')).toBeUndefined();
		// Lockouts and wrong answers raise sign_in_failed on the challenge step (Gamnoid #49)
		const failed = events.filter(([name]) => name === 'sign_in_failed').map(([, e]) => e);
		expect(failed).toHaveLength(6);
		expect(failed.at(-1)).toMatchObject({
			reason: 'challenge_locked',
			step: 'challenge',
			userId: '1',
			challengeType: 'otp',
		});
		const challengeFailed = events.filter(([name]) => name === 'challenge_failed').map(([, e]) => e);
		expect(challengeFailed[0]).toMatchObject({ type: 'otp', enrolment: false, reason: 'verification_failed' });
	});

	it('raises sign_in_failed on an early 400 (no type) and an expired pending sign-in', async () => {
		const client = ctx.client();
		await client.login({ email: ALICE.email, password: 'alice-password' });
		expect((await client.post('/auth/challenge', { payload: {} })).status).toBe(400);
		client.logout();
		await client.csrfToken();
		expect((await client.post('/auth/challenge', { type: 'otp', payload: { code: '1' } })).status).toBe(401);
		const failed = events.filter(([name]) => name === 'sign_in_failed').map(([, e]) => e);
		expect(failed[0]).toMatchObject({ reason: 'bad_request', step: 'request', userId: '1' });
		expect(failed[1]).toMatchObject({ reason: 'challenge_expired', step: 'challenge' });
	});

	it('reports a 2FA enrolment as enrolment: true (Gamnoid #49)', async () => {
		required = ['otp', '2fa-enroll'];
		const client = ctx.client();
		const first = await client.login({ email: ALICE.email, password: 'alice-password' });
		expect(first.challenge?.type).toBe('otp');
		const second = await client.post<any>('/auth/challenge', { type: 'otp', payload: { code: '123456' } });
		expect(second.body).toMatchObject({
			status: 'challenge',
			challenge: { type: '2fa-enroll', data: { secretFor: ALICE.email } },
		});
		const wrong = await client.post('/auth/challenge', { type: '2fa-enroll', payload: { code: '000000' } });
		expect(wrong.status).toBe(401);
		const done = await client.post<any>('/auth/challenge', { type: '2fa-enroll', payload: { code: '654321' } });
		expect(done.body.status).toBe('authenticated');
		const passed = events.filter(([name]) => name === 'challenge_passed').map(([, e]) => e);
		expect(passed).toEqual([
			expect.objectContaining({ type: 'otp', enrolment: false, userId: '1' }),
			expect.objectContaining({ type: '2fa-enroll', enrolment: true, userId: '1' }),
		]);
		const failed = events.filter(([name]) => name === 'challenge_failed').map(([, e]) => e);
		expect(failed).toEqual([expect.objectContaining({ type: '2fa-enroll', enrolment: true })]);
	});

	it('refuses the wrong step type', async () => {
		required = ['otp', '2fa-enroll'];
		const client = ctx.client();
		await client.login({ email: ALICE.email, password: 'alice-password' });
		const skipped = await client.post('/auth/challenge', { type: '2fa-enroll', payload: { code: '654321' } });
		expect(skipped.status).toBe(401);
	});

	it('checks canSignIn again before the answer', async () => {
		const client = ctx.client();
		await client.login({ email: ALICE.email, password: 'alice-password' });
		ctx.admins.remove(1);
		try {
			const res = await client.post<any>('/auth/challenge', { type: 'otp', payload: { code: '123456' } });
			expect(res.status).toBe(403);
		} finally {
			ctx.admins.add(ALICE);
		}
	});

	it('signs a user without a required challenge straight in', async () => {
		const client = ctx.client();
		const session = await client.login({ email: BOB.email, password: 'bob-password' });
		expect(session.body).toMatchObject({ status: 'authenticated', user: { id: '2', team: 'blue' } });
	});

	it('logout deletes the pending sign-in', async () => {
		const pendingRows = async () =>
			(await ctx.store.sessions.listForUser('admins', '1')).filter(row => row.stage === 'pending').length;
		const before = await pendingRows();
		const client = ctx.client();
		await client.login({ email: ALICE.email, password: 'alice-password' });
		expect(await pendingRows()).toBe(before + 1);
		expect((await client.post('/auth/logout')).status).toBe(200);
		expect(client.cookie('kratos_admin_session_pending')).toBeUndefined();
		expect(await pendingRows()).toBe(before);
	});
});
