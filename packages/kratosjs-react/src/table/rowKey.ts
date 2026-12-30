import type { SerializedColumn } from '@maxal_studio/kratosjs';
import { formatValue } from '../utils/tableFormatters';
import { translate } from '../i18n/activeLocale';

/**
 * The stored key of a list row: what its buttons, inline edits and selection send back. The
 * server adds `__key` when the row's `id` does not hold it (a formatter on the `id` column, or
 * a primary key of another name or of several parts). Undefined for a row without one: it can be
 * shown, but nothing can be done with it.
 */
export function rowKeyOf(row: any): any {
	return [row?.__key, row?.id, row?._id].find(value => value !== undefined && value !== null && value !== '');
}

/** What a row is called for screen readers: its first plain text cell, else its number. */
export function rowNameOf(row: any, columns: SerializedColumn[], rowIndex: number): string {
	for (const column of columns) {
		if (column.type !== 'text' || column.masked || column.rowIndex) continue;
		const value = formatValue(row?.[column.name], column, row);
		if ((typeof value === 'string' && value.trim()) || typeof value === 'number') return String(value);
	}
	return translate('core:table.row_number', { number: rowIndex + 1 });
}

/** What the control or picture in a cell is called for screen readers: its column and its row. */
export function cellNameOf(column: Pick<SerializedColumn, 'name' | 'label'>, rowName?: string): string {
	const label = String(column.label || column.name);
	return rowName ? `${label}, ${rowName}` : label;
}
