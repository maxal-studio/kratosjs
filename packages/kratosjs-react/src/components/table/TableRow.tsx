import React from 'react';
import { SerializedTable } from '@maxal_studio/kratosjs';
import { useColumnRegistry } from '../../contexts/ColumnRegistryContext';
import { cn } from '../../utils/classNames';
import { TableActionsDropdown } from './TableActionsDropdown';
import { Checkbox } from '../Checkbox';
import { isEditableColumn, ReadOnlyCell } from '../columns/ReadOnlyCell';
import { RowChangeButtons } from './RowChangeButtons';
import { rowNameOf } from '../../table/rowKey';
import { translate } from '../../i18n/activeLocale';
import { MaskedValue } from '../../masked/MaskedValue';
import { isMask } from '../../masked/MaskedRecord';
import { Slot } from '../../slots/Slot';

interface TableRowProps {
	schema: SerializedTable;
	row: any;
	rowIndex: number;
	rowId: any;
	visibleColumns: any[];
	isSelected: boolean;
	hasChanges: boolean;
	/** Whether its changes are being saved */
	isSaving: boolean;
	/** Whether editable columns take input here (default); else they show their value */
	cellsAreEditable?: boolean;
	/** Whether this row's actions dropdown is open */
	isActionsOpen: boolean;
	onRowSelect: (rowId: any) => void;
	onCellChange: (rowId: any, columnName: string, value: any) => void;
	onRowAction: (actionName: string, rowId: any) => void;
	onSaveRow: (rowId: any) => void;
	onResetRow: (rowId: any) => void;
	onToggleActions: (rowId: any) => void;
}

/**
 * One table row. Memoized: with stable handlers from the parent, selecting or editing
 * a row re-renders that row only.
 */
export const TableRow = React.memo(function TableRow({
	schema,
	row,
	rowIndex,
	rowId,
	visibleColumns,
	isSelected,
	hasChanges,
	isSaving,
	cellsAreEditable = true,
	isActionsOpen,
	onRowSelect,
	onCellChange,
	onRowAction,
	onSaveRow,
	onResetRow,
	onToggleActions,
}: TableRowProps) {
	const columnRegistry = useColumnRegistry();

	const rowName = rowNameOf(row, visibleColumns, rowIndex);

	// The tint is a variable (styles.css): the actions cell, which covers the scrolled columns, lays the same one over
	// an opaque background
	const rowTint = hasChanges ? 'k-row-changed' : schema.striped && rowIndex % 2 === 1 ? 'k-row-striped' : undefined;

	return (
		<tr
			className={cn(
				'k-row group border-b border-border/60 last:border-b-0',
				hasChanges && 'ring-1 ring-inset ring-accent/20',
				rowTint,
			)}>
			{schema.bulkActions && schema.bulkActions.length > 0 && (
				<td className="w-12 px-4 py-3">
					{rowId !== undefined && (
						<Checkbox
							aria-label={translate('core:table.select_row', { row: rowName })}
							checked={isSelected}
							onChange={() => onRowSelect(rowId)}
						/>
					)}
				</td>
			)}

			{visibleColumns.map(column => {
				const ColumnComponent = columnRegistry[column.type];
				const isMediaColumn = ['image', 'video', 'media'].includes(column.type);

				const width =
					!isMediaColumn && column.width
						? typeof column.width === 'number'
							? `${column.width}px`
							: /^\d+$/.test(column.width)
								? `${column.width}px`
								: column.width
						: undefined;

				const widthStyle = width ? { width, minWidth: width, maxWidth: width } : undefined;

				if (!ColumnComponent) {
					return (
						<td key={column.name} className="px-4 py-3 text-sm text-fg-secondary" style={widthStyle}>
							{translate('core:state.unknown_column', { type: column.type })}
						</td>
					);
				}

				if (column.masked && isMask(row[column.name])) {
					return (
						<td
							key={column.name}
							className="px-4 py-3 text-sm text-fg whitespace-nowrap"
							style={widthStyle}>
							<MaskedValue
								mask={row[column.name]}
								field={column.name}
								label={column.label}
								masked={column.masked}
								recordId={rowId ?? ''}
							/>
						</td>
					);
				}

				const isEditable = isEditableColumn(column);

				return (
					<td key={column.name} className="px-4 py-3 text-sm text-fg whitespace-nowrap" style={widthStyle}>
						{isEditable && (!cellsAreEditable || rowId === undefined) ? (
							<ReadOnlyCell column={column} value={row[column.name]} />
						) : (
							<ColumnComponent
								column={column}
								record={row}
								rowIndex={rowIndex}
								rowName={rowName}
								onCellChange={
									isEditable ? (value: any) => onCellChange(rowId, column.name, value) : undefined
								}
							/>
						)}
					</td>
				);
			})}

			<td
				className="k-row-pinned sticky -right-px border-l border-border px-2 py-3 text-right shadow-[-6px_0_10px_-6px] shadow-black/10 sm:px-4"
				style={{
					zIndex: isActionsOpen ? 50 : 10,
				}}>
				<div className="flex items-center justify-end gap-2">
					<Slot
						name="table.rowActions"
						context={{ schema, record: row, data: { rowId, rowIndex } }}
						as="div"
						className="flex items-center gap-2 empty:hidden"
					/>
					{hasChanges && (
						<>
							<RowChangeButtons
								isSaving={isSaving}
								onSave={() => onSaveRow(rowId)}
								onReset={() => onResetRow(rowId)}
							/>
							<div className="hidden h-5 w-px bg-border sm:block" aria-hidden />
						</>
					)}
					{rowId !== undefined && schema.actions && schema.actions.length > 0 && (
						<TableActionsDropdown
							schema={schema}
							rowId={rowId}
							row={row}
							isOpen={isActionsOpen}
							onToggle={() => onToggleActions(rowId)}
							onAction={onRowAction}
						/>
					)}
				</div>
			</td>
		</tr>
	);
});
