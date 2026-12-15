import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuthManager, ForbiddenError } from '../src';
import { InMemoryHttpAdapter, createStubPanel } from '../src/http/testing';

/**
 * Auth routes answered `error.message` of whatever was thrown: a provider's database
 * error reached the client with its SQL. Only typed errors keep their message now.
 */
const jwtConfig = { secret: 'test-secret', accessTokenExpiry: '15m', refreshTokenExpiry: '7d' };
const basePath = '/kratosjs/api';
let adapter: InMemoryHttpAdapter;
let baseUrl: string;

beforeAll(async () => {
	const mgr = new AuthManager(jwtConfig);
	mgr.registerProvider({
		getName: () => 'email',
		authenticate: async (c: any) => {
			if (c.email === 'db@x.test')
				throw new Error('ER_ACCESS_DENIED: select * from users where password_hash = ...');
			if (c.email === 'off@x.test') throw new ForbiddenError('Account disabled');
			return null;
		},
	} as any);
	adapter = new InMemoryHttpAdapter();
	adapter.init({ panel: createStubPanel(basePath), basePath, bodyLimit: '1mb', cors: false });
	for (const route of mgr.getRouteDefinitions(
		async () => null,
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

const login = (email: string) =>
	fetch(`${baseUrl}/login`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ provider: 'email', email, password: 'x' }),
	});

describe('auth error answers', () => {
	it('hides unexpected errors behind a generic message', async () => {
		const original = console.error;
		console.error = () => {};
		const res = await login('db@x.test');
		console.error = original;
		expect(res.status).toBe(401);
		const body = await res.json();
		expect(JSON.stringify(body)).not.toContain('ER_ACCESS_DENIED');
		expect(body.error).toBe('Sign-in failed');
	});

	it('keeps typed errors: their message and status', async () => {
		const res = await login('off@x.test');
		expect(res.status).toBe(403);
		expect((await res.json()).error).toBe('Account disabled');
		const wrong = await login('nobody@x.test');
		expect(wrong.status).toBe(401);
		expect((await wrong.json()).error).toBe('Invalid credentials');
	});
});
