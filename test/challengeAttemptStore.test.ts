import { describe, expect, it } from 'vitest';
import { ChallengeAttemptLimiter, MemoryRateLimitStore, type Panel } from '../src';
import type { AuthChallengeProvider } from '../src';
import { MemoryAuthStore } from '../src/http/testing';
import { ALICE, startAuthPanel } from './authPanel';

// 5.0: challenge attempt counts live on the pending session row and the auth store's
// counters (4.x: the rate-limit store), so instances that share an auth store (the app's
// database) share the limits. Two panels over one MemoryAuthStore and one secret stand in
// for two processes behind a load balancer. (4.x test "picks up a store set after the
// manager was made (panel.http after panel.auth)" is gone: the counters no longer live in
// the rate-limit store.)

let verifyDelayMs = 0;
const otp: AuthChallengeProvider = {
	type: 'otp',
	isRequired: async () => true,
	verify: async (_user, payload) => {
		if (verifyDelayMs) await new Promise(resolve => setTimeout(resolve, verifyDelayMs));
		return (payload as { code?: string })?.code === 'ok';
	},
};

async function twoInstances(challengeAttempts?: Record<string, number>) {
	const store = new MemoryAuthStore();
	const configure = (panel: Panel) => void panel.registerAuthChallenge(otp);
	const auth = challengeAttempts ? { challengeAttempts } : {};
	const a = await startAuthPanel({ store, configure, auth });
	const b = await startAuthPanel({ store, configure, auth });
	return { a, b, stop: async () => Promise.all([a.stop(), b.stop()]) };
}

type Instance = Awaited<ReturnType<typeof startAuthPanel>>;

/** Start a sign-in on `instance`: the pending cookie and its CSRF token. */
async function pendingSignIn(instance: Instance) {
	const client = instance.client();
	const session = await client.login({ email: ALICE.email, password: ALICE.password });
	if (session.body.status !== 'challenge') throw new Error('expected a challenge');
	return {
		cookie: `kratos_admin_session_pending=${client.cookie('kratos_admin_session_pending')}`,
		csrf: session.csrfToken!,
	};
}

/** Answer the pending sign-in on `instance` (any instance: they share the store). */
async function answer(instance: Instance, pending: { cookie: string; csrf: string }, code: string) {
	const res = await fetch(instance.url('/kratosjs/api/auth/challenge'), {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			origin: instance.url(''),
			cookie: pending.cookie,
			'x-kratos-csrf': pending.csrf,
		},
		body: JSON.stringify({ type: 'otp', payload: { code } }),
	});
	return { status: res.status, body: await res.json() };
}

describe('challenge attempt limits across instances (one auth store)', () => {
	it('counts wrong answers on one pending sign-in across instances', async () => {
		const { a, b, stop } = await twoInstances();
		try {
			const pending = await pendingSignIn(a);
			// 5 wrong answers spread over two instances use up the pending sign-in
			for (const instance of [a, b, a, b, a]) expect((await answer(instance, pending, 'bad')).status).toBe(401);
			const locked = await answer(b, pending, 'ok');
			expect(locked.status).toBe(429);
			expect(locked.body.code).toBe('challenge_locked');
		} finally {
			await stop();
		}
	});

	it('counts wrong answers per user across instances', async () => {
		const { a, b, stop } = await twoInstances({ perChallenge: 100, perUser: 3 });
		try {
			for (const instance of [a, b, a]) {
				expect((await answer(instance, await pendingSignIn(instance), 'bad')).status).toBe(401);
			}
			const refused = await answer(b, await pendingSignIn(b), 'ok');
			expect(refused.status).toBe(429);
			expect(refused.body.code).toBe('too_many_attempts');
		} finally {
			await stop();
		}
	});

	it('a pending sign-in answered on one instance cannot be answered again on another', async () => {
		const { a, b, stop } = await twoInstances();
		try {
			const pending = await pendingSignIn(a);
			expect((await answer(a, pending, 'ok')).body.status).toBe('authenticated');
			const again = await answer(b, pending, 'ok');
			expect(again.status).toBe(401);
			expect(again.body.code).toBe('challenge_expired');
		} finally {
			await stop();
		}
	});

	it('two right answers sent at once sign in only once', async () => {
		const { a, b, stop } = await twoInstances();
		verifyDelayMs = 20; // as slow as a database lookup, so both answers are in flight together
		try {
			const pending = await pendingSignIn(a);
			const results = await Promise.all([answer(a, pending, 'ok'), answer(b, pending, 'ok')]);
			expect(results.filter(r => r.body.status === 'authenticated')).toHaveLength(1);
			expect(results.filter(r => r.body.code === 'challenge_locked')).toHaveLength(1);
			expect(await a.store.sessions.listForUser('admins', '1')).toHaveLength(1);
		} finally {
			verifyDelayMs = 0;
			await stop();
		}
	});
});

describe('ChallengeAttemptLimiter over a store', () => {
	it('a refused answer stays counted, so no decrement can lower a later window', async () => {
		const store = new MemoryRateLimitStore();
		const limiter = new ChallengeAttemptLimiter({ perChallenge: 100, perUser: 2 }, store);
		expect((await limiter.reserve('t1', 'u', 60_000)).allowed).toBe(true);
		expect((await limiter.reserve('t2', 'u', 60_000)).allowed).toBe(true);
		const before = await store.get('challenge:user:u');
		const refused = await limiter.reserve('t3', 'u', 60_000);
		expect(refused).toMatchObject({ allowed: false, reason: 'user' });
		expect(refused.allowed === false && refused.retryAfterMs).toBeGreaterThan(0);
		// Counted, but the fixed window keeps its end: waiting is still enough
		expect(await store.get('challenge:user:u')).toEqual({ count: 3, resetAt: before!.resetAt });
	});

	it('keeps a used token marked a minute past its life (clocks of other instances)', async () => {
		const store = new MemoryRateLimitStore();
		const limiter = new ChallengeAttemptLimiter({}, store);
		await limiter.reserve('t', 'u', 60_000);
		await limiter.recordSuccess('t', 'u', 60_000);
		const used = (store as any).entries as Map<string, { resetAt: number }>;
		const mark = [...used].find(([key]) => key.startsWith('challenge:used:'))![1];
		expect(mark.resetAt - Date.now()).toBeGreaterThan(115_000);
	});

	it('keeps its keys under its own prefix', async () => {
		const store = new MemoryRateLimitStore();
		const limiter = new ChallengeAttemptLimiter({}, store, '2fa-manage');
		await limiter.reserve('t', 'u', 60_000);
		expect(await store.get('2fa-manage:user:u')).toMatchObject({ count: 1 });
		expect(await store.get('challenge:user:u')).toBeNull();
	});

	it('a correct answer clears the user count and uses up the token', async () => {
		const store = new MemoryRateLimitStore();
		const limiter = new ChallengeAttemptLimiter({}, store);
		await limiter.reserve('t', 'u', 60_000);
		expect(await limiter.recordSuccess('t', 'u', 60_000)).toBe(true);
		expect(await store.get('challenge:user:u')).toBeNull();
		expect(await limiter.recordSuccess('t', 'u', 60_000)).toBe(false);
		expect(await limiter.reserve('t', 'u', 60_000)).toMatchObject({ allowed: false, reason: 'challenge' });
	});

	it('works on a store without decrement', async () => {
		const memory = new MemoryRateLimitStore();
		const store: RateLimitStore = {
			increment: (k, w) => memory.increment(k, w),
			get: k => memory.get(k),
			reset: k => memory.reset(k),
		};
		const limiter = new ChallengeAttemptLimiter({ perChallenge: 1, perUser: 10 }, store);
		expect((await limiter.reserve('t', 'u', 60_000)).allowed).toBe(true);
		expect(await limiter.reserve('t', 'u', 60_000)).toMatchObject({ allowed: false, reason: 'challenge' });
	});
});
