import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearSchemaCache, fetchSchema } from './schemaCache';
import { getFormSchema, getTableSchema } from './resourceApi';
import { setActiveI18n } from '../i18n/activeLocale';
import { buildClientI18n } from '../i18n/buildClientI18n';
import { AuthApiClient } from '../auth/authApiClient';
import { mockFetch, restoreFetch } from '../test/mockFetch';

const API = '/api';

function routes() {
	return mockFetch([
		{ match: '/auth/logout', body: {} },
		{ match: '/schema/table', body: (url: string) => ({ schema: { columns: [], url }, canCreate: true }) },
		{ match: '/schema/form', body: (url: string) => ({ schema: { components: [], url } }) },
	]);
}

const schemaCalls = (requests: { url: string }[]) => requests.filter(r => r.url.includes('/schema/'));

beforeEach(() => {
	clearSchemaCache();
	setActiveI18n(buildClientI18n(), 'en');
});
afterEach(() => restoreFetch());

describe('schema cache', () => {
	it('fetches a (slug, kind) schema once per session', async () => {
		const requests = routes();
		const a = await fetchSchema(API, 'posts', 'table');
		const b = await fetchSchema(API, 'posts', 'table');
		expect(b).toEqual(a);
		expect(schemaCalls(requests)).toHaveLength(1);
	});

	it('dedupes concurrent requests', async () => {
		const requests = routes();
		await Promise.all([fetchSchema(API, 'posts', 'form'), fetchSchema(API, 'posts', 'form')]);
		expect(schemaCalls(requests)).toHaveLength(1);
	});

	it('keys by slug and kind', async () => {
		const requests = routes();
		await fetchSchema(API, 'posts', 'table');
		await fetchSchema(API, 'posts', 'form');
		await fetchSchema(API, 'users', 'table');
		expect(schemaCalls(requests)).toHaveLength(3);
	});

	it('asks again for a schema with options per request, wherever they are', async () => {
		const lookup = { type: 'select', name: 'lookup', asyncOptions: true };
		const requests = mockFetch([
			{ match: '/posts/schema/form', body: { schema: { components: [{ type: 'group', schema: [lookup] }] } } },
			{ match: '/posts/schema/table', body: { schema: { actions: [{ form: { components: [lookup] } }] } } },
		]);
		await Promise.all([fetchSchema(API, 'posts', 'form'), fetchSchema(API, 'posts', 'form')]);
		expect(schemaCalls(requests)).toHaveLength(1);
		await fetchSchema(API, 'posts', 'form');
		expect(schemaCalls(requests)).toHaveLength(2);
		await fetchSchema(API, 'posts', 'table');
		await fetchSchema(API, 'posts', 'table');
		expect(schemaCalls(requests)).toHaveLength(4);
	});

	it('hands out copies, so a caller mutating its schema does not corrupt the cache', async () => {
		routes();
		const a = await fetchSchema(API, 'posts', 'table');
		a.schema.columns.push('x');
		const b = await fetchSchema(API, 'posts', 'table');
		expect(b.schema.columns).toEqual([]);
	});

	it('refetches after the locale changes', async () => {
		const requests = routes();
		await fetchSchema(API, 'posts', 'table');
		setActiveI18n(buildClientI18n(), 'de');
		await fetchSchema(API, 'posts', 'table');
		expect(schemaCalls(requests)).toHaveLength(2);
	});

	it('does not cache failures', async () => {
		mockFetch([{ match: '/schema/table', status: 500, body: { message: 'boom' } }]);
		await expect(fetchSchema(API, 'posts', 'table')).rejects.toThrow('boom');
		restoreFetch();
		const requests = routes();
		await fetchSchema(API, 'posts', 'table');
		expect(schemaCalls(requests)).toHaveLength(1);
	});

	it('is cleared on logout', async () => {
		const requests = routes();
		await fetchSchema(API, 'posts', 'table');
		await new AuthApiClient(API).logout();
		await fetchSchema(API, 'posts', 'table');
		expect(schemaCalls(requests)).toHaveLength(2);
	});

	it('backs getTableSchema / getFormSchema', async () => {
		const requests = routes();
		await getTableSchema(API, 'posts');
		await getTableSchema(API, 'posts');
		await getFormSchema(API, 'posts');
		await getFormSchema(API, 'posts');
		expect(schemaCalls(requests)).toHaveLength(2);
		expect((await getTableSchema(API, 'posts')).canCreate).toBe(true);
	});
});
