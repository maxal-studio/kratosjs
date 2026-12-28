import type { DataAdapter } from '../adapters/database/DataAdapter';
import type { TableBuilder } from '../tablebuilder/table/TableBuilder';

/** The key a list row carries when its `id` does not hold the record's stored key. */
export const ROW_KEY = '__key';

/** The name of the primary key property of an adapter's records. */
export const primaryKeyOf = (adapter: DataAdapter): string => adapter.getPrimaryKeyName?.() ?? 'id';

/** The stored key of a row as loaded (before formatters): its primary key property, else `id`/`_id`. */
export function storedKeyOf(row: any, primaryKey = 'id'): unknown {
	return row?.[primaryKey] ?? row?.id ?? row?._id;
}

/**
 * The stored keys of a list's rows, for the rows to carry beside their columns ({@link ROW_KEY}):
 * the page sends a row's key back with its buttons, its inline edits and its selection. Undefined
 * when `id` holds it already: no formatter on an `id`/`_id` column, and a primary key so named.
 * Undefined too for a composite key, whose first property alone would name other records as
 * well. Call it before the formatters run.
 */
export function rowKeysFor(rows: any[], table: TableBuilder, adapter: DataAdapter): unknown[] | undefined {
	const primaryKey = primaryKeyOf(adapter);
	const keyIsShown = primaryKey === 'id' || primaryKey === '_id';
	const formatted = table
		.getColumns()
		.some((column: any) => column.hasFormatter() && ['id', '_id'].includes(column.getName()));
	if ((keyIsShown && !formatted) || adapter.hasCompositeKey?.()) return undefined;
	return rows.map(row => storedKeyOf(row, primaryKey));
}
