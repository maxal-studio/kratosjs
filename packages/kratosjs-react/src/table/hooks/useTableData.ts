import React, { useEffect, useState } from 'react';
import { PaginationMeta, QueryParams, TableApiClient } from '../../api/tableApi';
import { translate } from '../../i18n/activeLocale';

export interface TableDataApi {
	data: any[];
	setData: React.Dispatch<React.SetStateAction<any[]>>;
	isLoading: boolean;
	setIsLoading: (loading: boolean) => void;
	error: string | null;
	setError: (error: string | null) => void;
	totalRecords: number;
	/** Whether the server says a next page exists (the only page signal of simple pagination) */
	hasNext: boolean;
	/** The table requires a search (`requireSearch()`) and none is given yet: show a prompt, not "no records" */
	needsSearch: boolean;
	/** Re-fetch with the current params */
	reload: () => Promise<void>;
	/** How many times reload() ran (data may have changed: widgets refetch on it) */
	reloadCount: number;
}

export interface UseTableDataOptions {
	apiClient: TableApiClient;
	queryParams: QueryParams;
	/** Increment to force a refresh from outside */
	refreshKey?: number;
	/** Called with the fresh rows after every successful load */
	onLoaded?: (rows: any[], pagination: PaginationMeta) => void;
}

/**
 * Fetches table rows whenever the query parameters (or refreshKey) change.
 * A new query (or unmount) aborts the request still in flight, so only the latest
 * one reaches the server's response path; StrictMode double-effects stay harmless.
 */
export function useTableData({ apiClient, queryParams, refreshKey, onLoaded }: UseTableDataOptions): TableDataApi {
	const [data, setData] = useState<any[]>([]);
	const [isLoading, setIsLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [totalRecords, setTotalRecords] = useState(0);
	const [hasNext, setHasNext] = useState(false);
	const [needsSearch, setNeedsSearch] = useState(false);
	// Bumped by reload() so imperative refreshes re-run the effect
	const [reloadCounter, setReloadCounter] = useState(0);

	const onLoadedRef = React.useRef(onLoaded);
	onLoadedRef.current = onLoaded;

	useEffect(() => {
		let cancelled = false;
		const controller = new AbortController();

		const load = async () => {
			setIsLoading(true);
			try {
				const result = await apiClient.fetchData(queryParams, { signal: controller.signal });
				if (cancelled) return;
				setData(result.data);
				setTotalRecords(result.pagination.total);
				setHasNext(Boolean(result.pagination.hasNext));
				setNeedsSearch(result.needsSearch === true);
				setError(null);
				onLoadedRef.current?.(result.data, result.pagination);
			} catch (err) {
				if (cancelled) return;
				setError(err instanceof Error ? err.message : translate('core:error.load_data'));
				console.error('Error loading table data:', err);
			} finally {
				if (!cancelled) {
					setIsLoading(false);
				}
			}
		};

		load();
		return () => {
			cancelled = true;
			controller.abort();
		};
	}, [apiClient, queryParams, refreshKey, reloadCounter]);

	const reload = async () => {
		setReloadCounter(prev => prev + 1);
	};

	return {
		data,
		setData,
		isLoading,
		setIsLoading,
		error,
		setError,
		totalRecords,
		hasNext,
		needsSearch,
		reload,
		reloadCount: reloadCounter,
	};
}
