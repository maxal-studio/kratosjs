import { afterEach, describe, expect, it, vi } from 'vitest';
import { TableApiClient } from './tableApi';
import { mockFetch, restoreFetch } from '../test/mockFetch';
import { clearCsrfToken, setCsrfToken } from './csrf';

const API = 'http://api.test/admin';
const LIST_URL = `${API}/users`;

describe('TableApiClient', () => {
	afterEach(() => {
		restoreFetch();
		clearCsrfToken();
	});

	it('posts query params to baseUrl + fetchPath and returns the result', async () => {
		const result = {
			data: [{ id: 1 }],
			pagination: { page: 1, limit: 25, total: 1, pages: 1, hasNext: false, hasPrev: false },
		};
		const requests = mockFetch([{ match: '/users/list', body: result }]);

		const client = new TableApiClient(API, LIST_URL, '/list');
		const data = await client.fetchData({ page: 1, perPage: 25, search: 'jane' });

		expect(data).toEqual(result);
		expect(requests[0].method).toBe('POST');
		expect(requests[0].body).toEqual({ page: 1, perPage: 25, search: 'jane' });
	});

	it('passes an AbortSignal through to fetch', async () => {
		mockFetch([{ match: '/users/list', body: { data: [], pagination: {} } }]);
		const controller = new AbortController();
		const client = new TableApiClient(API, LIST_URL, '/list');
		await client.fetchData({}, { signal: controller.signal });

		const fetchMock = globalThis.fetch as unknown as { mock: { calls: [string, RequestInit][] } };
		expect(fetchMock.mock.calls[0][1]?.signal).toBe(controller.signal);
	});

	it('sends credentials:include and no Authorization header on requests', async () => {
		mockFetch([{ match: '/users/list', body: { data: [], pagination: {} } }]);

		const client = new TableApiClient(API, LIST_URL, '/list');
		await client.fetchData({});

		const fetchMock = globalThis.fetch as unknown as { mock: { calls: [string, RequestInit][] } };
		const init = fetchMock.mock.calls[0][1];
		expect(init?.credentials).toBe('include');
		expect(new Headers(init?.headers).get('Authorization')).toBeNull();
	});

	it('throws an unauthorized error on a 401, with no refresh call and no retry', async () => {
		const requests = mockFetch([{ match: '/users/list', status: 401, body: { message: 'nope' } }]);

		const client = new TableApiClient(API, LIST_URL, '/list');
		await expect(client.fetchData({})).rejects.toThrow(/session has ended/);
		expect(requests.map(r => r.url)).toEqual([`${API}/users/list`]);
	});

	it('sends the CSRF token on the list POST and retries once after a 419', async () => {
		const calls: { url: string; csrf: string | null; credentials?: RequestCredentials }[] = [];
		setCsrfToken(API, 'stale');
		vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const csrf = new Headers(init?.headers).get('X-Kratos-CSRF');
			calls.push({ url, csrf, credentials: init?.credentials });
			const json = (body: unknown, status = 200) =>
				new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
			if (url.endsWith('/auth/csrf')) return json({ csrfToken: 'fresh' });
			if (csrf !== 'fresh') return json({ code: 'csrf_mismatch' }, 419);
			return json({ data: [{ id: 7 }], pagination: {} });
		}) as typeof fetch);

		const client = new TableApiClient(API, LIST_URL, '/list');
		const result = await client.fetchData({});

		expect(result.data).toEqual([{ id: 7 }]);
		expect(calls.map(c => `${c.url.replace(API, '')} ${c.csrf}`)).toEqual([
			'/users/list stale',
			'/auth/csrf null',
			'/users/list fresh',
		]);
		// The retry also sends the session cookie
		expect(calls[2].credentials).toBe('include');
	});

	it('unwraps { data } from updateRecord responses', async () => {
		mockFetch([{ match: '/users/update/5', body: { data: { id: 5, name: 'x' }, metadata: {} } }]);

		const client = new TableApiClient(API, LIST_URL, '/list');
		const updated = await client.updateRecord(5, { name: 'x' });
		expect(updated).toEqual({ id: 5, name: 'x' });
	});

	it('returns the full body from deleteRecords', async () => {
		const body = { deleted: [1, 2], metadata: { refreshBadges: true } };
		const requests = mockFetch([{ match: '/users/bulk-delete', body }]);

		const client = new TableApiClient(API, LIST_URL, '/list');
		const result = await client.deleteRecords([1, 2]);

		expect(result).toEqual(body);
		expect(requests[0].body).toEqual({ ids: [1, 2] });
	});

	it('strips trailing slashes from the base url', () => {
		const client = new TableApiClient(API, `${LIST_URL}/`, '/list');
		expect(client.getBaseUrl()).toBe(LIST_URL);
	});
});
