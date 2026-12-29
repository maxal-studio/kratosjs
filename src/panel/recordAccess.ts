import type { Panel } from '../Panel';
import type { Resource } from '../Resource';
import type { RegisteredResource } from './types';
import type { AuthUser } from '../auth/types';
import type { DataFilterDetails, DataOperation } from './PanelHooks';
import { hasPerRequestOptions, resolveFormOptions } from '../formbuilder/perRequestOptions';
import { collectFieldNames } from '../utils/formSchemaTraversal';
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
): Promise<void> {
	let schema = instance.getFormSchema();
	// Selects whose options are resolved per request (`options(async …)`) validate
	// against this request's options
	if (hasPerRequestOptions(schema)) {
		schema =
			(await resolveFormOptions(panel.resourceForm(registered), schema, {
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
 * The names of the fields a user sees of a resource: the columns of their table and the fields
 * of their form, after the panel's schema filter hooks.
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
	const { formSchemaFilter, tableSchemaFilter } = panel.hooks;
	let table: any = instance.getTableSchema();
	if (tableSchemaFilter) table = await tableSchemaFilter({ ...table }, slug, user);
	let form: any = instance.getFormSchema();
	if (formSchemaFilter) form = await formSchemaFilter(form, slug, user);

	const names: string[] = [];
	for (const component of form?.components ?? []) collectFieldNames(component, names);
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
