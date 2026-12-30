import type { Panel } from '../Panel';
import type { Resource } from '../Resource';
import type { RegisteredResource } from './types';
import type { AuthUser } from '../auth/types';
import type { DataFilterDetails, DataOperation } from './PanelHooks';
import type { FormBuilder } from '../formbuilder';
import type { SerializedTable } from '../tablebuilder/types';
import { hasPerRequestOptions, resolveFormOptions } from '../formbuilder/perRequestOptions';
import { collectFieldNames } from '../utils/formSchemaTraversal';
import { hiddenColumns } from '../validators/TableValidator';
import { fieldPathsOf, withoutRelatedFields } from './fieldPaths';
import { getRequestContext } from '../RequestContextStorage';

/**
 * Give the resource instance the form the user is allowed to see: the panel's
 * `formSchemaFilter` hook (e.g. the permissions plugin) may remove fields or mark
 * them read-only. Writes validate against this form, so a field the user cannot
 * see or edit cannot be set, and responses leave out fields the user cannot see.
 */
export async function applyUserFormSchema(
	panel: Panel,
	registered: RegisteredResource,
	instance: Resource,
	user: AuthUser | undefined,
	/** The fields of the record's page instead, when the resource has a `view()` */
	builder?: FormBuilder,
): Promise<void> {
	let schema = builder?.toJSON() ?? instance.getFormSchema();
	// Selects whose options are resolved per request (`options(async …)`) validate
	// against this request's options
	if (hasPerRequestOptions(schema)) {
		schema =
			(await resolveFormOptions(builder ?? panel.resourceForm(registered), schema, {
				user,
				em: getRequestContext()?.em,
			})) ?? schema;
	}
	if (panel.hooks.formSchemaFilter) {
		schema = await panel.hooks.formSchemaFilter(schema, registered.resourceClass.getSlug(), user);
	}
	if (schema !== instance.getFormSchema()) instance.setFormSchema(schema);
}

/**
 * The part of a user's table that a record's page shows when the resource has no form: its
 * columns without the hidden ones and the row number. A relation the table loads (`populate()`)
 * is not sent whole: only what the columns show of it.
 */
export function recordColumns(visibleTable: SerializedTable): SerializedTable {
	const columns = (visibleTable?.columns ?? []).filter(column => !column?.hidden && !column?.rowIndex);
	const loaded = new Set((visibleTable?.populate ?? []).map((relation: any) => relation?.path ?? relation));
	const extraFields = visibleTable?.extraFields?.filter(name => !loaded.has(name));
	return { ...visibleTable, columns, extraFields };
}

/** A row without some of its fields. */
export function withoutFields(row: any, fields: string[]): any {
	if (!row || typeof row !== 'object' || !fields.some(field => field in row)) return row;
	const copy = { ...row };
	for (const field of fields) delete copy[field];
	return copy;
}

/** The table after the panel's `tableSchemaFilter`, without the columns the hook marked `hidden`. */
export async function filteredTable(
	panel: Panel,
	registered: RegisteredResource,
	table: SerializedTable,
	user: AuthUser | undefined,
): Promise<SerializedTable> {
	const { tableSchemaFilter } = panel.hooks;
	if (!tableSchemaFilter || !table) return table && { ...table };
	// (copies: a hook may change the columns it is given)
	const columns = (table.columns ?? []).map(column => ({ ...column }));
	const visible: SerializedTable = await tableSchemaFilter(
		{ ...table, columns },
		registered.resourceClass.getSlug(),
		user,
	);
	if (!visible?.columns) return visible;
	const unseen = new Set(hiddenColumns(table, visible));
	return { ...visible, columns: visible.columns.filter(column => !unseen.has(column?.name)) };
}

/**
 * The fields of a resource's table, form and record page that the panel's schema filter hooks
 * leave in none of them for this user.
 */
export async function fieldsHiddenFrom(
	panel: Panel,
	registered: RegisteredResource,
	user: AuthUser | undefined,
): Promise<string[]> {
	return (await fieldsFor(panel, registered, user)).hidden;
}

/** The same fields, and those the user sees somewhere. */
async function fieldsFor(
	panel: Panel,
	registered: RegisteredResource,
	user: AuthUser | undefined,
): Promise<{ hidden: string[]; shown: string[] }> {
	if (!panel.hooks.tableSchemaFilter && !panel.hooks.formSchemaFilter) return { hidden: [], shown: [] };
	const instance = panel.createResourceInstance(registered);
	const names = (instance.getTableSchema()?.columns ?? []).map(column => column.name);
	for (const form of [instance.getFormSchema(), panel.resourceView(registered)?.toJSON()]) {
		for (const component of form?.components ?? []) collectFieldNames(component, names);
	}
	const shown = await fieldsShownTo(panel, registered, instance, user);
	return { hidden: [...new Set(names)].filter(name => name && !shown.has(name)), shown: [...shown] };
}

/**
 * The title of a record for this user: from the whole row, without the fields they see nowhere.
 */
export async function recordTitleFor(
	panel: Panel,
	registered: RegisteredResource,
	record: any,
	user: AuthUser | undefined,
): Promise<string | undefined> {
	if (!record || !registered.resourceClass.computeRecordTitle) return undefined;
	const { hidden, shown } = await fieldsFor(panel, registered, user);
	const clean = withoutRelatedFields(fieldPathsOf(panel, registered), hidden, shown);
	return registered.resourceClass.computeRecordTitle(clean(withoutFields(record, hidden)));
}

/**
 * The names of the fields a user sees of a resource: the columns of their table and the fields
 * of their form and of the record's page (`view()`), after the panel's schema filter hooks.
 */
export async function fieldsShownTo(
	panel: Panel,
	registered: RegisteredResource,
	instance: Resource,
	user: AuthUser | undefined,
	/** Also what the table's rows carry without a column (`extraFields()`). */
	{ extraFields = false }: { extraFields?: boolean } = {},
): Promise<Set<string>> {
	const slug = registered.resourceClass.getSlug();
	const { formSchemaFilter } = panel.hooks;
	const table: any = await filteredTable(panel, registered, instance.getTableSchema(), user);
	const names: string[] = [];
	for (const schema of [instance.getFormSchema(), panel.resourceView(registered)?.toJSON()]) {
		const form = schema && formSchemaFilter ? await formSchemaFilter(schema, slug, user) : schema;
		for (const component of form?.components ?? []) collectFieldNames(component, names);
	}
	for (const column of table?.columns ?? []) if (column?.name) names.push(column.name);
	if (extraFields) names.push(...(table?.extraFields ?? []));
	return new Set(names);
}

/**
 * Run one record through the panel's `dataFilter` hook for an operation.
 * Returns the (possibly reduced) record, or `null` when the hook removes it.
 */
export async function filterRecordFor(
	panel: Panel,
	registered: RegisteredResource,
	record: any,
	operation: DataOperation,
	user: AuthUser | undefined,
): Promise<any | null> {
	if (!panel.hooks.dataFilter || record == null) return record;
	const [filtered] = await panel.hooks.dataFilter([record], registered.resourceClass.getSlug(), operation, user);
	return filtered ?? null;
}

export interface AuthorizedIds {
	/** Ids the user may act on: the resource's find hooks return them and `dataFilter` keeps them. */
	ids: string[];
	/** True when a record exists for the user but `dataFilter` refuses this operation on it. */
	denied: boolean;
	/**
	 * The stored rows of `ids`, in that order, when they were loaded whole (a resource
	 * without find hooks: one query). Undefined otherwise: load them with `adapter.findByIds`.
	 */
	rows?: any[];
}

/**
 * Check, for an operation on chosen records (update, delete, an action),
 * which of the requested ids the user may act on. The ids load like `findById` loads
 * them (a resource's `beforeFindById`/`afterFindById` hooks, where an app scopes records,
 * see each id, so an id the user cannot open counts as missing; without such hooks all
 * ids load in one query) and then go through the panel's `dataFilter` hook for `operation`.
 */
export async function authorizeRecordIds(
	panel: Panel,
	registered: RegisteredResource,
	instance: Resource,
	ids: unknown[],
	operation: DataOperation,
	user: AuthUser | undefined,
	details?: DataFilterDetails,
): Promise<AuthorizedIds> {
	const unique = [...new Set(ids.filter(id => id !== null && id !== undefined && id !== '').map(id => String(id)))];
	const { records, fullRecords } = await instance.findManyById(unique);
	const found = unique.filter(id => records.has(id)).map(id => ({ id, record: records.get(id) }));
	const rows = fullRecords ? found.map(f => fullRecords.get(f.id)) : undefined;

	if (!panel.hooks.dataFilter || found.length === 0) {
		return { ids: found.map(f => f.id), denied: false, rows };
	}

	const kept = await panel.hooks.dataFilter(
		found.map(f => f.record),
		registered.resourceClass.getSlug(),
		operation,
		user,
		details,
	);
	// The hook may return new objects (fields removed): any record it drops refuses the
	// whole operation, rather than guessing which one it was.
	if (kept.length < found.length) {
		return { ids: [], denied: true };
	}
	return { ids: found.map(f => f.id), denied: false, rows };
}
