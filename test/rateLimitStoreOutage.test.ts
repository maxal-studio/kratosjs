import { describe, expect, it, vi } from 'vitest';
import { ChallengeAttemptLimiter, MemoryRateLimitStore, Panel } from '../src';
import type { KratosLogger, RateLimitStore } from '../src';
import { startAuthPanel } from './authPanel';

// A shared store (Redis) can go down. Sign-in, two-factor and route limits then count in
// this process until it answers again: limits keep working, and nobody is locked out by a
// 500 from every sign-in.

function outage() {
	const real = new MemoryRateLimitStore();
	let down = true;
	const fail = async (): Promise<never> => {
		throw new Error('ECONNREFUSED');
	};
	const store: RateLimitStore = {
		increment: (key, windowMs) => (down ? fail() : real.increment(key, windowMs)),
		get: key => (down ? fail() : real.get(key)),
		reset: key => (down ? fail() : real.reset(key)),
		decrement: key => (down ? fail() : real.decrement(key)),
	};
	return { store, real, recover: () => (down = false) };
}

function logger() {
	const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
	return log as unknown as KratosLogger & typeof log;
}

describe('a rate-limit store that fails', () => {
	it('counts in this process while the store is down, and logs it once', async () => {
		const { store } = outage();
		const log = logger();
		const panel = Panel.make('admin').logger(log).http({ rateLimitStore: store });
		const limits = panel.getRateLimitStore();

		expect((await limits.increment('k', 60_000)).count).toBe(1);
		expect((await limits.increment('k', 60_000)).count).toBe(2);
		expect((await limits.get('k'))?.count).toBe(2);
		await limits.decrement?.('k');
		expect((await limits.get('k'))?.count).toBe(1);
		await limits.reset('k');
		expect(await limits.get('k')).toBeNull();

		// One message for the outage, not one per request
		expect(log.error).toHaveBeenCalledTimes(1);
		expect(log.error.mock.calls[0][0]).toMatch(/rate-limit store/i);
	});

	it('goes back to the store once it answers', async () => {
		const { store, real, recover } = outage();
		const panel = Panel.make('admin').logger(logger()).http({ rateLimitStore: store });
		await panel.getRateLimitStore().increment('k', 60_000);
		recover();
		await panel.getRateLimitStore().increment('k', 60_000);
		expect((await real.get('k'))?.count).toBe(1);
	});

	it('keeps what it counted in memory once the store answers again', async () => {
		const { store, recover } = outage();
		const panel = Panel.make('admin').logger(logger()).http({ rateLimitStore: store });
		const limits = panel.getRateLimitStore();
		await limits.increment('k', 60_000);
		await limits.increment('k', 60_000);
		recover();
		expect((await limits.get('k'))?.count).toBe(2);
		expect((await limits.increment('k', 60_000)).count).toBe(3);
	});

	it('refuses a token answered during the outage once the store is back', async () => {
		const { store, recover } = outage();
		const panel = Panel.make('admin').logger(logger()).http({ rateLimitStore: store });
		const limiter = new ChallengeAttemptLimiter({}, () => panel.getRateLimitStore());
		expect((await limiter.reserve('t', 'u', 60_000)).allowed).toBe(true);
		expect(await limiter.recordSuccess('t', 'u', 60_000)).toBe(true);
		recover();
		expect(await limiter.reserve('t', 'u', 60_000)).toMatchObject({ allowed: false, reason: 'challenge' });
		expect(await limiter.recordSuccess('t', 'u', 60_000)).toBe(false);
	});

	// 5.0: sign-in counters live on the auth store (panel.auth({ store }), the app's database by
	// default), not the rate-limit store: an outage of the latter changes nothing for sign-in.
	it('keeps sign-in limits during an outage (they count on the auth store)', async () => {
		const { store } = outage();
		const ctx = await startAuthPanel({
			auth: { loginAttempts: { perIdentifier: 2, perIp: 100 } },
			configure: panel => void panel.logger(logger()).http({ rateLimitStore: store }),
		});
		try {
			const client = ctx.client();
			const login = () =>
				client.post('/auth/login', { provider: 'password', email: 'alice@example.com', password: 'wrong' });
			expect((await login()).status).toBe(401);
			expect((await login()).status).toBe(401);
			const limited = await login();
			expect(limited.status).toBe(429);
			expect((limited.body as any).code).toBe('too_many_attempts');
		} finally {
			await ctx.stop();
		}
	});

	it('route limits still apply during an outage', async () => {
		const { store } = outage();
		const panel = Panel.make('admin').logger(logger()).http({ rateLimitStore: store });
		const limits = panel.getRateLimitStore();
		for (let i = 0; i < 3; i++) await limits.increment('rl:search:10.0.0.1', 60_000);
		expect((await limits.get('rl:search:10.0.0.1'))?.count).toBe(3);
	});
});
