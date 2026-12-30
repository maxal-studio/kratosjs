import type { TableBuilder } from '../tablebuilder/table/TableBuilder';
import type { Panel } from '../Panel';
import { BadRequestError } from '../http/HttpError';
import { t } from '../i18n/serverT';
import { hiddenFields } from './visibleTable';
import { hiddenColumns } from '../validators/TableValidator';
import { linkFields } from './cellLinks';
import type { RegisteredResource } from './types';
import type { SerializedTable } from '../tablebuilder/types';
import { ValidationError, type QueryResult, type SearchMode } from '../resource/types';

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

/** An empty client value: no value, an empty string or an empty list. */
const isEmptyValue = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

/** Operators that need no value. */
const VALUELESS_OPERATORS = new Set(['isNull', 'is_null', 'isNotNull', 'is_not_null']);

/**
 * A client filter value with its empty parts removed (`undefined` when nothing is left):
 * `''` and `null` are "no filter", empty strings leave a list (and an empty list is "no
 * filter"), and the empty end of a `{ from, to }` range is left out. The hooks then never
 * see a client's empty value, and the adapter can apply every value it gets.
 */
function normalizeFilterValue(value: unknown): unknown {
	if (value === undefined || value === null || value === '') return undefined;
	if (Array.isArray(value)) {
		const items = value.filter(item => item !== '' && item !== undefined);
		return items.length > 0 ? items : undefined;
	}
	if (value && typeof value === 'object' && !(value instanceof Date)) {
		const keys = Object.keys(value as object);
		if (keys.length > 0 && keys.every(k => k === 'from' || k === 'to')) {
			const range: Record<string, unknown> = {};
			for (const key of keys) {
				const end = (value as Record<string, unknown>)[key];
				if (end !== undefined && end !== null && end !== '') range[key] = end;
			}
			return Object.keys(range).length > 0 ? range : undefined;
		}
	}
	return value;
}

/**
 * Every rule (and nested group rule) must use one of the filter's own constraints. Returns
 * the rules without the client's empty ones (no value for an operator that needs one, empty
 * groups), so the adapter applies every rule it gets.
 */
function checkRules(name: string, rules: unknown, fields: Set<string>, depth = 0): any[] {
	if (!Array.isArray(rules) || depth > 5) refuse(name);
	const kept: any[] = [];
	for (const rule of rules as any[]) {
		if (!rule || typeof rule !== 'object') refuse(name);
		if (rule.type === 'or') {
			const groups = rule.data?.groups;
			if (!Array.isArray(groups)) refuse(name);
			const keptGroups = groups
				.map((group: any) => ({ ...group, rules: checkRules(name, group?.rules, fields, depth + 1) }))
				.filter((group: any) => group.rules.length > 0);
			if (keptGroups.length > 0) kept.push({ ...rule, data: { ...rule.data, groups: keptGroups } });
			continue;
		}
		const settings = rule.data?.settings;
		const field = settings?.field ?? rule.type;
		if (typeof field !== 'string' || !fields.has(field)) refuse(name);
		const value = settings?.value;
		if (!(value === null || value === undefined || isScalar(value))) {
			if (!Array.isArray(value) || !value.every(v => v === null || isScalar(v))) refuse(name);
		}
		if (isEmptyValue(value) && !VALUELESS_OPERATORS.has(rule.data?.operator)) continue;
		kept.push(rule);
	}
	return kept;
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
 *   that filter's constraints. `__activeTab` (what 5.5 and older pages send) only when it
 *   equals the rules of one of the table's own tabs.
 * - `tab`: the key of the open tab, whose rules the server applies.
 * - `sort`: only a sortable column or the default one (else {@link sortOf} the table applies).
 * - `page` from 1; `perPage` from 1 up to the largest page size the table offers
 *   (100 by default); `search` text up to 200 characters.
 * - Empty values are removed (Gamnoid #40): `''`, `null`, empty lists, the empty end of a
 *   range and rules without a value never reach the resource's hooks, so a hook can tell
 *   "the client sent nothing" (`undefined`) from its own values, which the adapter then
 *   applies strictly (an empty list matches nothing).
 *
 * An unknown filter or a value with operators answers 400. Pass the table schema
 * the user sees (`visibleTable`), so hidden columns cannot be used.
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
		for (const [name, sent] of Object.entries(input.filters as Record<string, unknown>)) {
			// The client's empty values are removed here, before any hook sees the filters
			const value = normalizeFilterValue(sent);
			if (value === undefined) continue;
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
				// (a page sends its tab's rules too, for a server before 5.6 beside this one)
				if (typeof input.tab === 'string' && input.tab !== '') continue;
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
			const kept = checkRules(name, rules, fields);
			if (kept.length > 0) builders[name] = kept;
		}
		if (Object.keys(builders).length > 0) out.queryBuilders = builders;
	}

	// The open tab, by its key: its rules are the table's of now (they may hold today's date)
	if (typeof input.tab === 'string' && input.tab !== '') {
		const tab = (table.tabs ?? []).find(({ key }) => key === input.tab);
		if (!tab) throw new BadRequestError(t('core:list.tab_unknown'), { code: 'tab_unknown' });
		const builders = { ...out.queryBuilders };
		if (tab.queryBuilder?.length) builders.__activeTab = tab.queryBuilder;
		out.queryBuilders = Object.keys(builders).length > 0 ? builders : undefined;
	}

	return out;
}

/** The sort a list request asked for, else the table's own `defaultSort()`. */
export function sortOf(
	query: ClientListQuery,
	table: SerializedTable,
): Pick<ClientListQuery, 'sort' | 'sortDirection'> {
	if (query.sort) return { sort: query.sort, sortDirection: query.sortDirection };
	return { sort: table.defaultSort?.column, sortDirection: table.defaultSort?.direction };
}

/** The rules of a list request with the table's own (`queryBuilder()`), which always apply. */
export function withOwnRules(asked: Record<string, any[]> | undefined, tableSchema: any): Record<string, any[]> {
	const own = tableSchema?.queryBuilder;
	return { ...asked, ...(Array.isArray(own) && own.length > 0 ? { __alwaysApplied: own } : {}) };
}

/**
 * The record fields a table's list reads: its columns and `extraFields` (what its answer keeps)
 * and the fields its columns' formatters (`needs()`) and links (`idField`) read, which are not sent.
 */
export function listedFields(tableSchema: any, table: TableBuilder): string[] {
	return [
		...(tableSchema.columns ?? []).map((column: any) => column?.name),
		...((tableSchema.extraFields as string[] | undefined) ?? []),
		...table.getColumns().flatMap((column: any) => column.getNeeds?.() ?? []),
		...linkFields(table),
	].filter((name): name is string => typeof name === 'string' && name !== '');
}

/**
 * How the search matches each searchable field of a table (`searchable({ mode })`): every
 * field of a column that is not `'contains'` (the default), keyed by field (`searchUsing`
 * fields take their column's mode). Undefined when every field is `'contains'`.
 */
export function searchModesOf(tableSchema: any): Record<string, SearchMode> | undefined {
	const modes: Record<string, SearchMode> = {};
	for (const column of (tableSchema?.columns ?? []) as any[]) {
		if (column?.searchable !== true || !column.searchMode || column.searchMode === 'contains') continue;
		const fields: string[] =
			Array.isArray(column.searchColumns) && column.searchColumns.length > 0
				? column.searchColumns
				: [column.name];
		for (const field of fields) modes[field] = column.searchMode;
	}
	return Object.keys(modes).length > 0 ? modes : undefined;
}

/**
 * Whether a list query of a `requireSearch()` table may read: a search is given, or the rows
 * are asked for by key (`filters: { id: [...] }`, how a relation select loads the records it
 * shows), which is narrower than any search.
 */
export function searchGiven(query: { search?: string; filters?: Record<string, unknown> }): boolean {
	if (typeof query.search === 'string' && query.search.trim() !== '') return true;
	return [...KEY_FILTERS].some(key => query.filters?.[key] !== undefined);
}

/**
 * The answer of a list whose table requires a search (`requireSearch()`) while none is given:
 * no rows, nothing read.
 */
export function needsSearchAnswer(perPage = 10): QueryResult {
	return {
		data: [],
		pagination: { page: 1, limit: perPage, total: 0, pages: 0, hasNext: false, hasPrev: false },
		needsSearch: true,
	};
}

/** The searchable fields of a table's columns (`searchUsing` columns, else the name). */
function searchFieldsOf(schema: any): string[] {
	const fields: string[] = [];
	for (const col of (schema?.columns ?? []) as any[]) {
		if (col.searchable !== true) continue;
		if (Array.isArray(col.searchColumns) && col.searchColumns.length > 0) fields.push(...col.searchColumns);
		else fields.push(col.name);
	}
	return [...new Set(fields)];
}

/**
 * Where and how a list's search looks: `searchFields` without the fields of columns this
 * user's table hides and without masked fields (left out when nothing is taken away: the
 * adapter's own searchable fields apply), and the columns' `searchModes`.
 */
export function listSearch(
	panel: Panel,
	registered: RegisteredResource,
	tableSchema: any,
	visibleSchema: any,
): { searchFields?: string[]; searchModes?: Record<string, SearchMode> } {
	const own = searchFieldsOf(tableSchema);
	const base = own.length > 0 ? own : panel.getDefaultSearchableFields();
	const hidden =
		hiddenColumns(tableSchema, visibleSchema).length > 0
			? hiddenFields(panel, registered, tableSchema, visibleSchema)
			: undefined;
	const fields = hidden ? base.filter(field => !hidden.has(field)) : base;
	const search = panel.masking.search(registered, fields, searchModesOf(tableSchema));
	return fields.length < base.length ? { searchFields: fields, ...search } : search;
}
