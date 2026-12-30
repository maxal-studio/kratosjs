import React, { useState, useEffect } from 'react';
import { ColumnProps } from './TextColumnComponent';
import { cellNameOf } from '../../table/rowKey';

export interface EditableColumnProps extends ColumnProps {
	onCellChange?: (value: any) => void;
}

export function TextInputColumnComponent({ column, record, rowName, onCellChange }: EditableColumnProps) {
	const [value, setValue] = useState(record[column.name] ?? '');
	const isDisabled = column.disabled;

	// Update local value when record changes (e.g., after reset)
	useEffect(() => {
		setValue(record[column.name] ?? '');
	}, [record[column.name]]);

	const handleChange = (newValue: string) => {
		setValue(newValue);
		// Notify parent of change
		if (onCellChange) {
			// The server refuses text for a number
			if (column.inputType !== 'number') onCellChange(newValue);
			else onCellChange(newValue === '' ? null : Number(newValue));
		}
	};

	return (
		<input
			type={column.inputType || 'text'}
			value={value}
			aria-label={cellNameOf(column, rowName)}
			onChange={e => handleChange(e.target.value)}
			disabled={isDisabled}
			placeholder={column.placeholder}
			className="k-input text-sm py-1.5 px-3 w-full min-w-24 rounded-md border border-input-border focus:outline-none focus:ring-2 focus:ring-ring focus:border-accent disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
		/>
	);
}
