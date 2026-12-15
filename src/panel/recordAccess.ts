import type { Panel } from '../Panel';
import type { Resource } from '../Resource';
import type { RegisteredResource } from './types';
import type { AuthUser } from '../auth/types';
import type { DataOperation } from './PanelHooks';

/** How many records are loaded at once when several ids are checked. */
const LOAD_CONCURRENCY = 20;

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
	if (!panel.hooks.formSchemaFilter) return;
	const schema = await panel.hooks.formSchemaFilter(
		instance.getFormSchema(),
		registered.resourceClass.getSlug(),
		user,
	);
	instance.setFormSchema(schema);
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
}

/**
 * Check, for an operation that changes records (update, delete, an action), which
 * of the requested ids the user may act on. Each id goes through the resource's
 * `findById` (its `beforeFindById`/`afterFindById` hooks, where an app scopes
 * records, so an id the user cannot open counts as missing) and then through the
 * panel's `dataFilter` hook for `operation`.
 */
export async function authorizeRecordIds(
	panel: Panel,
	registered: RegisteredResource,
	instance: Resource,
	ids: unknown[],
	operation: DataOperation,
	user: AuthUser | undefined,
): Promise<AuthorizedIds> {
	const unique = [...new Set(ids.filter(id => id !== null && id !== undefined && id !== '').map(id => String(id)))];
	const found: Array<{ id: string; record: any }> = [];

	for (let i = 0; i < unique.length; i += LOAD_CONCURRENCY) {
		const chunk = unique.slice(i, i + LOAD_CONCURRENCY);
		const records = await Promise.all(
			chunk.map(async id => {
				try {
					return await instance.findById(id);
				} catch {
					return null;
				}
			}),
		);
		records.forEach((record, index) => {
			if (record) found.push({ id: chunk[index], record });
		});
	}

	if (!panel.hooks.dataFilter || found.length === 0) {
		return { ids: found.map(f => f.id), denied: false };
	}

	const kept = await panel.hooks.dataFilter(
		found.map(f => f.record),
		registered.resourceClass.getSlug(),
		operation,
		user,
	);
	// The hook may return new objects (fields removed): any record it drops refuses the
	// whole operation, rather than guessing which one it was.
	if (kept.length < found.length) {
		return { ids: [], denied: true };
	}
	return { ids: found.map(f => f.id), denied: false };
}
