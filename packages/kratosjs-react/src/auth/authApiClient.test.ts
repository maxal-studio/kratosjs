import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthApiClient } from './authApiClient';
import { clearCsrfToken, getCsrfToken, setCsrfToken } from '../api/csrf';

// 5.0 session guards: no tokens in JS. The client keeps only the CSRF token the server hands
// out with every auth answer, and sends it in X-Kratos-CSRF on each write.

const API = 'https://example.test/api';

interface Call {
	path: string;
	method: string;
	csrf: string | null;
	body: any;
	credentials?: RequestCredentials;
}

function stubFetch(routes: Record<string, (call: Call) => Response>): Call[] {
	const calls: Call[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const path = String(input).replace(API, '');
			const call: Call = {
				path,
				method: (init?.method ?? 'GET').toUpperCase(),
				csrf: new Headers(init?.headers).get('X-Kratos-CSRF'),
				body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
				credentials: init?.credentials,
			};
			calls.push(call);
			const route = routes[`${call.method} ${path}`];
			return route ? route(call) : json({ message: 'no route' }, 404);
		}),
	);
	return calls;
}

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => clearCsrfToken());
afterEach(() => {
	vi.unstubAllGlobals();
	clearCsrfToken();
});

describe('AuthApiClient.login', () => {
	it('fetches the pre-session token from /auth/csrf first and posts it in X-Kratos-CSRF', async () => {
		const calls = stubFetch({
			'GET /auth/csrf': () => json({ csrfToken: 'pre-session' }),
			'POST /auth/login': () =>
				json({ status: 'authenticated', user: { id: '1', email: 'a@b.c' }, csrfToken: 'session' }),
		});
		const result = await new AuthApiClient(API).login('password', { email: 'a@b.c', password: 'x' });

		expect(calls.map(c => `${c.method} ${c.path}`)).toEqual(['GET /auth/csrf', 'POST /auth/login']);
		expect(calls[1].csrf).toBe('pre-session');
		expect(calls[1].credentials).toBe('include');
		expect(calls[1].body).toEqual({ provider: 'password', email: 'a@b.c', password: 'x' });
		expect(result).toMatchObject({ status: 'authenticated', user: { email: 'a@b.c' } });
		// The session's token (rotated on sign-in) is what later writes send
		expect(getCsrfToken(API)).toBe('session');
	});

	it('keeps the challenge and its token from a challenge answer', async () => {
		stubFetch({
			'GET /auth/csrf': () => json({ csrfToken: 'pre-session' }),
			'POST /auth/login': () =>
				json({
					status: 'challenge',
					challenge: { type: '2fa-totp', data: { hint: 'app' } },
					csrfToken: 'pending',
				}),
		});
		const result = await new AuthApiClient(API).login('password', { email: 'a@b.c', password: 'x' });
		expect(result).toEqual({
			status: 'challenge',
			challenge: { type: '2fa-totp', data: { hint: 'app' } },
			csrfToken: 'pending',
		});
	});

	it('throws the server message and code on a failed sign-in', async () => {
		stubFetch({
			'GET /auth/csrf': () => json({ csrfToken: 'pre-session' }),
			'POST /auth/login': () => json({ message: 'Invalid credentials', code: 'invalid_credentials' }, 401),
		});
		const error = await new AuthApiClient(API).login('password', { email: 'a@b.c', password: 'x' }).catch(e => e);
		expect(error.message).toBe('Invalid credentials');
		expect(error.code).toBe('invalid_credentials');
		expect(error.status).toBe(401);
	});

	it('retries once with a fresh token when the pre-session token went stale (419)', async () => {
		let issued = 0;
		const calls = stubFetch({
			'GET /auth/csrf': () => json({ csrfToken: `pre-${++issued}` }),
			'POST /auth/login': call =>
				call.csrf === 'pre-2'
					? json({ status: 'authenticated', user: { id: '1', email: 'a@b.c' }, csrfToken: 'session' })
					: json({ code: 'csrf_mismatch' }, 419),
		});
		const result = await new AuthApiClient(API).login('password', { email: 'a@b.c', password: 'x' });
		expect(result.status).toBe('authenticated');
		expect(calls.map(c => `${c.method} ${c.path} ${c.csrf}`)).toEqual([
			'GET /auth/csrf null',
			'POST /auth/login pre-1',
			'GET /auth/csrf null',
			'POST /auth/login pre-2',
		]);
	});
});

describe('AuthApiClient.verifyChallenge', () => {
	it("posts { type, payload } with the challenge's token", async () => {
		setCsrfToken(API, 'something-else');
		const calls = stubFetch({
			'POST /auth/challenge': () =>
				json({ status: 'authenticated', user: { id: '1', email: 'a@b.c' }, csrfToken: 'session' }),
		});
		const result = await new AuthApiClient(API).verifyChallenge('2fa-totp', { code: '123456' }, 'pending');
		expect(calls).toHaveLength(1);
		expect(calls[0].csrf).toBe('pending');
		expect(calls[0].body).toEqual({ type: '2fa-totp', payload: { code: '123456' } });
		expect(result.status).toBe('authenticated');
		expect(getCsrfToken(API)).toBe('session');
	});

	it("after a reload, fetches the pending sign-in's token from /auth/csrf on a 419 and retries once", async () => {
		let answers = 0;
		const calls = stubFetch({
			'POST /auth/challenge': call =>
				call.csrf === 'pending-again'
					? json({ status: 'authenticated', user: { id: '1', email: 'a@b.c' }, csrfToken: 'session' })
					: (answers++, json({ message: 'CSRF', code: 'csrf_mismatch' }, 419)),
			'GET /auth/csrf': () => json({ csrfToken: 'flow', pendingCsrfToken: 'pending-again' }),
		});
		const result = await new AuthApiClient(API).verifyChallenge('2fa-totp', { code: '1' });
		expect(result.status).toBe('authenticated');
		expect(answers).toBe(1);
		expect(calls.map(c => `${c.method} ${c.path} ${c.csrf}`)).toEqual([
			'POST /auth/challenge null',
			'GET /auth/csrf null',
			'POST /auth/challenge pending-again',
		]);
	});

	it.each([
		[401, 'verification_failed'],
		[401, 'challenge_expired'],
		[429, 'challenge_locked'],
		[429, 'too_many_attempts'],
		[419, 'csrf_mismatch'],
	])('rejects with the code of a %i %s', async (status, code) => {
		stubFetch({ 'POST /auth/challenge': () => json({ message: 'No', code }, status) });
		const error = await new AuthApiClient(API).verifyChallenge('2fa-totp', {}, 'pending').catch(e => e);
		expect(error.message).toBe('No');
		expect(error.code).toBe(code);
		expect(error.status).toBe(status);
	});
});

describe('AuthApiClient.getCurrentUser', () => {
	it('returns the user and keeps the session token', async () => {
		stubFetch({ 'GET /auth/me': () => json({ user: { id: '1', email: 'a@b.c' }, csrfToken: 'session' }) });
		expect(await new AuthApiClient(API).getCurrentUser()).toMatchObject({ email: 'a@b.c' });
		expect(getCsrfToken(API)).toBe('session');
	});

	it('throws a 401 when signed out and keeps the pre-session token from details', async () => {
		stubFetch({
			'GET /auth/me': () =>
				json(
					{ message: 'Not signed in', code: 'missing_credentials', details: { csrfToken: 'pre-session' } },
					401,
				),
		});
		const error = await new AuthApiClient(API).getCurrentUser().catch(e => e);
		expect(error.status).toBe(401);
		expect(getCsrfToken(API)).toBe('pre-session');
	});
});

describe('AuthApiClient.logout', () => {
	it("posts with the session's token and forgets it", async () => {
		setCsrfToken(API, 'session');
		const calls = stubFetch({ 'POST /auth/logout': () => json({ message: 'Signed out' }) });
		await new AuthApiClient(API).logout();
		expect(calls[0].csrf).toBe('session');
		expect(calls[0].body).toEqual({ everywhere: false });
		expect(getCsrfToken(API)).toBeNull();
	});

	it('signs out everywhere when asked', async () => {
		setCsrfToken(API, 'session');
		const calls = stubFetch({ 'POST /auth/logout': () => json({ message: 'Signed out' }) });
		await new AuthApiClient(API).logout({ everywhere: true });
		expect(calls[0].body).toEqual({ everywhere: true });
	});

	it('fetches the token first when none is known', async () => {
		const calls = stubFetch({
			'GET /auth/csrf': () => json({ csrfToken: 'session' }),
			'POST /auth/logout': () => json({ message: 'Signed out' }),
		});
		await new AuthApiClient(API).logout();
		expect(calls.map(c => `${c.method} ${c.path} ${c.csrf}`)).toEqual([
			'GET /auth/csrf null',
			'POST /auth/logout session',
		]);
	});

	it('has no refresh any more', () => {
		expect((new AuthApiClient(API) as any).refreshToken).toBeUndefined();
	});
});
