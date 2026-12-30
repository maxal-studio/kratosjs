import { getLogger } from '../http/logger';
import type { SerializedRelation } from '../resource/types';
import type { RegisteredResource } from './types';

/** Relations already reported, by the parent's resource class: a typo is told once. */
const reported = new WeakMap<object, Set<string>>();

/**
 * The value the related records hold in a relation's `foreignKey` for this parent: its
 * `localKey`, as stored (a hook may have changed the record, and a hidden or lazy property is
 * not in it). `undefined` when the parent's own id is that value: the `localKey` is its primary
 * key, or no property at all. `null`: this parent has none, so it has no related records either.
 * @param parentRecord - The parent, as the user may read it
 */
export async function relationKeyValue(
	parent: RegisteredResource,
	parentRecord: Record<string, any>,
	parentId: string,
	relation: SerializedRelation,
): Promise<unknown> {
	const { localKey } = relation;
	const { adapter } = parent;
	if (!localKey || adapter.isPrimaryKey(localKey)) return undefined;
	const value = (await adapter.readProperty(parentId, localKey)) ?? parentRecord[localKey];
	if (value !== undefined && value !== null) return value;
	if (value === null || adapter.hasProperty(localKey)) return null;

	const told = reported.get(parent.resourceClass) ?? new Set();
	reported.set(parent.resourceClass, told);
	if (!told.has(relation.name)) {
		told.add(relation.name);
		getLogger().warn(
			`Resource "${parent.resourceClass.getSlug()}": the relation "${relation.name}" has the localKey "${localKey}", ` +
				`which its records do not have. The record's id is used.`,
		);
	}
	return undefined;
}
