/**
 * The stored key of a list row: what its buttons, inline edits and selection send back. The
 * server adds `__key` when the row's `id` does not hold it (a formatter on the `id` column, or
 * a primary key of another name).
 */
export function rowKeyOf(row: any): any {
	return row?.__key ?? (row?.id || row?._id);
}
