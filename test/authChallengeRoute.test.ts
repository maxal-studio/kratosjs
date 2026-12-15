import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuthManager } from '../src';
import type { AuthUser } from '../src';
import { InMemoryHttpAdapter, createStubPanel } from '../src/http/testing';

/** N5: POST /auth/challenge answers 429 once the wrong-answer limit is reached. */
const jwtConfig = { secret: 'test-secret', accessTokenExpiry: '15m', refreshTokenExpiry: '7d' };
const basePath = '/kratosjs/api';
const alice: AuthUser = { id: '1', email: 'alice@example.com', name: 'Alice' };

let adapter: InMemoryHttpAdapter;
let baseUrl: string;

beforeAll(async () => {
	const mgr = new AuthManager(jwtConfig, { challengeAttempts: { perChallenge: 2, perUser: 100 } });
	mgr.registerProvider({ getName: () => 'email', authenticate: async () => alice } as any);
	// A slow check, as a real one (database, TOTP library) can be: parallel answers overlap
	mgr.registerChallenge({
		type: 'otp',
		isRequired: () => true,
		verify: async (_u, p: any) => {
			await new Promise(r => setTimeout(r, 20));
			return p?.code === '424242';
		},
	});

	adapter = new InMemoryHttpAdapter();
	adapter.init({ panel: createStubPanel(basePath), basePath, bodyLimit: '1mb', cors: false });
	for (const route of mgr.getRouteDefinitions(
		async () => alice,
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

describe('POST /auth/challenge attempt limit', () => {
	it('answers 401 for wrong codes, then 429 even for the right one', async () => {
		const login = await (await post('/login', { provider: 'email' })).json();
		const challengeToken = login.challenge.challengeToken;
		const answer = (code: string) => post('/challenge', { challengeToken, type: 'otp', payload: { code } });

		expect((await answer('000000')).status).toBe(401);
		expect((await answer('111111')).status).toBe(401);
		const blocked = await answer('424242');
		expect(blocked.status).toBe(429);
		expect(await blocked.json()).toMatchObject({ code: 'too_many_attempts' });
	});

	it('counts parallel answers before checking them: at most the limit are checked', async () => {
		const login = await (await post('/login', { provider: 'email' })).json();
		const challengeToken = login.challenge.challengeToken;
		const answers = await Promise.all(
			Array.from({ length: 10 }, (_, i) =>
				post('/challenge', { challengeToken, type: 'otp', payload: { code: String(i).padStart(6, '0') } }),
			),
		);
		const statuses = answers.map(r => r.status);
		expect(statuses.filter(s => s === 401)).toHaveLength(2);
		expect(statuses.filter(s => s === 429)).toHaveLength(8);
	});

	it('refuses a challenge token that was already answered correctly', async () => {
		const login = await (await post('/login', { provider: 'email' })).json();
		const challengeToken = login.challenge.challengeToken;
		const answer = () => post('/challenge', { challengeToken, type: 'otp', payload: { code: '424242' } });
		expect((await answer()).status).toBe(200);
		expect((await answer()).status).toBe(429);
	});
});
