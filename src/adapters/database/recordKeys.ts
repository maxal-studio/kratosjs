import type { EntityMetadata, EntityProperty } from '@mikro-orm/core';

/**
 * The key of a record whose primary key has several parts, as one text: the parts joined with
 * `~`. A `~` inside a part is written `!t`, a `!` is `!!`, so two keys never share a text, and
 * the text needs no escaping in an address.
 */
export function joinKeyParts(parts: unknown[]): string | undefined {
	const texts: string[] = [];
	for (const part of parts) {
		if (part === undefined || part === null || part === '') return undefined;
		const text = part instanceof Date ? part.toISOString() : String(part);
		texts.push(text.replace(/!/g, '!!').replace(/~/g, '!t'));
	}
	return texts.join('~');
}

/** The parts of a key made by {@link joinKeyParts}; undefined for text it cannot have made. */
export function splitKeyParts(key: unknown, count: number): string[] | undefined {
	if (typeof key !== 'string') return undefined;
	const parts = key.split('~');
	if (parts.length !== count || parts.some(part => part === '' || !/^(?:[^!]|!!|!t)+$/.test(part))) return undefined;
	return parts.map(part => part.replace(/!(!|t)/g, (_, mark: string) => (mark === 't' ? '~' : '!')));
}

/** One value of a primary key: the property that holds it, and the way there. */
export interface KeyPart {
	path: string[];
	prop: EntityProperty;
}

/** The values that make up an entity's key; a relation to a record with several counts them all. */
export function keyPartsOf(meta: EntityMetadata): KeyPart[] {
	return (meta.primaryKeys as string[]).flatMap(name => {
		const prop = (meta.properties as any)[name] as EntityProperty;
		const target = prop.targetMeta ? keyPartsOf(prop.targetMeta) : [];
		if (target.length < 2) return [{ path: [name], prop }];
		return target.map(part => ({ path: [name, ...part.path], prop: part.prop }));
	});
}

/** The value of one key part in a loaded record. */
export function readKeyPart(record: any, { path, prop }: KeyPart): unknown {
	const value = path.reduce((at, name) => at?.[name], record);
	const target = prop.targetMeta;
	if (!target || value === null || typeof value !== 'object') return value;
	const [part] = keyPartsOf(target);
	return readKeyPart(value, part) ?? value.id ?? value._id;
}

/** The values of a key as the ORM takes a reference: in order, those of a nested key in a list of their own. */
export function keyTuple(meta: EntityMetadata, values: unknown[]): unknown[] {
	const rest = [...values];
	const tupleOf = (of: EntityMetadata): unknown[] =>
		(of.primaryKeys as string[]).map(name => {
			const target = (of.properties as any)[name].targetMeta as EntityMetadata | undefined;
			return target && keyPartsOf(target).length > 1 ? tupleOf(target) : rest.shift();
		});
	return tupleOf(meta);
}
