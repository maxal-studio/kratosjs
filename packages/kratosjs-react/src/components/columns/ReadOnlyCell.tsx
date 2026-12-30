import React from 'react';
import type { SerializedColumn } from '@maxal_studio/kratosjs';
import { translate } from '../../i18n/activeLocale';

/** Whether a column's cells take input (`TextInputColumn`, `SelectColumn`, …). */
export const isEditableColumn = (column: { type: string }): boolean =>
	['textinput', 'select', 'checkbox', 'toggle'].includes(column.type);

/** The value of an editable cell where it cannot be edited: a read-only relation, or no right to edit. */
export function ReadOnlyCell({ column, value }: { column: SerializedColumn; value: unknown }) {
	let text: unknown;
	if (column.type === 'toggle' || column.type === 'checkbox') {
		text = translate(value ? 'core:common.yes' : 'core:common.no');
	} else {
		text = column.options?.[String(value)] ?? value;
	}
	if (text === null || text === undefined || text === '') return <span className="text-fg-muted">-</span>;
	return <span>{String(text)}</span>;
}
