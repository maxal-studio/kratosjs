import { describe, expect, it } from 'vitest';
import { AuthManager, ChallengeAttemptLimiter, ChallengeAttemptsExceededError, MemoryRateLimitStore } from '../src';
import type { AuthHookContext, AuthUser, RateLimitStore } from '../src';

// Challenge attempt counts live in the panel's rate-limit store, so several instances that
// share a store (Redis, say) share the limits. Two AuthManagers over one store stand in for
// two processes behind a load balancer.

const jwtConfig = { secret: 'test-secret', accessTokenExpiry: '15m', refreshTokenExpiry: '7d' };
const alice: AuthUser = { id: '1', email: 'alice@example.com', name: 'Alice' };
const ctx: AuthHookContext = { provider: 'email', req: {} as any, getEm: () => undefined };

function instance(store: RateLimitStore, challengeAttempts = {}, verify = (p: any) => p?.code === 'ok') {
	const mgr = new AuthManager(jwtConfig, { rateLimitStore: store, challengeAttempts });
	mgr.registerProvider({ getName: () => 'email', authenticate: async () => alice } as any);
	mgr.registerChallenge({ type: 'otp', isRequired: () => true, verify: (_u, p) => verify(p) });
	return mgr;
}

async function challengeToken(mgr: AuthManager): Promise<string> {
	const login = await mgr.attemptLogin('email', {}, ctx);
	if (login.status !== 'challenge') throw new Error('expected a challenge');
	return login.challenge.challengeToken;
}

const answer = (mgr: AuthManager, token: string, code: string) =>
	mgr.verifyChallenge(token, 'otp', { code }, ctx, async () => alice);

describe('challenge attempt limits across instances', () => {
	it('counts wrong answers on one token across instances that share a store', async () => {
		const store = new MemoryRateLimitStore();
		const [a, b] = [instance(store), instance(store)];
		const token = await challengeToken(a);

		// 5 wrong answers spread over two instances use up the token
		for (const mgr of [a, b, a, b, a])
			await expect(answer(mgr, token, 'bad')).rejects.toThrow(/Verification failed/);
		await expect(answer(b, token, 'ok')).rejects.toThrow(ChallengeAttemptsExceededError);
	});

	it('counts wrong answers per user across instances', async () => {
		const store = new MemoryRateLimitStore();
		const [a, b] = [
			instance(store, { perChallenge: 100, perUser: 3 }),
			instance(store, { perChallenge: 100, perUser: 3 }),
		];
		for (const mgr of [a, b, a]) {
			await expect(answer(mgr, await challengeToken(mgr), 'bad')).rejects.toThrow(/Verification failed/);
		}
		await expect(answer(b, await challengeToken(b), 'ok')).rejects.toMatchObject({
			status: 429,
			code: 'too_many_attempts',
			headers: { 'Retry-After': expect.any(String) },
		});
	});

	it('a token answered on one instance cannot be answered again on another', async () => {
		const store = new MemoryRateLimitStore();
		const [a, b] = [instance(store), instance(store)];
		const token = await challengeToken(a);
		expect((await answer(a, token, 'ok')).status).toBe('authenticated');
		await expect(answer(b, token, 'ok')).rejects.toThrow(ChallengeAttemptsExceededError);
	});

	it('two right answers sent at once sign in only once', async () => {
		const store = new MemoryRateLimitStore();
		// The check is slow, as a database lookup would be, so both answers are in flight together
		const slow = async (p: any) => {
			await new Promise(resolve => setTimeout(resolve, 20));
			return p?.code === 'ok';
		};
		const [a, b] = [instance(store, {}, slow as any), instance(store, {}, slow as any)];
		const token = await challengeToken(a);
		const results = await Promise.allSettled([answer(a, token, 'ok'), answer(b, token, 'ok')]);
		expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
		const refused = results.find(r => r.status === 'rejected') as PromiseRejectedResult;
		expect(refused.reason).toBeInstanceOf(ChallengeAttemptsExceededError);
	});

	it('picks up a store set after the manager was made (panel.http after panel.auth)', async () => {
		const shared = new MemoryRateLimitStore();
		const [a, b] = [instance(new MemoryRateLimitStore()), instance(new MemoryRateLimitStore())];
		a.setRateLimitStore(shared);
		b.setRateLimitStore(shared);
		const token = await challengeToken(a);
		expect((await answer(a, token, 'ok')).status).toBe('authenticated');
		await expect(answer(b, token, 'ok')).rejects.toThrow(ChallengeAttemptsExceededError);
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
