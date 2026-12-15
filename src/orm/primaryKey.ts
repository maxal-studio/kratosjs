import type { EntityManager } from '@mikro-orm/core';

const NUMERIC_TYPES = ['number', 'integer', 'int', 'smallint', 'tinyint', 'mediumint', 'float', 'double', 'decimal'];

/**
 * Build `{ <primary key>: value }` to find a record by an id taken from a token, a URL or
 * a form (always a string there). The id becomes a number only when the entity's primary
 * key is numeric; UUID, string and custom-typed keys (e.g. a BINARY(16) UUID type) get the
 * string unchanged, and MongoDB entities are queried by their serialized `id`.
 *
 * @example
 * ```ts
 * const user = await em.findOne(User, primaryKeyWhere(em, User, req.authUser!.id));
 * ```
 */
export function primaryKeyWhere(em: EntityManager, entity: unknown, id: string | number): Record<string, unknown> {
	const meta: any = em.getMetadata().find(entity as any);
	const pk: string = meta?.primaryKeys?.[0] ?? 'id';
	if (pk === '_id' && meta?.serializedPrimaryKey) {
		return { [meta.serializedPrimaryKey]: String(id) };
	}
	if (typeof id === 'number') return { [pk]: id };
	const prop: any = meta?.properties?.[pk];
	const type = String(prop?.runtimeType ?? prop?.type ?? '').toLowerCase();
	// bigint keys stay strings: a JS number would lose precision
	const numeric = NUMERIC_TYPES.includes(type);
	return { [pk]: numeric && /^-?\d+$/.test(id) ? Number(id) : id };
}
