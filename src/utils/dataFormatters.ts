import { TableBuilder } from '../tablebuilder';
import { FormBuilder } from '../formbuilder';
import type { DataAdapter } from '../adapters/database/DataAdapter';
import { recordKeyOf } from '../panel/rowKey';
import { readPath } from './readPath';

/** The rows with the value of each dotted column in them, for the formatters and media URLs. */
function withDottedValues(rows: any[], tableBuilder: TableBuilder): any[] {
	const names = tableBuilder
		.getColumns()
		.map(column => column.getName())
		.filter(name => name.includes('.'));
	if (names.length === 0) return rows;
	return rows.map(row => {
		const values = names.filter(name => row[name] === undefined).map(name => [name, readPath(row, name)]);
		return { ...row, ...Object.fromEntries(values.filter(([, value]) => value !== undefined)) };
	});
}

/**
 * Apply column formatters to records, column by column (a column sees the values the
 * columns before it produced). A `formatStatesUsing` column is formatted with one call for
 * all records; a `formatStateUsing` column once per record (records in parallel). A `Map` it
 * returns is keyed by the stored key, or by `id` as the columns before it left it.
 * @param records - Array of records to format
 * @param tableBuilder - TableBuilder instance with column formatters
 * @param adapter - Knows the records' stored keys
 * @param skip - Columns whose own formatter does not run (masked fields: the mask is shown as it is)
 * @returns Formatted records array
 */
export async function applyColumnFormatters(
	records: any[],
	tableBuilder: TableBuilder,
	adapter?: DataAdapter,
	skip?: ReadonlySet<string>,
): Promise<any[]> {
	if (!records || records.length === 0) {
		return records;
	}
	records = withDottedValues(records, tableBuilder);

	const columnsWithFormatters = tableBuilder
		.getColumns()
		.filter((col: any) => col.hasFormatter() && !skip?.has(col.getName()));
	if (columnsWithFormatters.length === 0) {
		return records;
	}

	const formatted = records.map(record => ({ ...record }));
	for (const column of columnsWithFormatters as any[]) {
		const columnName = column.getName();
		const batch = column.getBatchFormatter?.();
		if (batch) {
			const values = await batch(formatted);
			if (values instanceof Map) {
				formatted.forEach((row, index) => {
					const stored = recordKeyOf(adapter, records[index]);
					const shown = row.id ?? row._id;
					const key = [stored, String(stored), shown, String(shown)].find(k => values.has(k));
					row[columnName] = values.get(key);
				});
			} else if (Array.isArray(values)) {
				formatted.forEach((row, index) => {
					row[columnName] = values[index];
				});
			} else {
				throw new Error(`formatStatesUsing on column "${columnName}" must return an array or a Map`);
			}
			continue;
		}
		const formatter = column.getFormatter();
		if (formatter) {
			const values = await Promise.all(formatted.map(row => formatter(row[columnName], row)));
			formatted.forEach((row, index) => {
				row[columnName] = values[index];
			});
		}
	}
	return formatted;
}

/**
 * Recursively apply field formatters to a record using a list of form components.
 * Handles Section, Group, Tabs (inner schemas at same record level) and Repeater (array of sub-records).
 * @param record - Record or sub-record to format (mutated in place)
 * @param components - Form components (may include Section, Group, Tabs, Repeater, or fields)
 */
async function applyFieldFormattersToComponents(
	record: any,
	components: any[],
	skip?: ReadonlySet<string>,
): Promise<void> {
	if (!record || !components?.length) return;

	for (const comp of components) {
		const childScope = comp.getChildScope?.();

		// Array-scope container (Repeater): record[name] is an array of sub-records.
		if (childScope === 'array' && comp.getName?.()) {
			const arr = record[comp.getName()];
			if (Array.isArray(arr)) {
				const innerSchema = comp.getChildComponents?.() ?? [];
				for (const item of arr) {
					await applyFieldFormattersToComponents(item, innerSchema);
				}
			}
			continue;
		}

		// Layout containers (Section / Group / Tabs / Tab): inner fields share the record level.
		const children = comp.getChildComponents?.() ?? [];
		if (children.length > 0) {
			await applyFieldFormattersToComponents(record, children, skip);
			continue;
		}

		// Field with formatter
		if (comp.hasFormatter?.() && comp.getName?.() && !skip?.has(comp.getName())) {
			const name = comp.getName();
			const formatter = comp.getFormatter?.();
			if (formatter) {
				record[name] = await formatter(record[name], record);
			}
		}
	}
}

/**
 * Apply field formatters to a record, including fields inside Section, Group, Tabs, and Repeater.
 * @param record - Record to format
 * @param formBuilder - FormBuilder instance with field formatters
 * @param skip - Fields whose own formatter does not run (masked fields)
 * @returns Formatted record
 */
export async function applyFieldFormatters(
	record: any,
	formBuilder: FormBuilder,
	skip?: ReadonlySet<string>,
): Promise<any> {
	if (!record) {
		return record;
	}

	const components = formBuilder.getComponents();
	if (!components?.length) {
		return record;
	}

	const formattedRecord = { ...record };
	await applyFieldFormattersToComponents(formattedRecord, components, skip);
	return formattedRecord;
}
