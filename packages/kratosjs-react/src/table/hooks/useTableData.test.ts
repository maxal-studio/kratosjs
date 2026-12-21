import { describe, expect, it } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useTableData } from './useTableData';
import type { QueryParams, QueryResult, TableApiClient } from '../../api/tableApi';

const EMPTY: QueryResult = {
	data: [],
	pagination: { page: 1, limit: 10, total: 0, pages: 0, hasNext: false, hasPrev: false },
};

function fakeClient() {
	const signals: (AbortSignal | undefined)[] = [];
	const client = {
		fetchData: (_params: QueryParams, init?: { signal?: AbortSignal }) => {
			signals.push(init?.signal);
			return new Promise<QueryResult>((resolve, reject) => {
				init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
				setTimeout(() => resolve(EMPTY), 20);
			});
		},
	} as unknown as TableApiClient;
	return { client, signals };
}

describe('useTableData', () => {
	it('aborts the in-flight list request when the query changes', async () => {
		const { client, signals } = fakeClient();
		const { rerender, result } = renderHook(({ q }) => useTableData({ apiClient: client, queryParams: q }), {
			initialProps: { q: { search: 'a' } as QueryParams },
		});
		rerender({ q: { search: 'ab' } });

		expect(signals).toHaveLength(2);
		expect(signals[0]?.aborted).toBe(true);
		expect(signals[1]?.aborted).toBe(false);
		await waitFor(() => expect(result.current.isLoading).toBe(false));
		// An aborted request is not an error
		expect(result.current.error).toBeNull();
	});

	it('aborts the in-flight request on unmount', () => {
		const { client, signals } = fakeClient();
		const { unmount } = renderHook(() => useTableData({ apiClient: client, queryParams: {} }));
		unmount();
		expect(signals[0]?.aborted).toBe(true);
	});

	// Gamnoid #17: a table with requireSearch() answers needsSearch until a search is given
	it('reports needsSearch from the answer, and clears it on the next answer', async () => {
		const answers: QueryResult[] = [{ ...EMPTY, needsSearch: true } as QueryResult, EMPTY];
		const client = {
			fetchData: async () => answers.shift() ?? EMPTY,
		} as unknown as TableApiClient;
		const { rerender, result } = renderHook(({ q }) => useTableData({ apiClient: client, queryParams: q }), {
			initialProps: { q: {} as QueryParams },
		});
		await waitFor(() => expect(result.current.needsSearch).toBe(true));
		rerender({ q: { search: 'ann@x.io' } });
		await waitFor(() => expect(result.current.needsSearch).toBe(false));
	});
});
