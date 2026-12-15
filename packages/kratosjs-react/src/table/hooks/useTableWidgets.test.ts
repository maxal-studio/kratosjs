import { describe, expect, it } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useTableWidgets } from './useTableWidgets';
import type { QueryParams, TableApiClient } from '../../api/tableApi';

function fakeClient() {
	const calls: QueryParams[] = [];
	const client = {
		fetchWidgets: async (params: QueryParams) => {
			calls.push(params);
			return { widgets: { total: calls.length } };
		},
	} as unknown as TableApiClient;
	return { client, calls };
}

describe('useTableWidgets (F1)', () => {
	it('refetches on a filter change, not on paging or sorting', async () => {
		const { client, calls } = fakeClient();
		const { rerender, result } = renderHook(
			({ q }) => useTableWidgets({ apiClient: client, queryParams: q, enabled: true }),
			{ initialProps: { q: { page: 1, perPage: 10, filters: { a: 1 } } as QueryParams } },
		);
		await waitFor(() => expect(result.current).toEqual({ total: 1 }));

		rerender({ q: { page: 2, perPage: 10, filters: { a: 1 } } });
		rerender({ q: { page: 2, perPage: 25, sort: 'name', sortDirection: 'desc', filters: { a: 1 } } });
		expect(calls).toHaveLength(1);

		rerender({ q: { page: 1, perPage: 25, filters: { a: 2 } } });
		await waitFor(() => expect(result.current).toEqual({ total: 2 }));
		expect(calls[1]).toEqual({ filters: { a: 2 } });
	});

	it('refetches on a reload or refresh, and never when disabled', async () => {
		const { client, calls } = fakeClient();
		const q: QueryParams = { page: 1 };
		const { rerender } = renderHook(
			({ token, enabled }) => useTableWidgets({ apiClient: client, queryParams: q, enabled, reloadToken: token }),
			{ initialProps: { token: 0, enabled: false } },
		);
		expect(calls).toHaveLength(0);
		rerender({ token: 0, enabled: true });
		rerender({ token: 1, enabled: true });
		await waitFor(() => expect(calls).toHaveLength(2));
	});
});
