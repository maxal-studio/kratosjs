import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import jwt from 'jsonwebtoken';
import { AuthManager } from '../src';
import type { AuthUser } from '../src';
import { InMemoryHttpAdapter, createStubPanel } from '../src/http/testing';

/**
 * Sign-in steps (auth challenges): each step can take its own time (`ttlSeconds`, e.g. a
 * set-up step), and the answers say what to do next: an expired step, a step with too many
 * wrong answers (sign in again) and a user with too many (wait) have their own codes.
 */
const jwtConfig = { secret: 'test-secret', accessTokenExpiry: '15m', refreshTokenExpiry: '7d' };
const basePath = '/kratosjs/api';
const alice: AuthUser = { id: '1', email: 'alice@example.com', name: 'Alice' };

let adapter: InMemoryHttpAdapter;
let baseUrl: string;

beforeAll(async () => {
	const mgr = new AuthManager(jwtConfig, { challengeAttempts: { perChallenge: 2, perUser: 3, windowSeconds: 600 } });
	mgr.registerProvider({
		getName: () => 'email',
		authenticate: async (c: any) => ({ ...alice, id: c.id ?? '1' }),
	} as any);
	mgr.registerChallenge({
		type: 'setup',
		ttlSeconds: 1200,
		isRequired: (u: AuthUser) => u.id === 'new',
		verify: async (_u, p: any) => p?.code === 'ok',
	});
	mgr.registerChallenge({ type: 'otp', isRequired: () => true, verify: async (_u, p: any) => p?.code === '424242' });

	adapter = new InMemoryHttpAdapter();
	adapter.init({ panel: createStubPanel(basePath), basePath, bodyLimit: '1mb', cors: false });
	for (const route of mgr.getRouteDefinitions(
		async (id: string) => ({ ...alice, id }),
		() => undefined,
		basePath,
	)) {
		adapter.registerRoute({
			method: route.method,
			path: `${basePath}/auth${route.path}`,
			handler: route.handler,
			source: 'auth',
		});
	}
	await adapter.listen(0);
	baseUrl = `http://127.0.0.1:${adapter.getPort()}${basePath}/auth`;
});

afterAll(async () => {
	await adapter.close();
});

const post = (path: string, body: unknown) =>
	fetch(`${baseUrl}${path}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body),
	});
const lifetime = (token: string) => {
	const { iat, exp } = jwt.decode(token) as { iat: number; exp: number };
	return exp - iat;
};

describe('sign-in step lifetime', () => {
	it('lasts 5 minutes by default, and a step may ask for longer', async () => {
		const plain = await (await post('/login', { provider: 'email', id: 'u2' })).json();
		expect(plain.challenge.type).toBe('otp');
		expect(lifetime(plain.challenge.challengeToken)).toBe(300);

		const setup = await (await post('/login', { provider: 'email', id: 'new' })).json();
		expect(setup.challenge.type).toBe('setup');
		expect(lifetime(setup.challenge.challengeToken)).toBe(1200);

		// The next step gets its own lifetime
		const next = await (
			await post('/challenge', {
				challengeToken: setup.challenge.challengeToken,
				type: 'setup',
				payload: { code: 'ok' },
			})
		).json();
		expect(next.challenge.type).toBe('otp');
		expect(lifetime(next.challenge.challengeToken)).toBe(300);
	});
});

describe('answers that say what to do next', () => {
	it('an expired or unknown step answers challenge_expired', async () => {
		const res = await post('/challenge', { challengeToken: 'not-a-token', type: 'otp', payload: { code: '1' } });
		expect(res.status).toBe(401);
		const body = await res.json();
		expect(body.code).toBe('challenge_expired');
		expect(body.message).toMatch(/sign in again/i);
	});

	it('too many wrong answers on one step: challenge_locked, sign in again (no wait)', async () => {
		const login = await (await post('/login', { provider: 'email', id: 'u3' })).json();
		const answer = (code: string) =>
			post('/challenge', { challengeToken: login.challenge.challengeToken, type: 'otp', payload: { code } });
		expect((await answer('0')).status).toBe(401);
		expect((await answer('0')).status).toBe(401);
		const blocked = await answer('424242');
		expect(blocked.status).toBe(429);
		const body = await blocked.json();
		expect(body.code).toBe('challenge_locked');
		expect(body.message).toMatch(/sign in again/i);
		expect(blocked.headers.get('retry-after')).toBeNull();
	});

	it('too many wrong answers for the user: too_many_attempts with Retry-After and the wait', async () => {
		const first = await (await post('/login', { provider: 'email', id: 'u4' })).json();
		const wrong = (token: string) =>
			post('/challenge', { challengeToken: token, type: 'otp', payload: { code: '0' } });
		await wrong(first.challenge.challengeToken);
		await wrong(first.challenge.challengeToken);
		const second = await (await post('/login', { provider: 'email', id: 'u4' })).json();
		expect((await wrong(second.challenge.challengeToken)).status).toBe(401);
		const blocked = await post('/challenge', {
			challengeToken: second.challenge.challengeToken,
			type: 'otp',
			payload: { code: '424242' },
		});
		expect(blocked.status).toBe(429);
		const body = await blocked.json();
		expect(body.code).toBe('too_many_attempts');
		expect(body.message).toMatch(/10 minutes/);
		expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
	});
});
