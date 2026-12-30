import { useEffect, useMemo, useRef, useState } from 'react';
import type { QueryParams, TableApiClient } from '../../api/tableApi';

export interface UseTableWidgetsOptions {
	apiClient: TableApiClient;
	queryParams: QueryParams;
	/** False when the table shows no widgets (nothing is requested) */
	enabled: boolean;
	/** Increment to refetch from outside (e.g. after a save) */
	refreshKey?: number;
	/** Changes when the table reloads its rows after an action or delete */
	reloadToken?: number;
	/** Receives the colours the server computed from the data (`Widget.color(fn)`) */
	onColors?: (colors: Record<string, string>) => void;
}

/**
 * Loads the table's widgets from `POST /:resource/widgets`, apart from the rows: only a
 * change of the search, filters, query builders or tab (or a refresh) refetches them, not
 * paging or sorting. A newer request aborts the one in flight; the last data stays shown
 * while the next loads.
 */
export function useTableWidgets({
	apiClient,
	queryParams,
	enabled,
	refreshKey,
	reloadToken,
	onColors,
}: UseTableWidgetsOptions): Record<string, any> {
	const onColorsRef = useRef(onColors);
	onColorsRef.current = onColors;
	const [widgetData, setWidgetData] = useState<Record<string, any>>({});

	// Only what filters the rows: page, perPage and sort leave the widgets as they are
	const filterKey = JSON.stringify({
		search: queryParams.search,
		filters: queryParams.filters,
		queryBuilders: queryParams.queryBuilders,
		tab: queryParams.tab,
	});
	const filterParams = useMemo<QueryParams>(() => JSON.parse(filterKey), [filterKey]);

	useEffect(() => {
		if (!enabled) return;
		let cancelled = false;
		const controller = new AbortController();
		apiClient
			.fetchWidgets(filterParams, { signal: controller.signal })
			.then(result => {
				if (cancelled) return;
				setWidgetData(result?.widgets ?? {});
				onColorsRef.current?.(result?.colors ?? {});
			})
			.catch(err => {
				if (!cancelled) console.error('Error loading table widgets:', err);
			});
		return () => {
			cancelled = true;
			controller.abort();
		};
	}, [apiClient, filterParams, enabled, refreshKey, reloadToken]);

	return widgetData;
}
