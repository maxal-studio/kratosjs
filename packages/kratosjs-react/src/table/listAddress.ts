import type { SerializedFilter, SerializedTable } from '@maxal_studio/kratosjs';
import type { TableQueryState } from './hooks/useTableQuery';

/** What the address of a list page says about the table: only what differs from how it starts. */
export type ListAddress = Partial<
	Pick<TableQueryState, 'activeTab' | 'currentPage' | 'perPage' | 'sortColumn' | 'sortDirection' | 'filters'>
>;

const FILTER = 'filter.';

/** The table's own state, before anyone changed it. */
export function tableDefaults(schema: SerializedTable) {
	const filters: Record<string, any> = {};
	const queryBuilders: Record<string, any[]> = {};
	for (const filter of schema.filters ?? []) {
		if (filter.type === 'queryBuilder') {
			if (Array.isArray(filter.default)) queryBuilders[filter.name] = filter.default;
		} else if (filter.default !== undefined) filters[filter.name] = filter.default;
	}
	const tabs = schema.tabs as Array<{ default?: boolean; key: string }> | undefined;
	return {
		filters,
		queryBuilders,
		activeTab: tabs?.find(tab => tab.default === true)?.key ?? null,
		perPage: schema.recordsPerPage || 10,
		sortColumn: schema.defaultSort?.column as string | undefined,
		sortDirection: (schema.defaultSort?.direction || 'asc') as 'asc' | 'desc',
	};
}

/**
 * Whether a filter's value may stand in the address, which ends up in the browser's history, in
 * links people send and in server logs. A choice or a date may; what a custom filter holds only
 * its author knows (`inUrl()`), and the rules of a query builder never do.
 */
const inAddress = (filter: SerializedFilter): boolean =>
	filter.type !== 'queryBuilder' && (filter.inUrl ?? ['select', 'ternary', 'date'].includes(filter.type));

const isPlain = (value: unknown) => ['string', 'number', 'boolean'].includes(typeof value);

/** The search part of a list's address (`?tab=late&page=2`), or `''` when the table is as it starts. */
export function writeListAddress(
	schema: SerializedTable,
	query: Pick<
		TableQueryState,
		| 'activeTab'
		| 'currentPage'
		| 'perPage'
		| 'sortColumn'
		| 'sortDirection'
		| 'filters'
		| 'queryBuilders'
		| 'searchQuery'
	>,
	/** The address the page was opened with: what is not the table's in it stays */
	opened = '',
): string {
	const start = tableDefaults(schema);
	const params = new URLSearchParams(opened);
	for (const name of [...params.keys()]) {
		if (['tab', 'page', 'perPage', 'sort'].includes(name) || name.startsWith(FILTER)) params.delete(name);
	}
	if (query.activeTab !== start.activeTab) params.set('tab', query.activeTab ?? '');

	let isComplete = !query.searchQuery && JSON.stringify(query.queryBuilders) === JSON.stringify(start.queryBuilders);
	for (const filter of schema.filters ?? []) {
		const value = query.filters[filter.name];
		if (JSON.stringify(value) === JSON.stringify(start.filters[filter.name])) continue;
		if (!inAddress(filter)) {
			isComplete = false;
			continue;
		}
		const name = FILTER + filter.name;
		if (value === undefined || value === null) params.set(name, '');
		else if (isPlain(value)) params.set(name, String(value));
		else if (Array.isArray(value)) {
			const items = value.filter(isPlain);
			if (items.length === 0) params.set(name, '');
			items.forEach(item => params.append(`${name}[]`, String(item)));
		} else {
			for (const end of ['from', 'to']) if (isPlain(value[end])) params.set(`${name}.${end}`, String(value[end]));
		}
	}

	if (query.sortColumn && (query.sortColumn !== start.sortColumn || query.sortDirection !== start.sortDirection)) {
		params.set('sort', (query.sortDirection === 'desc' ? '-' : '') + query.sortColumn);
	}
	if (query.perPage !== start.perPage) params.set('perPage', String(query.perPage));
	// A page of a list that is searched in a way the address does not tell is another page elsewhere
	if (query.currentPage > 1 && isComplete) params.set('page', String(query.currentPage));
	const text = params.toString();
	return text && `?${text}`;
}

/** Read an address back. What the table does not have (any more) is left out. */
export function readListAddress(schema: SerializedTable, search: string): ListAddress {
	const params = new URLSearchParams(search);
	const address: ListAddress = {};

	const tab = params.get('tab');
	const tabs = (schema.tabs ?? []) as Array<{ key: string }>;
	if (tab === '') address.activeTab = null;
	else if (tab !== null && tabs.some(({ key }) => key === tab)) address.activeTab = tab;

	const count = (name: string) => {
		const value = Number(params.get(name));
		return Number.isInteger(value) && value > 0 ? value : undefined;
	};
	address.currentPage = count('page');
	const perPage = count('perPage');
	const sizes = schema.recordsPerPageOptions as number[] | undefined;
	if (perPage && (!sizes?.length || sizes.map(Number).includes(perPage))) address.perPage = perPage;

	const sort = params.get('sort');
	const column = sort?.replace(/^-/, '');
	const sortable = (schema.columns ?? []).some(
		({ name, sortable, sortColumn }) => sortable && (name === column || sortColumn === column),
	);
	if (sort && column && (sortable || column === schema.defaultSort?.column)) {
		address.sortColumn = column;
		address.sortDirection = sort.startsWith('-') ? 'desc' : 'asc';
	}

	const filters: Record<string, any> = { ...tableDefaults(schema).filters };
	let isFiltered = false;
	for (const filter of schema.filters ?? []) {
		if (!inAddress(filter)) continue;
		const name = FILTER + filter.name;
		const isOption = (value: string) =>
			filter.type !== 'select' || !filter.options || Object.keys(filter.options).includes(value);
		const range = ['from', 'to'].flatMap(end => {
			const value = params.get(`${name}.${end}`);
			return value && (filter.type !== 'date' || /^\d{4}-\d\d-\d\d/.test(value)) ? [[end, value]] : [];
		});
		const items = params.getAll(`${name}[]`).filter(isOption);
		const value = params.get(name);
		if (range.length > 0) filters[filter.name] = Object.fromEntries(range);
		else if (items.length > 0) filters[filter.name] = items;
		else if (value === '') delete filters[filter.name];
		else if (value === null || filter.type === 'date' || !isOption(value)) continue;
		else if (filter.type === 'ternary') {
			if (value !== 'true' && value !== 'false') continue;
			filters[filter.name] = value === 'true';
		} else filters[filter.name] = value;
		isFiltered = true;
	}
	if (isFiltered) address.filters = filters;
	return address;
}
