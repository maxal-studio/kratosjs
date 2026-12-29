import { createContext, useContext } from 'react';
import type { SerializedComponent } from '@maxal_studio/kratosjs';
import { getChildComponents, isArrayScope, isLayout } from './formTraversal';

/**
 * One row of a Repeater in an edit form. A condition or a rule in the row that names one of the
 * row's own fields reads that field; any other name is a field of the form (or row) around it.
 * The server reads them the same way (`SchemaValidator`).
 */
export interface RowScope {
	/** Where the row is in the form's values: `items.0`. */
	path: string;
	/** The fields of the row. */
	names: ReadonlySet<string>;
	/** The row around it, for a Repeater in a Repeater. */
	parent: RowScope | null;
}

export const RowScopeContext = createContext<RowScope | null>(null);

export const useRowScope = (): RowScope | null => useContext(RowScopeContext);

/** The record, or the row of one, a view shows. */
export const ViewRecordContext = createContext<Record<string, any> | null>(null);

/** The names of the fields of a row: those in its sections, groups and tabs too. */
export function rowFieldNames(template: SerializedComponent[]): Set<string> {
	const names = new Set<string>();
	const visit = (node: SerializedComponent): void => {
		if (node.name && !isLayout(node)) names.add(node.name as string);
		if (!isArrayScope(node)) getChildComponents(node).forEach(visit);
	};
	template.forEach(visit);
	return names;
}

/** The fields of a row with their place in the form's values, in its sections, groups and tabs too. */
export function rowFields(template: SerializedComponent[], path: string): SerializedComponent[] {
	return template.map(node =>
		isLayout(node)
			? ({ ...node, schema: rowFields(getChildComponents(node), path) } as SerializedComponent)
			: { ...node, name: `${path}.${node.name}` },
	);
}

/** What a row sees: its own fields over the values around it. */
export function overlayRow(outer: Record<string, any>, names: Iterable<string>, row: any): Record<string, any> {
	return { ...outer, ...Object.fromEntries([...names].map(name => [name, row?.[name]])) };
}

/** The form path of a name that a condition or rule in this row reads. */
export function scopedPath(scope: RowScope | null, name: string): string {
	const first = name.split('.')[0];
	for (let row = scope; row; row = row.parent) if (row.names.has(first)) return `${row.path}.${name}`;
	return name;
}

/** A field's own name, without the path of its row. */
export function localName(scope: RowScope | null, name: string): string {
	return scope && name.startsWith(`${scope.path}.`) ? name.slice(scope.path.length + 1) : name;
}

const valueAt = (values: any, path: string): any => path.split('.').reduce((at, key) => at?.[key], values);

/** The form's values as a row sees them: its own fields over those around it. */
export function withRowValues(values: Record<string, any>, scope: RowScope | null): Record<string, any> {
	if (!scope) return values;
	return overlayRow(withRowValues(values, scope.parent), scope.names, valueAt(values, scope.path));
}
