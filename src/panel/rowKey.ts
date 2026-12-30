import type { DataAdapter } from '../adapters/database/DataAdapter';
import type { TableBuilder } from '../tablebuilder/table/TableBuilder';

/** The key a list row carries when its `id` does not hold the record's stored key. */
export const ROW_KEY = '__key';

/**
 * The stored key of a row as loaded (before formatters): its primary key, of a composite one all
 * parts as one text; else `id`/`_id`.
 */
export function recordKeyOf(adapter: DataAdapter | undefined, row: any): unknown {
	return adapter?.recordKey?.(row) ?? row?.id ?? row?._id;
}

/**
 * The stored keys of a list's rows, for the rows to carry beside their columns ({@link ROW_KEY}):
 * the page sends a row's key back with its buttons, its inline edits and its selection. Undefined
 * when `id` holds it already: no formatter on an `id`/`_id` column, and a primary key so named.
 * Call it before the formatters run.
 */
export function rowKeysFor(rows: any[], table: TableBuilder, adapter: DataAdapter): unknown[] | undefined {
	const primaryKey = adapter.getPrimaryKeyName?.() ?? 'id';
	const keyIsShown = !adapter.hasCompositeKey?.() && (primaryKey === 'id' || primaryKey === '_id');
	const formatted = table
		.getColumns()
		.some((column: any) => column.hasFormatter() && ['id', '_id'].includes(column.getName()));
	if (keyIsShown && !formatted) return undefined;
	return rows.map(row => recordKeyOf(adapter, row));
}
