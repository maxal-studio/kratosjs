import type { SerializedTable } from '../tablebuilder/types';
import { ValidationError } from '../resource/types';

/** The most rows one list page may ask for, unless the table offers a larger page size. */
export const DEFAULT_MAX_PER_PAGE = 100;
/** The longest search text accepted. */
const MAX_SEARCH_LENGTH = 200;
/** Primary-key names a client may filter by (to load records by id). */
const KEY_FILTERS = new Set(['id', '_id']);

/** The list parameters a client may send, after checking them against the table. */
export interface ClientListQuery {
	page?: number;
	perPage?: number;
	search?: string;
	sort?: string;
	sortDirection?: 'asc' | 'desc';
	filters?: Record<string, any>;
	queryBuilders?: Record<string, any[]>;
}

type Scalar = string | number | boolean;
const isScalar = (v: unknown): v is Scalar => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';

function refuse(field: string): never {
	throw new ValidationError({
		message: `Invalid list query: "${field}"`,
		field,
		rule: 'list_query',
		messageKey: 'validation.invalid',
		params: { label: field },
	});
}

/** No key anywhere in `value` may start with `$` (a query operator). */
function hasOperatorKeys(value: unknown, depth = 0): boolean {
	if (depth > 5) return true;
	if (Array.isArray(value)) return value.some(v => hasOperatorKeys(v, depth + 1));
	if (value && typeof value === 'object') {
		return Object.entries(value).some(([k, v]) => k.startsWith('$') || hasOperatorKeys(v, depth + 1));
	}
	return false;
}

/** A filter value: a scalar, a list of scalars, or a `{ from, to }` range of scalars. */
function checkFilterValue(name: string, value: unknown, custom: boolean): void {
	if (value === null || value === undefined || isScalar(value)) return;
	if (Array.isArray(value)) {
		if (!value.every(v => v === null || isScalar(v))) refuse(name);
		return;
	}
	if (typeof value === 'object') {
		const keys = Object.keys(value as object);
		if (keys.length > 0 && keys.every(k => k === 'from' || k === 'to')) {
			const range = value as { from?: unknown; to?: unknown };
			if ((range.from == null || isScalar(range.from)) && (range.to == null || isScalar(range.to))) return;
		}
		// A custom filter may send a structured value for the app's own hooks, without operators
		if (custom && !hasOperatorKeys(value)) return;
	}
	refuse(name);
}

/** Every rule (and nested group rule) must use one of the filter's own constraints. */
function checkRules(name: string, rules: unknown, fields: Set<string>, depth = 0): any[] {
	if (!Array.isArray(rules) || depth > 5) refuse(name);
	for (const rule of rules as any[]) {
		if (!rule || typeof rule !== 'object') refuse(name);
		if (rule.type === 'or') {
			const groups = rule.data?.groups;
			if (!Array.isArray(groups)) refuse(name);
			for (const group of groups) checkRules(name, group?.rules, fields, depth + 1);
			continue;
		}
		const settings = rule.data?.settings;
		const field = settings?.field ?? rule.type;
		if (typeof field !== 'string' || !fields.has(field)) refuse(name);
		const value = settings?.value;
		if (!(value === null || value === undefined || isScalar(value))) {
			if (!Array.isArray(value) || !value.every(v => v === null || isScalar(v))) refuse(name);
		}
	}
	return rules as any[];
}

/**
 * Check the list parameters a client sent against the table it lists, so a client
 * can only filter, sort and search the way the table offers:
 *
 * - `filters`: only the table's declared filters (and the primary key, to load
 *   records by id), with plain values: no query operators, no other columns, no
 *   relation paths the table does not declare. A custom filter may send a
 *   structured value, still without operators.
 * - `queryBuilders`: only the table's query-builder filters, each rule on one of
 *   that filter's constraints; the active tab's rules only when they are one of the
 *   table's own tabs (the table's copy is used).
 * - `sort`: only a sortable column (else the table's default sort applies).
 * - `page` from 1; `perPage` from 1 up to the largest page size the table offers
 *   (100 by default); `search` text up to 200 characters.
 *
 * An unknown filter or a value with operators answers 400. Pass the table schema
 * the user sees (after `tableSchemaFilter`), so hidden columns cannot be used.
 */
export function sanitizeListQuery(table: SerializedTable, body: Record<string, any> | undefined): ClientListQuery {
	const input = body ?? {};
	const out: ClientListQuery = {};

	// Paging
	const page = Number.parseInt(String(input.page ?? ''), 10);
	if (Number.isFinite(page) && page >= 1) out.page = page;
	const perPage = Number.parseInt(String(input.perPage ?? ''), 10);
	if (Number.isFinite(perPage)) {
		const offered = [
			...(table.recordsPerPageOptions ?? []),
			...(table.paginationPageOptions ?? []),
			table.recordsPerPage ?? 0,
		].filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
		const max = Math.max(DEFAULT_MAX_PER_PAGE, ...offered);
		out.perPage = Math.min(Math.max(perPage, 1), max);
	}

	// Search
	if (typeof input.search === 'string' && input.search.trim() !== '') {
		out.search = input.search.slice(0, MAX_SEARCH_LENGTH);
	}

	// Sort: a sortable column only
	if (typeof input.sort === 'string' && input.sort !== '') {
		const sortable = new Set(
			(table.columns ?? []).filter(c => (c as any).sortable).map(c => (c as any).sortColumn ?? c.name),
		);
		for (const c of table.columns ?? []) if ((c as any).sortable) sortable.add(c.name);
		if (table.defaultSort?.column) sortable.add(table.defaultSort.column);
		if (sortable.has(input.sort)) {
			out.sort = input.sort;
			out.sortDirection = input.sortDirection === 'desc' ? 'desc' : 'asc';
		}
	}

	const declared = (table.filters ?? []) as any[];

	// Filters
	if (input.filters !== undefined && input.filters !== null) {
		if (typeof input.filters !== 'object' || Array.isArray(input.filters)) refuse('filters');
		const filters: Record<string, any> = {};
		for (const [name, value] of Object.entries(input.filters as Record<string, unknown>)) {
			if (value === undefined || value === null || value === '') continue;
			const definition = declared.find(f => f?.name === name && f?.type !== 'queryBuilder');
			if (!definition && !KEY_FILTERS.has(name)) refuse(name);
			checkFilterValue(name, value, definition?.type === 'custom' || definition?.component !== undefined);
			filters[name] = value;
		}
		if (Object.keys(filters).length > 0) out.filters = filters;
	}

	// Query builders and the active tab
	if (input.queryBuilders !== undefined && input.queryBuilders !== null) {
		if (typeof input.queryBuilders !== 'object' || Array.isArray(input.queryBuilders)) refuse('queryBuilders');
		const builders: Record<string, any[]> = {};
		for (const [name, rules] of Object.entries(input.queryBuilders as Record<string, unknown>)) {
			if (name === '__alwaysApplied') continue; // the server adds the table's own
			if (name === '__activeTab') {
				const sent = JSON.stringify(rules);
				const tab = (table.tabs ?? []).find(t => JSON.stringify(t.queryBuilder) === sent);
				if (!tab) refuse('tab');
				if (tab.queryBuilder?.length) builders.__activeTab = tab.queryBuilder;
				continue;
			}
			const definition = declared.find(f => f?.name === name && f?.type === 'queryBuilder');
			if (!definition) refuse(name);
			const fields = new Set<string>((definition.constraints ?? []).map((c: any) => c?.name).filter(Boolean));
			if (Array.isArray(rules) && rules.length === 0) continue;
			builders[name] = checkRules(name, rules, fields);
		}
		if (Object.keys(builders).length > 0) out.queryBuilders = builders;
	}

	return out;
}

/** The record fields a table's list answer keeps: its columns and `extraFields`. */
export function listedFields(tableSchema: any): string[] {
	return [
		...(tableSchema.columns ?? []).map((column: any) => column?.name),
		...((tableSchema.extraFields as string[] | undefined) ?? []),
	].filter((name): name is string => typeof name === 'string' && name !== '');
}
