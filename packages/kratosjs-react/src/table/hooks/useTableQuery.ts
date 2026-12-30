import { useEffect, useMemo, useRef, useState } from 'react';
import { SerializedTable } from '@maxal_studio/kratosjs';
import { QueryParams } from '../../api/tableApi';
import { tableDefaults, type ListAddress } from '../listAddress';

/** Delay between the last search keystroke and the list request. */
export const SEARCH_DEBOUNCE_MS = 300;

export interface TableQueryState {
	searchQuery: string;
	sortColumn: string | undefined;
	sortDirection: 'asc' | 'desc';
	filters: Record<string, any>;
	queryBuilders: Record<string, any[]>;
	activeTab: string | null;
	currentPage: number;
	perPage: number;
}

export interface TableQueryApi extends TableQueryState {
	handleSearch: (query: string) => void;
	handleSort: (column: string) => void;
	handleFilterChange: (name: string, value: any, isQueryBuilder?: boolean) => void;
	handleTabClick: (tabKey: string | null) => void;
	handleClearFilters: () => void;
	handlePageChange: (page: number) => void;
	handlePageSizeChange: (size: number) => void;
	/** Whether a search, filter or tab leaves rows out */
	isFiltered: boolean;
	/** Request payload for TableApiClient.fetchData, with tab rules merged in */
	queryParams: QueryParams;
}

export interface TableQueryOptions {
	/** Filters always sent on top of the user's */
	fixedFilters?: Record<string, any>;
	/** What the table starts with instead of its defaults (read once) */
	start?: ListAddress;
	/** Send the open tab's rules (`queryBuilders.__activeTab`) instead of its key: for an app's own endpoint */
	sendsTabRules?: boolean;
}

/**
 * All list-query state for a table: search, sort, filters, query builders,
 * tabs, and pagination — plus the handlers that keep them consistent
 * (changing any criterion resets to page 1; manual filtering clears the tab).
 */
export function useTableQuery(
	schema: SerializedTable,
	{ fixedFilters, start, sendsTabRules }: TableQueryOptions = {},
): TableQueryApi {
	// Filters always sent on top of the user's (e.g. a TableBlock's recordIds); compared by value
	const fixedKey = fixedFilters ? JSON.stringify(fixedFilters) : '';
	// Filter defaults come from the schema
	const defaults = useMemo(() => tableDefaults(schema), [schema]);
	const { filters: initialFilters, queryBuilders: initialQueryBuilders } = defaults;

	// searchQuery drives the input; debouncedSearch drives the request.
	const [searchQuery, setSearchQuery] = useState('');
	const [debouncedSearch, setDebouncedSearch] = useState('');
	const [sortColumn, setSortColumn] = useState(start?.sortColumn ?? defaults.sortColumn);
	const [sortDirection, setSortDirection] = useState(start?.sortDirection ?? defaults.sortDirection);
	const [filters, setFilters] = useState<Record<string, any>>(start?.filters ?? initialFilters);
	const [queryBuilders, setQueryBuilders] = useState<Record<string, any[]>>(initialQueryBuilders);
	const [activeTab, setActiveTab] = useState(start?.activeTab !== undefined ? start.activeTab : defaults.activeTab);
	const [currentPage, setCurrentPage] = useState(start?.currentPage ?? 1);
	const [perPage, setPerPage] = useState(start?.perPage ?? defaults.perPage);

	// Reset filters to defaults when the schema changes
	const resetFor = useRef(schema.filters);
	useEffect(() => {
		if (resetFor.current === schema.filters) return;
		resetFor.current = schema.filters;
		setFilters(initialFilters);
		setQueryBuilders(initialQueryBuilders);
	}, [schema.filters, initialFilters, initialQueryBuilders]);

	useEffect(() => {
		if (searchQuery === debouncedSearch) return;
		const timer = setTimeout(() => {
			setDebouncedSearch(searchQuery);
			setCurrentPage(1);
		}, SEARCH_DEBOUNCE_MS);
		return () => clearTimeout(timer);
	}, [searchQuery, debouncedSearch]);

	const handleSearch = (query: string) => {
		setSearchQuery(query);
	};

	const handleSort = (column: string) => {
		setSortDirection(sortColumn === column && sortDirection === 'asc' ? 'desc' : 'asc');
		setSortColumn(column);
		setCurrentPage(1);
	};

	const handleFilterChange = (name: string, value: any, isQueryBuilder: boolean = false) => {
		// Manual filtering clears the active tab
		setActiveTab(null);

		if (isQueryBuilder) {
			setQueryBuilders(prev => {
				const next = { ...prev };
				if (value === undefined || (Array.isArray(value) && value.length === 0)) {
					delete next[name];
				} else {
					next[name] = value;
				}
				return next;
			});
		} else {
			setFilters(prev => {
				const next = { ...prev };
				if (value === '' || value === undefined) {
					delete next[name];
				} else {
					next[name] = value;
				}
				return next;
			});
		}
		setCurrentPage(1);
	};

	const handleTabClick = (tabKey: string | null) => {
		setActiveTab(tabKey);
		setCurrentPage(1);
	};

	const handleClearFilters = () => {
		setFilters(initialFilters);
		setQueryBuilders(initialQueryBuilders);
		setCurrentPage(1);
	};

	const handlePageChange = (page: number) => {
		setCurrentPage(page);
	};

	const handlePageSizeChange = (size: number) => {
		setPerPage(size);
		setCurrentPage(1);
	};

	const tabRules = (schema.tabs as Array<{ key: string; queryBuilder?: any[] }> | undefined)?.find(
		tab => tab.key === activeTab,
	)?.queryBuilder;
	const queryParams = useMemo<QueryParams>(() => {
		// The server looks up the rules of a resource's tab by its key (they may be other ones by
		// now). They are sent for an endpoint of the app, and for a server before 5.6: it knows no
		// key and would list every row
		const finalQueryBuilders = { ...queryBuilders };
		if (tabRules?.length) finalQueryBuilders.__activeTab = tabRules;

		return {
			page: currentPage,
			perPage,
			search: debouncedSearch || undefined,
			sort: sortColumn,
			sortDirection,
			filters: fixedKey ? { ...filters, ...JSON.parse(fixedKey) } : filters,
			queryBuilders: Object.keys(finalQueryBuilders).length > 0 ? finalQueryBuilders : undefined,
			...(activeTab && !sendsTabRules ? { tab: activeTab } : {}),
		};
	}, [
		fixedKey,
		queryBuilders,
		tabRules,
		sendsTabRules,
		activeTab,
		currentPage,
		perPage,
		debouncedSearch,
		sortColumn,
		sortDirection,
		filters,
	]);

	return {
		searchQuery,
		sortColumn,
		sortDirection,
		filters,
		queryBuilders,
		activeTab,
		currentPage,
		perPage,
		handleSearch,
		handleSort,
		handleFilterChange,
		handleTabClick,
		handleClearFilters,
		handlePageChange,
		handlePageSizeChange,
		isFiltered: Boolean(
			queryParams.search ||
			queryParams.queryBuilders ||
			tabRules?.length ||
			Object.values(filters).some(value => value != null),
		),
		queryParams,
	};
}
