import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import jwt from 'jsonwebtoken';
import { AuthManager, assertStrongSecret, parseDuration } from '../src';
import type { AuthUser } from '../src';
import { InMemoryHttpAdapter, createStubPanel } from '../src/http/testing';

/**
 * Sign-in hardening: attempt limits, canSignIn, session versions, /me for a removed user,
 * empty bodies, OAuth redirects and challenges, and token keys.
 */
const secret = 'a-test-secret-that-is-long-enough-0123456789';
const jwtConfig = { secret, accessTokenExpiry: '15m', refreshTokenExpiry: '2w' };
const basePath = '/kratosjs/api';
const PASSWORD = 'right-password';

const users: Record<string, AuthUser & { active: boolean }> = {
	'1': { id: '1', email: 'alice@example.com', name: 'Alice', active: true },
	'2': { id: '2', email: 'bob@example.com', name: 'Bob', active: false },
	'3': { id: '3', email: 'carol@example.com', name: 'Carol', active: true },
};
const versions: Record<string, number> = { '1': 0, '2': 0, '3': 0 };
const needsOtp = new Set<string>();
const events: string[] = [];

interface Running {
	adapter: InMemoryHttpAdapter;
	base: string;
	manager: AuthManager;
}

async function start(options: ConstructorParameters<typeof AuthManager>[1]): Promise<Running> {
	const manager = new AuthManager(jwtConfig, options);
	manager.registerProvider({
		getName: () => 'email',
		authenticate: async ({ email, password }: any) =>
			Object.values(users).find(u => u.email === email && password === PASSWORD) ?? null,
	} as any);
	manager.registerProvider({
		getName: () => 'github',
		authenticate: async () => null,
		getAuthorizationUrl: (state: string) => `https://github.example/authorize?state=${state}`,
		handleCallback: async (code: string) => users[code] ?? null,
		getButtonConfig: () => ({}),
	} as any);
	manager.registerChallenge({
		type: 'otp',
		isRequired: (user: AuthUser) => needsOtp.has(String(user.id)),
		verify: async (_u, p: any) => p?.code === '123456',
	});
	manager.registerHook({ afterAuthenticate: async (user: AuthUser) => void events.push(`after:${user.id}`) });

	const adapter = new InMemoryHttpAdapter();
	adapter.init({ panel: createStubPanel(basePath), basePath, bodyLimit: '1mb', cors: false });
	for (const route of manager.getRouteDefinitions(
		async id => {
			const user = users[id];
			return user && user.active ? user : null;
		},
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
	return { adapter, manager, base: `http://127.0.0.1:${adapter.getPort()}${basePath}/auth` };
}

const post = (r: Running, path: string, body?: unknown, headers: Record<string, string> = {}) =>
	fetch(`${r.base}${path}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', ...headers },
		body: body === undefined ? undefined : JSON.stringify(body),
	});

function cookiesOf(res: Response): Record<string, string> {
	const out: Record<string, string> = {};
	for (const line of res.headers.getSetCookie()) {
		const [pair] = line.split(';');
		const index = pair.indexOf('=');
		out[pair.slice(0, index)] = decodeURIComponent(pair.slice(index + 1));
	}
	return out;
}

let limited: Running;
let open: Running;

beforeAll(async () => {
	limited = await start({
		loginAttempts: { perIdentifier: 3, perIp: 6 },
		canSignIn: (user: any) => user.active,
		oauthRedirectOrigins: ['https://app.example.com'],
		sessionVersion: {
			get: async id => versions[id],
			bump: async id => void (versions[id] = (versions[id] ?? 0) + 1),
		},
	});
	open = await start({ loginAttempts: false });
});

afterAll(async () => {
	await limited.adapter.close();
	await open.adapter.close();
});

describe('login attempt limits', () => {
	it('answers 429 with Retry-After once an identifier has too many failures', async () => {
		const wrong = { provider: 'email', email: 'carol@example.com', password: 'nope' };
		for (let i = 0; i < 3; i++) expect((await post(limited, '/login', wrong)).status).toBe(401);

		const blocked = await post(limited, '/login', { ...wrong, password: PASSWORD });
		expect(blocked.status).toBe(429);
		expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
		expect((await blocked.json()).code).toBe('too_many_attempts');
	});

	it('limits by client IP across identifiers', async () => {
		// 3 failures above + 3 more for other identifiers reach the per-IP limit of 6
		for (const email of ['x1@example.com', 'x2@example.com', 'x3@example.com']) {
			expect((await post(limited, '/login', { provider: 'email', email, password: 'nope' })).status).toBe(401);
		}
		const res = await post(limited, '/login', {
			provider: 'email',
			email: 'alice@example.com',
			password: PASSWORD,
		});
		expect(res.status).toBe(429);
	});

	it('can be turned off', async () => {
		for (let i = 0; i < 12; i++) {
			await post(open, '/login', { provider: 'email', email: 'carol@example.com', password: 'nope' });
		}
		const res = await post(open, '/login', { provider: 'email', email: 'carol@example.com', password: PASSWORD });
		expect(res.status).toBe(200);
	});

	it('counts an attempt before the password check, so parallel guesses stop at the limit', async () => {
		const r = await start({ loginAttempts: { perIdentifier: 5, perIp: 1000 } });
		let checked = 0;
		r.manager.registerProvider({
			getName: () => 'slow',
			authenticate: async () => {
				checked++;
				await new Promise(resolve => setTimeout(resolve, 20));
				return null;
			},
		} as any);
		try {
			const statuses = await Promise.all(
				Array.from({ length: 30 }, () =>
					post(r, '/login', { provider: 'slow', email: 'dave@example.com', password: 'x' }),
				),
			).then(all => all.map(res => res.status));
			expect(checked).toBeLessThanOrEqual(5);
			expect(statuses.filter(s => s === 429).length).toBeGreaterThanOrEqual(25);
		} finally {
			await r.adapter.close();
		}
	});

	it('successful sign-ins do not use up the per-IP limit', async () => {
		const r = await start({ loginAttempts: { perIdentifier: 10, perIp: 3 } });
		try {
			for (let i = 0; i < 6; i++) {
				const res = await post(r, '/login', {
					provider: 'email',
					email: 'alice@example.com',
					password: PASSWORD,
				});
				expect(res.status).toBe(200);
			}
		} finally {
			await r.adapter.close();
		}
	});

	it('a successful sign-in clears the identifier count', async () => {
		const r = await start({ loginAttempts: { perIdentifier: 2, perIp: 100 } });
		try {
			const wrong = { provider: 'email', email: 'alice@example.com', password: 'nope' };
			await post(r, '/login', wrong);
			expect((await post(r, '/login', { ...wrong, password: PASSWORD })).status).toBe(200);
			await post(r, '/login', wrong);
			expect((await post(r, '/login', { ...wrong, password: PASSWORD })).status).toBe(200);
		} finally {
			await r.adapter.close();
		}
	});
});

describe('account checks and sessions', () => {
	it('refuses a user canSignIn turns away with 403', async () => {
		const r = await start({ canSignIn: (user: any) => user.active });
		try {
			const res = await post(r, '/login', { provider: 'email', email: 'bob@example.com', password: PASSWORD });
			expect(res.status).toBe(403);
			expect((await res.json()).code).toBe('account_disabled');
			expect(res.headers.getSetCookie()).toEqual([]);
		} finally {
			await r.adapter.close();
		}
	});

	it('/me answers 401 when the user lookup no longer finds the user', async () => {
		const token = open.manager.generateTokens(users['2']).accessToken;
		const res = await fetch(`${open.base}/me`, { headers: { Authorization: `Bearer ${token}` } });
		expect(res.status).toBe(401);
	});

	it('logout { everywhere } ends earlier refresh tokens; a new sign-in works', async () => {
		const r = await start({
			sessionVersion: {
				get: async id => versions[id],
				bump: async id => void (versions[id] = (versions[id] ?? 0) + 1),
			},
		});
		try {
			const login = await post(r, '/login', {
				provider: 'email',
				email: 'alice@example.com',
				password: PASSWORD,
			});
			const { kratosjs_access_token: access, kratosjs_refresh_token: refresh } = cookiesOf(login);
			expect((await post(r, '/refresh', { refreshToken: refresh })).status).toBe(200);

			await post(r, '/logout', { everywhere: true }, { Authorization: `Bearer ${access}` });
			expect((await post(r, '/refresh', { refreshToken: refresh })).status).toBe(401);

			const again = await post(r, '/login', {
				provider: 'email',
				email: 'alice@example.com',
				password: PASSWORD,
			});
			const fresh = cookiesOf(again).kratosjs_refresh_token;
			expect((await post(r, '/refresh', { refreshToken: fresh })).status).toBe(200);

			// revokeSessions + renewSession: the other sessions end, this browser keeps going
			const cookies: Record<string, string> = {};
			const reply = { cookie: (name: string, value: string) => void (cookies[name] = value) } as any;
			await r.manager.revokeSessions('1');
			await r.manager.renewSession(reply, users['1']);
			expect((await post(r, '/refresh', { refreshToken: fresh })).status).toBe(401);
			expect((await post(r, '/refresh', { refreshToken: cookies.kratosjs_refresh_token })).status).toBe(200);
		} finally {
			await r.adapter.close();
		}
	});
});

describe('malformed requests', () => {
	it('answers 400, not 500, for a login or challenge without a body', async () => {
		expect((await post(open, '/login')).status).toBe(400);
		expect((await post(open, '/challenge')).status).toBe(400);
		expect((await post(open, '/challenge', { challengeToken: { $ne: 1 }, type: 'otp' })).status).toBe(400);
	});
});

describe('OAuth', () => {
	it('refuses a redirect_uri on another origin, accepts paths and allowed origins', async () => {
		const start = (uri: string) =>
			fetch(`${limited.base}/oauth/github?redirect_uri=${encodeURIComponent(uri)}`, { redirect: 'manual' });
		expect((await start('https://evil.example/steal')).status).toBe(400);
		expect((await start('//evil.example/steal')).status).toBe(400);
		expect((await start('/\\evil.example')).status).toBe(400);
		expect((await start('javascript:alert(1)')).status).toBe(400);
		expect((await start('/admin')).status).toBe(302);
		expect((await start('https://app.example.com/after')).status).toBe(302);
		// The server's own origin (what the admin login page sends)
		const own = new URL(limited.base).origin;
		expect((await start(`${own}/admin/login`)).status).toBe(302);
	});

	async function callback(r: Running, code: string, redirect?: string) {
		const begin = await fetch(
			`${r.base}/oauth/github${redirect ? `?redirect_uri=${encodeURIComponent(redirect)}` : ''}`,
			{ redirect: 'manual' },
		);
		const cookies = cookiesOf(begin);
		const state = cookies['oauth_state_github'];
		const cookie = Object.entries(cookies)
			.map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
			.join('; ');
		return fetch(`${r.base}/oauth/github/callback?code=${code}&state=${state}`, {
			redirect: 'manual',
			headers: { cookie },
		});
	}

	it('runs the sign-in hooks and canSignIn on the callback', async () => {
		events.length = 0;
		const ok = await callback(limited, '1', '/admin');
		expect(ok.status).toBe(302);
		expect(ok.headers.get('location')).toBe('/admin');
		expect(cookiesOf(ok).kratosjs_access_token).toBeTruthy();
		expect(events).toContain('after:1');

		const disabled = await callback(limited, '2');
		expect(disabled.status).toBe(403);
		expect(cookiesOf(disabled).kratosjs_access_token).toBeUndefined();
	});

	it('sends a user with a pending challenge back without a session', async () => {
		needsOtp.add('3');
		try {
			const res = await callback(limited, '3', '/admin');
			expect(res.status).toBe(302);
			expect(cookiesOf(res).kratosjs_access_token).toBeUndefined();
			const location = res.headers.get('location')!;
			expect(location.startsWith('/admin#kratos_challenge=')).toBe(true);
			const challenge = JSON.parse(decodeURIComponent(location.split('#kratos_challenge=')[1]));
			expect(challenge.type).toBe('otp');

			const answer = await post(limited, '/challenge', {
				challengeToken: challenge.challengeToken,
				type: 'otp',
				payload: { code: '123456' },
			});
			expect(answer.status).toBe(200);
			expect(cookiesOf(answer).kratosjs_access_token).toBeTruthy();
		} finally {
			needsOtp.delete('3');
		}
	});
});

describe('tokens', () => {
	it('keeps token types apart and accepts only HS256 with the derived key', async () => {
		const tokens = open.manager.generateTokens(users['1']);
		// an access token is not a refresh token
		expect((await post(open, '/refresh', { refreshToken: tokens.accessToken })).status).toBe(401);

		// a token signed with the raw secret (no derived key) is refused
		const raw = jwt.sign({ id: '1', type: 'refresh-token' }, secret);
		expect((await post(open, '/refresh', { refreshToken: raw })).status).toBe(401);

		// alg "none" is refused
		const none = jwt.sign({ ...users['1'], type: 'access-token' }, '', { algorithm: 'none' });
		const me = await fetch(`${open.base}/me`, { headers: { Authorization: `Bearer ${none}` } });
		expect(me.status).toBe(401);
	});

	it('parses lifetimes such as 2w and refuses typos at start', () => {
		expect(parseDuration('2w')).toBe(14 * 86400);
		expect(parseDuration('90 days')).toBe(90 * 86400);
		expect(parseDuration('12h')).toBe(43200);
		expect(parseDuration(3600)).toBe(3600);
		expect(() => new AuthManager({ secret, accessTokenExpiry: '15 minuts' })).toThrow(/Invalid token lifetime/);
	});

	it('refuses a weak secret in production and warns elsewhere', () => {
		expect(() => assertStrongSecret('short', 'production')).toThrow(/at least 32/);
		expect(() => assertStrongSecret('your-secret-key-change-in-production', 'production')).toThrow(/placeholder/);
		expect(() => assertStrongSecret(secret, 'production')).not.toThrow();
		expect(() => assertStrongSecret('short', 'test')).not.toThrow();
	});
});
