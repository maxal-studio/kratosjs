import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authenticatedFetch, UNAUTHORIZED_EVENT } from './authenticatedFetch';
import { apiPost, apiGet, ApiError } from './http';
import { clearCsrfToken, getCsrfToken, setCsrfToken } from './csrf';

// 5.0 session guards: the session is an HttpOnly cookie, every write carries the session's
// CSRF token in X-Kratos-CSRF, a 419 means "stale token" (fetch it again, retry once) and a
// 401 means "signed out" (there is no refresh endpoint any more).

const API = 'http://api.test/admin';

interface Call {
	url: string;
	method: string;
	csrf: string | null;
}

/** Stub fetch with a handler; records every call with its CSRF header. */
function stubFetch(handler: (call: Call) => Response | Promise<Response>): Call[] {
	const calls: Call[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const headers = new Headers(init?.headers);
			const call = {
				url: String(input),
				method: (init?.method ?? 'GET').toUpperCase(),
				csrf: headers.get('X-Kratos-CSRF'),
			};
			calls.push(call);
			return handler(call);
		}),
	);
	return calls;
}

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
	clearCsrfToken();
});

afterEach(() => {
	vi.unstubAllGlobals();
	clearCsrfToken();
});

describe('authenticatedFetch CSRF', () => {
	it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('sends X-Kratos-CSRF on a %s', async method => {
		setCsrfToken(API, 'tok-1');
		const calls = stubFetch(() => json({ ok: true }));
		await authenticatedFetch(`${API}/resources/posts`, { method }, API);
		expect(calls).toHaveLength(1);
		expect(calls[0].csrf).toBe('tok-1');
	});

	it('sends no CSRF header on a GET', async () => {
		setCsrfToken(API, 'tok-1');
		const calls = stubFetch(() => json({ ok: true }));
		await authenticatedFetch(`${API}/resources/posts`, {}, API);
		expect(calls[0].csrf).toBeNull();
	});

	it('finds the token under the same API base written with a trailing slash', async () => {
		setCsrfToken(`${API}/`, 'tok-1');
		const calls = stubFetch(() => json({ ok: true }));
		await apiPost(`${API}/things`, {}, API);
		expect(calls[0].csrf).toBe('tok-1');
	});

	it('retries once after a 419 with a fresh token from /auth/csrf', async () => {
		setCsrfToken(API, 'stale');
		const calls = stubFetch(call => {
			if (call.url.endsWith('/auth/csrf')) return json({ csrfToken: 'fresh' });
			return call.csrf === 'fresh' ? json({ saved: true }) : json({ code: 'csrf_mismatch' }, 419);
		});
		const result = await apiPost<{ saved: boolean }>(`${API}/things`, { a: 1 }, API);
		expect(result).toEqual({ saved: true });
		expect(calls.map(c => `${c.method} ${c.url.replace(API, '')} ${c.csrf}`)).toEqual([
			'POST /things stale',
			'GET /auth/csrf null',
			'POST /things fresh',
		]);
		expect(getCsrfToken(API)).toBe('fresh');
	});

	it('learns the token on the first write when none is known yet (419, fetch, retry)', async () => {
		const calls = stubFetch(call => {
			if (call.url.endsWith('/auth/csrf')) return json({ csrfToken: 'fresh' });
			return call.csrf === 'fresh' ? json({ ok: true }) : json({ code: 'csrf_mismatch' }, 419);
		});
		await apiPost(`${API}/things`, {}, API);
		expect(calls.map(c => c.csrf)).toEqual([null, null, 'fresh']);
	});

	it('retries only once: a second 419 is the answer', async () => {
		setCsrfToken(API, 'stale');
		const calls = stubFetch(call =>
			call.url.endsWith('/auth/csrf')
				? json({ csrfToken: 'still-wrong' })
				: json({ code: 'csrf_mismatch', message: 'CSRF token mismatch' }, 419),
		);
		const error = await apiPost(`${API}/things`, {}, API).catch(e => e);
		expect(error).toBeInstanceOf(ApiError);
		expect(error.status).toBe(419);
		expect(calls.filter(c => c.method === 'POST')).toHaveLength(2);
		expect(calls.filter(c => c.url.endsWith('/auth/csrf'))).toHaveLength(1);
	});

	it('shares one /auth/csrf request between writes that 419 together', async () => {
		setCsrfToken(API, 'stale');
		let release: () => void = () => {};
		const gate = new Promise<void>(resolve => (release = resolve));
		const calls = stubFetch(async call => {
			if (call.url.endsWith('/auth/csrf')) {
				await gate;
				return json({ csrfToken: 'fresh' });
			}
			return call.csrf === 'fresh' ? json({ ok: true }) : json({ code: 'csrf_mismatch' }, 419);
		});
		const writes = [apiPost(`${API}/a`, {}, API), apiPost(`${API}/b`, {}, API), apiPost(`${API}/c`, {}, API)];
		await vi.waitFor(() => expect(calls.filter(c => c.url.endsWith('/auth/csrf'))).toHaveLength(1));
		release();
		await Promise.all(writes);
		expect(calls.filter(c => c.url.endsWith('/auth/csrf'))).toHaveLength(1);
		expect(calls.filter(c => c.method === 'POST' && c.csrf === 'fresh')).toHaveLength(3);
	});

	it('does not retry a GET on a 419', async () => {
		const calls = stubFetch(() => json({ code: 'csrf_mismatch' }, 419));
		const response = await authenticatedFetch(`${API}/things`, {}, API);
		expect(response.status).toBe(419);
		expect(calls).toHaveLength(1);
	});
});

describe('authenticatedFetch 401', () => {
	it('signs out on a 401: no refresh call, no retry, an unauthorized event', async () => {
		setCsrfToken(API, 'tok-1');
		const calls = stubFetch(() => json({ code: 'missing_credentials' }, 401));
		const events: unknown[] = [];
		const listener = (event: Event) => events.push((event as CustomEvent).detail);
		window.addEventListener(UNAUTHORIZED_EVENT, listener);
		try {
			const error = await apiGet(`${API}/resources/posts`, API).catch(e => e);
			expect(error).toBeInstanceOf(ApiError);
			expect(error.isUnauthorized).toBe(true);
		} finally {
			window.removeEventListener(UNAUTHORIZED_EVENT, listener);
		}
		expect(calls.map(c => c.url)).toEqual([`${API}/resources/posts`]);
		expect(calls.some(c => c.url.includes('/auth/refresh'))).toBe(false);
		expect(events).toEqual([{ apiBaseUrl: API }]);
	});
});
