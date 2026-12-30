import type { EntityMetadata, EntityProperty } from '@mikro-orm/core';
import type { Panel } from '../Panel';
import type { RegisteredResource } from './types';

type Properties = Record<string, EntityProperty>;

/** Where a step of a path looks: an entity, or an object embedded in one. */
interface Place {
	meta: EntityMetadata;
	properties: Properties;
}

export interface FieldPath {
	/** The path in dots and by property names: `team->pay_code` is `team.payCode`. */
	path: string;
	/** What it ends at, whichever way it got there: `Team.payCode` (several for a polymorphic relation). */
	fields: string[];
	/** False when a relation on the way has no property of that name, so nobody knows what it reads. */
	known: boolean;
	/** Whether it ends at a related record or an embedded object, whose properties are known. */
	isRecord: boolean;
	/** Whether it ends at the `id` of a record, which rows always carry and lists load records by. */
	isKey: boolean;
}

/** Reads the paths of one resource's fields. */
export type FieldPaths = (path: string) => FieldPath;

export const isWithin = (field: string, parent: string) => field.startsWith(`${parent}.`);

/** The properties of an entity by every name (they never change after the ORM's start). */
const byName = new WeakMap<Properties, Map<string, EntityProperty>>();

/**
 * A property by any name a query takes: its own, the ORM's `serializedName` or its database column.
 * Of two on one column (`team` and `teamId`), always the same one: the relation.
 */
function propertyOf({ properties }: Place, name: string): EntityProperty | undefined {
	let names = byName.get(properties);
	if (!names) {
		names = new Map();
		const all = Object.values(properties);
		const ofColumn = new Map<string, EntityProperty>();
		for (const property of all) {
			const column = property.fieldNames?.join();
			const other = column && ofColumn.get(column);
			if (column && (!other || (!other.targetMeta && property.targetMeta))) ofColumn.set(column, property);
		}
		const oneOf = (property: EntityProperty) => ofColumn.get(property.fieldNames?.join() ?? '') ?? property;
		for (const [key, property] of Object.entries(properties)) names.set(key, oneOf(property));
		for (const property of all) {
			for (const other of [property.serializedName, ...(property.fieldNames ?? [])]) {
				if (other && !names.has(other)) names.set(other, oneOf(property));
			}
		}
		byName.set(properties, names);
	}
	return names.get(name);
}

/** A property's name within its entity: `address.street` for one of an embedded object. */
function nameIn(meta: EntityMetadata, property: EntityProperty): string {
	const parent = property.embedded && (meta.properties as Properties)[property.embedded[0]];
	return parent && parent !== property ? `${nameIn(meta, parent)}.${property.embedded![1]}` : property.name;
}

/**
 * A reader of the field paths of a resource (`salary`, `team.code`, `team->pay_code`) by the ORM's
 * metadata, so that the names one field goes by, and the ways to it, can be told to be the same.
 */
export function fieldPathsOf(panel: Panel, registered: RegisteredResource): FieldPaths {
	const find = (entity: unknown): EntityMetadata | undefined => {
		try {
			return entity
				? (panel
						.getOrm()
						.getMetadata()
						.find(entity as never) as EntityMetadata)
				: undefined;
		} catch {
			return undefined;
		}
	};
	const placeOf = (meta: EntityMetadata): Place => ({ meta, properties: meta.properties as Properties });
	const isEntity = (place: Place) => place.properties === (place.meta.properties as Properties);
	const own = find(registered.resourceClass.getEntity());

	const read = (path: string): FieldPath => {
		const parts = path.split(/->|\./).filter(Boolean);
		const plain = { fields: [] as string[], known: true, isRecord: false, isKey: false };
		if (!own) return { ...plain, path: parts.join('.') };
		const names: string[] = [];
		let fields: string[] = [];
		let isKey = false;
		let places: Place[] = [placeOf(own)];
		for (const [position, part] of parts.entries()) {
			const rest = parts.slice(position + 1);
			const isId = (part === 'id' || part === '_id') && places.some(isEntity);
			const found = places.flatMap(place => {
				const property = propertyOf(place, part);
				return property ? [{ place, property }] : [];
			});
			if (found.length === 0) {
				// (on the first step: a computed column, or a filter that only a hook of the app reads)
				const isUnread = position === 0;
				return {
					...plain,
					path: [...names, part, ...rest].join('.'),
					known: isUnread,
					isKey: isId && rest.length === 0,
				};
			}
			const [{ place: first, property: named }] = found;
			names.push(isEntity(first) ? nameIn(first.meta, named) : part);
			fields = found.map(
				({ place, property }) => `${(place.meta.root ?? place.meta).className}.${nameIn(place.meta, property)}`,
			);
			isKey = isId && found.some(({ property }) => property.primary);
			places = found.flatMap(({ place, property }): Place[] => {
				if (property.embeddedProps && Object.keys(property.embeddedProps).length > 0) {
					return [{ meta: place.meta, properties: property.embeddedProps as Properties }];
				}
				const targets = property.polymorphTargets?.length ? property.polymorphTargets : [property.targetMeta];
				return targets.flatMap(target => (target ? [placeOf(find(target.class) ?? target)] : []));
			});
			if (places.length === 0) {
				// What is inside a plain value (JSON) has no metadata: its keys are its names
				return {
					...plain,
					path: [...names, ...rest].join('.'),
					fields: fields.map(field => [field, ...rest].join('.')),
					isKey: isKey && rest.length === 0,
				};
			}
		}
		return { path: names.join('.'), fields, known: true, isRecord: true, isKey };
	};

	const seen = new Map<string, FieldPath>();
	return path => {
		const known = seen.get(path) ?? read(path);
		seen.set(path, known);
		return known;
	};
}

/**
 * A row without the hidden fields inside the records and objects it holds, whichever relation
 * brings them: the `salary` of a `manager`, the `payCode` of a `formerTeam`. The fields are those
 * the hidden names end at; a path that is `shown` stays. The row's own fields are left alone.
 */
export function withoutRelatedFields(read: FieldPaths, hidden: string[], shown: string[]): <T>(row: T) => T {
	const fields = [...new Set(hidden.flatMap(name => read(name).fields))];
	const hiddenPaths = new Set(hidden.map(name => read(name).path));
	const shownPaths = new Set(shown.map(name => read(name).path));
	const drops = (path: string) => {
		const at = read(path);
		if (at.isKey || shownPaths.has(at.path)) return false;
		return hiddenPaths.has(at.path) || at.fields.some(name => fields.some(f => name === f || isWithin(name, f)));
	};
	const without = (value: any, path: string): any => {
		if (Array.isArray(value)) return value.map(item => without(item, path));
		if (typeof value !== 'object' || value === null) return value;
		const at = read(path);
		// (a plain value is looked into only for a hidden part of it: it may hold a great many keys)
		const holds = at.fields.some(name => fields.some(field => isWithin(field, name)));
		const isListed = [...hiddenPaths].some(hiddenPath => isWithin(hiddenPath, at.path));
		if (!at.isRecord && !holds && !isListed) return value;
		if (value instanceof Date || ArrayBuffer.isView(value)) return value;
		if (typeof value.toJSON === 'function') return without(value.toJSON(), path);
		// (rows have an `_id` beside every `id`, with the same value)
		const kept = Object.entries(value).filter(
			([name]) => !drops(`${path}.${name}`) && !(name === '_id' && drops(`${path}.id`)),
		);
		return Object.fromEntries(kept.map(([name, item]) => [name, without(item, `${path}.${name}`)]));
	};
	return row => {
		if (fields.length + hiddenPaths.size === 0 || !row || typeof row !== 'object') return row;
		return Object.fromEntries(Object.entries(row).map(([name, value]) => [name, without(value, name)])) as any;
	};
}
