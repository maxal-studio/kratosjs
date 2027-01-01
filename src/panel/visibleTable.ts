import type { Panel } from '../Panel';
import type { Resource } from '../Resource';
import type { AuthUser } from '../auth/types';
import type { SerializedTable } from '../tablebuilder/types';
import type { RegisteredResource } from './types';
import { TableBuilder } from '../tablebuilder/table/TableBuilder';
import { formatValidationMessage } from '../validation/messages';
import { hiddenColumns } from '../validators/TableValidator';
import { ValidationError } from '../resource/types';
import { collectFieldNames } from '../utils/formSchemaTraversal';
import { fieldPathsOf, isWithin, withoutRelatedFields } from './fieldPaths';
import { fieldsHiddenFrom, filteredTable } from './recordAccess';

const isRelated = (a: string, b: string) => a === b || isWithin(a, b) || isWithin(b, a);

interface HiddenFields {
	/** Whether a field that the app names (a filter, a sort, a search) holds what a hidden column shows. */
	has(field: unknown): boolean;
	/** Whether it is a relation of which the user's table shows no column, but the full table does. */
	isUnseenRelation(field: unknown): boolean;
	/** Whether a column the user sees shows the field, a part of it, or what it is a part of. */
	isShown(field: string): boolean;
	/** The path of a field by its property names. */
	pathOf(field: string): string;
	/** Whether a filter may not look at a field inside the value the client sent for it. */
	refuses(field: string): boolean;
	/** A row without the hidden fields inside the relations it was loaded with. */
	clean<T>(row: T): T;
}

/**
 * The fields a user's table hides: of each column it leaves out, the column's own field and those
 * it sorts and searches by. A field is the same by each of its names (`payCode`, `pay_code`).
 *
 * What the app names is compared by its path: `formerTeam.name` is another value of a row than a
 * hidden `team.name`. What a client names, and what a loaded relation carries, is compared by the
 * field it ends at, as a path can lead back to the row itself (`team.staff.salary`).
 */
export function hiddenFields(
	panel: Panel,
	registered: RegisteredResource,
	table: SerializedTable,
	visible: SerializedTable,
): HiddenFields {
	const read = fieldPathsOf(panel, registered);
	const names = new Set(hiddenColumns(table, visible));
	const shown = new Set<string>();
	const shownFields = new Set<string>();
	const shownNames: string[] = [];
	for (const column of visible.columns ?? []) {
		if (!column?.name || column.hidden) continue;
		const { path, fields } = read(column.name);
		shown.add(path);
		shownNames.push(column.name);
		for (const field of fields) shownFields.add(field);
	}
	const paths = new Set<string>();
	const own = new Set<string>();
	const used = new Set<string>();
	for (const column of (table.columns ?? []) as any[]) {
		if (!names.has(column?.name)) continue;
		paths.add(read(column.name).path);
		for (const field of read(column.name).fields) own.add(field);
		for (const name of [column.sortColumn, ...(column.searchColumns ?? [])]) {
			if (typeof name !== 'string') continue;
			paths.add(read(name).path);
			for (const field of read(name).fields) if (!shownFields.has(field)) used.add(field);
		}
	}
	const isShown = (field: string) => [...shown].some(path => isRelated(read(field).path, path));
	const isIn = (names: Set<string>, name: string) =>
		names.has(name) || [...names].some(hidden => isWithin(name, hidden));
	const has = (field: unknown): boolean => {
		if (typeof field !== 'string' || paths.size === 0) return false;
		const { path } = read(field);
		// (a hidden `team` beside a shown `team.name`: the user sees which team it is)
		if (shown.has(path) || [...shown].some(name => isWithin(name, path))) return false;
		return isIn(paths, path);
	};
	const endsAt = (field: string, fields: Set<string>) =>
		!shown.has(read(field).path) && read(field).fields.some(name => isIn(fields, name));
	return {
		has,
		isShown,
		isUnseenRelation: field =>
			typeof field === 'string' &&
			[...paths].some(hidden => isWithin(hidden, read(field).path)) &&
			!isShown(field),
		pathOf: field => read(field).path,
		refuses: field =>
			paths.size > 0 &&
			!read(field).isKey &&
			(has(field) || endsAt(field, own) || endsAt(field, used) || !read(field).known),
		clean: withoutRelatedFields(read, [...names], shownNames),
	};
}

/**
 * Rows as they are sent to a user: the columns of their table (`Resource.tableColumns`), and in
 * the relations the rows were loaded with no field that a hidden column shows, whichever relation
 * brings it. `columns` is what is sent of the user's table when that is less than all of it.
 */
export function sentRows(
	panel: Panel,
	registered: RegisteredResource,
	resource: Resource,
	rows: any[],
	visible: SerializedTable,
	columns: SerializedTable = visible,
): any[] {
	const table = resource.getTableSchema();
	const hidden = table && visible ? hiddenColumns(table, visible) : [];
	const sent = resource.tableColumns(rows, columns, hidden);
	return hidden.length === 0 ? sent : sent.map(hiddenFields(panel, registered, table, visible).clean);
}

/** Whether a rule of a query builder, or one in its groups, looks at a field that `hidden` tells. */
function ruleUses(rule: any, hidden: (field: unknown) => boolean): boolean {
	if (rule?.type === 'or') {
		return (rule.data?.groups ?? []).some((group: any) =>
			(group?.rules ?? []).some((r: any) => ruleUses(r, hidden)),
		);
	}
	return hidden(rule?.data?.settings?.field ?? rule?.type);
}

/**
 * The table a user sees: the resource's table after the panel's `tableSchemaFilter`, and
 * without what would tell them the values of a field they may not see: its filters, the
 * constraints of a query builder, and its place as the default sort (the server still sorts by
 * it when no sort is asked for). That is the field of a column the hook took away (or marked
 * `hidden`, which is the same here), and a field of the form or the record's page that no filter
 * hook leaves to them.
 *
 * Every answer and every list query goes through here, never through the hook alone.
 */
export async function visibleTable(
	panel: Panel,
	registered: RegisteredResource,
	table: SerializedTable,
	user: AuthUser | undefined,
): Promise<SerializedTable> {
	const { tableSchemaFilter, formSchemaFilter } = panel.hooks;
	if (!tableSchemaFilter && !formSchemaFilter) return table;
	const filtered = await filteredTable(panel, registered, table, user);
	if (!filtered) return filtered;
	// (no search box when every column it looks in is hidden)
	const isSearched = (schema: SerializedTable) => (schema.columns ?? []).some((c: any) => c?.searchable === true);
	const visible =
		filtered.searchable && isSearched(table) && !isSearched(filtered)
			? { ...filtered, searchable: false }
			: filtered;

	const filters = (visible.filters ?? []) as any[];
	const asked = [
		visible.defaultSort?.column,
		...filters.flatMap(filter =>
			filter?.type === 'queryBuilder' ? (filter.constraints ?? []).map((c: any) => c?.name) : [filter?.name],
		),
	].filter((name): name is string => typeof name === 'string');
	const sorted = (visible.columns ?? []).some((column: any) => column?.sortable && column.sortColumn);
	if (asked.length === 0 && !sorted && !visible.grouping) return visible;

	const ofColumns = hiddenFields(panel, registered, table, visible);
	// (the form is looked at only for a field that no column tells about: filtering it costs time)
	const columns = new Set((table.columns ?? []).map(column => column?.name && ofColumns.pathOf(column.name)));
	const open = asked
		.map(ofColumns.pathOf)
		.filter(path => ofColumns.isUnseenRelation(path) || (!columns.has(path) && !ofColumns.isShown(path)));
	const form = await formFields(panel, registered, open, user);
	const inForm = form.hidden.map(ofColumns.pathOf).filter(path => !ofColumns.isShown(path));
	const hidden = (name: unknown): boolean => {
		if (typeof name !== 'string') return false;
		const path = ofColumns.pathOf(name);
		return (
			ofColumns.has(name) ||
			(ofColumns.isUnseenRelation(name) && !form.shown.some(field => ofColumns.pathOf(field) === path)) ||
			(!ofColumns.isShown(path) && inForm.some(field => path === field || isWithin(path, field)))
		);
	};

	const next = { ...visible };
	if (visible.grouping) {
		// (the table is still grouped as the app wrote it; this only tells no names)
		const metrics = (visible.grouping.metrics ?? []).filter((metric: any) =>
			[metric.name, metric.field, metric.numerator, metric.denominator].every(name => !hidden(name)),
		);
		next.grouping = { ...visible.grouping, metrics };
	}
	next.columns = (visible.columns ?? []).map((column: any) =>
		column?.sortable && column.sortColumn && ofColumns.has(column.sortColumn)
			? { ...column, sortable: false }
			: column,
	);
	if (visible.filters) {
		next.filters = filters
			.filter(filter => filter?.type === 'queryBuilder' || !hidden(filter?.name))
			.map(filter => (Array.isArray(filter?.constraints) ? withoutConstraints(filter, hidden) : filter))
			.filter(filter => filter?.type !== 'queryBuilder' || filter.constraints?.length > 0);
	}
	if (hidden(visible.defaultSort?.column)) next.defaultSort = undefined;
	return next;
}

/** A query builder without the hidden constraints, and without the default rules that use one. */
function withoutConstraints(filter: any, hidden: (field: unknown) => boolean): any {
	const constraints = filter.constraints.filter((constraint: any) => !hidden(constraint?.name));
	if (constraints.length === filter.constraints.length || !Array.isArray(filter.default)) {
		return { ...filter, constraints };
	}
	// (a whole `or` goes with one of its rules: what is left of it would mean something else)
	const rules = filter.default.filter((rule: any) => !ruleUses(rule, hidden));
	return { ...filter, constraints, default: rules.length > 0 ? rules : undefined };
}

/** The fields of the resource's form and record page, when one of the asked paths is in them. */
async function formFields(
	panel: Panel,
	registered: RegisteredResource,
	asked: string[],
	user: AuthUser | undefined,
): Promise<{ hidden: string[]; shown: string[] }> {
	const names: string[] = [];
	if (asked.length > 0) {
		for (const builder of [panel.resourceForm(registered), panel.resourceView(registered)]) {
			for (const component of builder?.toJSON().components ?? []) collectFieldNames(component, names);
		}
	}
	if (!names.some(name => asked.some(field => field === name || isWithin(field, name)))) {
		return { hidden: [], shown: [] };
	}
	const unseen = await fieldsHiddenFrom(panel, registered, user);
	return {
		hidden: names.filter(name => unseen.includes(name)),
		shown: names.filter(name => !unseen.includes(name)),
	};
}

/**
 * Refuse a filter whose structured value reaches a hidden column: a custom filter named like a
 * relation takes `{ customer: { email: … } }`, which would let a user find out the value. The key
 * may be any name of the field, and lead back to it (`{ team: { staff: { salary: … } } }`); one the
 * relation does not have is refused as well, as the database might know it.
 */
export function assertVisibleFilters(
	panel: Panel,
	registered: RegisteredResource,
	table: SerializedTable,
	visible: SerializedTable,
	filters: Record<string, unknown> | undefined,
): void {
	if (!filters || table === visible) return;
	const hidden = hiddenFields(panel, registered, table, visible);
	const visit = (path: string, value: unknown): void => {
		if (Array.isArray(value)) return value.forEach(item => visit(path, item));
		if (!value || typeof value !== 'object' || value instanceof Date) return;
		for (const [key, item] of Object.entries(value)) {
			const field = `${path}.${key}`;
			if (hidden.refuses(field)) {
				throw new ValidationError({
					message: formatValidationMessage('validation.invalid', { label: path }),
					field: path,
					rule: 'list_query',
					messageKey: 'validation.invalid',
					params: { label: path },
				});
			}
			visit(field, item);
		}
	};
	for (const [name, value] of Object.entries(filters)) visit(name, value);
}

/** What is left of a table for a user who may create records but not read them: nothing of it. */
export const emptyTable = (): SerializedTable => TableBuilder.make().toJSON() as SerializedTable;
