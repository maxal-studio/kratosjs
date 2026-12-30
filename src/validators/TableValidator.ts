import { SerializedTable } from '../tablebuilder/types';
import { ValidationError } from '../resource/types';
import { formatValidationMessage } from '../validation/messages';
import { readPath } from '../utils/readPath';

/**
 * The columns of a table that the panel's `tableSchemaFilter` took away from a user, or marked
 * `hidden`. A column the app itself declares `hidden()` counts when the hook takes it away: until
 * then it is in the rows, only not on the screen.
 */
export function hiddenColumns(table: SerializedTable, visible: SerializedTable): string[] {
	const left = new Map((visible?.columns ?? []).map(column => [column?.name, column]));
	return (table?.columns ?? [])
		.filter(column => {
			const kept = left.get(column?.name);
			return column?.name && (!kept || (!!kept.hidden && !column.hidden));
		})
		.map(column => column.name);
}

/**
 * Validates data against table schemas
 */
export class TableValidator {
	/**
	 * Filter records to only include columns declared in table schema
	 * Also includes any extra fields defined via extraFields()
	 */
	static filterColumns(schema: SerializedTable, records: any[]): any[] {
		const allowedColumns = schema.columns.map(col => col.name);

		// Include extra fields if defined (for formatStateUsing functions)
		const extraFields = (schema.extraFields as string[]) || [];
		const allAllowedFields = [...allowedColumns, ...extraFields];

		return records.map(record => {
			const filtered: any = {};

			for (const field of allAllowedFields) {
				if (record[field] !== undefined) {
					filtered[field] = record[field];
				} else if (field.includes('.')) {
					// `author.name` of a row no formatter has seen
					const value = readPath(record, field);
					if (value !== undefined) filtered[field] = value;
				}
			}

			// Always include _id if present (MongoDB)
			if (record._id) {
				filtered._id = record._id;
			}
			if (record.id) {
				filtered.id = record.id;
			}

			return filtered;
		});
	}

	/**
	 * Validate that only editable columns are being updated
	 */
	static validateEditableColumns(schema: SerializedTable, data: any): any {
		const editableColumns = this.getEditableColumns(schema);
		const filtered: any = {};

		for (const [key, value] of Object.entries(data)) {
			if (editableColumns.includes(key)) {
				filtered[key] = value;
			} else {
				// Attempting to update a read-only column
				throw new ValidationError({
					message: formatValidationMessage('validation.readonly', { label: key }),
					field: key,
					rule: 'readonly',
					messageKey: 'validation.readonly',
					params: { label: key },
				});
			}
		}

		return filtered;
	}

	/**
	 * Get list of editable column names
	 */
	static getEditableColumns(schema: SerializedTable): string[] {
		const editableTypes = ['textinput', 'select', 'checkbox', 'toggle'];

		return schema.columns.filter(col => editableTypes.includes(col.type)).map(col => col.name);
	}

	/**
	 * Validate column values based on column type
	 */
	static validateColumnValues(schema: SerializedTable, data: any): void {
		for (const [key, value] of Object.entries(data)) {
			const column = schema.columns.find(col => col.name === key);

			if (!column) {
				continue;
			}

			// Skip null/undefined values
			if (value === null || value === undefined) {
				continue;
			}

			// Validate based on column type
			switch (column.type) {
				case 'textinput':
					// (`.type('number')` sends a JSON number)
					if (typeof value === 'number' && column.inputType === 'number' && Number.isFinite(value)) break;
					if (typeof value !== 'string') {
						throw new ValidationError(
							`Column "${column.label || column.name}" must be a string`,
							column.name,
							'type',
						);
					}
					break;

				case 'checkbox':
				case 'toggle':
					if (typeof value !== 'boolean') {
						throw new ValidationError(
							`Column "${column.label || column.name}" must be a boolean`,
							column.name,
							'type',
						);
					}
					break;

				case 'select':
					// Validate against options if provided
					if (column.options) {
						const validOptions = Object.keys(column.options);
						if (!validOptions.includes(String(value))) {
							throw new ValidationError(
								`Column "${column.label || column.name}" must be one of: ${validOptions.join(', ')}`,
								column.name,
								'invalid_option',
							);
						}
					}
					break;
			}
		}
	}
}
