import React from 'react';
import { SerializedColumn } from '@maxal_studio/kratosjs';
import { Checkbox } from '../Checkbox';
import { PillButton } from '../ui/PillButton';
import { ToolbarPopover } from '../../table/components/ToolbarPopover';
import { translate } from '../../i18n/activeLocale';

interface ColumnTogglePopupProps {
	/** The button it opens from */
	anchor: React.RefObject<HTMLElement | null>;
	columns: SerializedColumn[];
	visibleColumnNames: Set<string>;
	onToggle: (columnName: string, visible: boolean) => void;
	isOpen: boolean;
	onClose: () => void;
}

export function ColumnTogglePopup({
	anchor,
	columns,
	visibleColumnNames,
	onToggle,
	isOpen,
	onClose,
}: ColumnTogglePopupProps) {
	if (!isOpen) {
		return null;
	}

	// Filter to only toggleable columns (exclude columns with hidden: true)
	const toggleableColumns = columns.filter(col => col.hidden !== true && col.toggleable !== false);

	return (
		<ToolbarPopover
			anchor={anchor}
			title={translate('core:table.column_visibility')}
			closeLabel={translate('core:common.close')}
			onClose={onClose}
			widthClass="sm:w-[400px]"
			footer={
				<PillButton variant="primary" className="ml-auto" onClick={onClose}>
					{translate('core:common.done')}
				</PillButton>
			}>
			{toggleableColumns.length === 0 ? (
				<p className="text-sm text-fg-secondary text-center py-4">
					{translate('core:table.no_toggleable_columns')}
				</p>
			) : (
				toggleableColumns.map(column => (
					<Checkbox
						key={column.name}
						className="gap-3 rounded-full px-3 py-2 transition-colors hover:bg-hover/70"
						checked={visibleColumnNames.has(column.name)}
						onChange={checked => onToggle(column.name, checked)}>
						<span className="text-sm text-fg flex-1">{column.label || column.name}</span>
					</Checkbox>
				))
			)}
		</ToolbarPopover>
	);
}
