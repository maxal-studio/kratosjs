import React, { useMemo } from 'react';
import { useStableCallback } from '../../hooks/useStableCallback';
import { TableHeader } from '../../components/table/TableHeader';
import { TableRow } from '../../components/table/TableRow';
import { Spinner } from '../../components/ui/Spinner';
import { EmptyState } from '../../components/ui/EmptyState';
import { LoadError } from '../../components/ui/LoadError';
import { useTableContext } from '../TableContext';
import { rowKeyOf } from '../rowKey';
import { TableQueryApi } from '../hooks/useTableQuery';
import { cn } from '../../utils/classNames';
import { translate } from '../../i18n/activeLocale';

export interface TableViewProps {
	query: TableQueryApi;
	/** When true, outer card wrapper is omitted (parent provides the surface). */
	embedded?: boolean;
}

/**
 * The classic table layout: header, rows, loading/empty states.
 * All row state and handlers come from TableContext.
 */
export function TableView({ query, embedded = false }: TableViewProps) {
	const {
		schema,
		visibleColumns,
		visibleActions,
		data,
		isLoading,
		needsSearch,
		error,
		onRetry,
		selectedRows,
		changedRows,
		savingRows,
		cellsAreEditable,
		openActionsRowId,
		onToggleActions,
		onRowSelect,
		onSelectAll,
		onCellChange,
		onRowAction,
		onSaveRow,
		onResetRow,
	} = useTableContext();

	// Rows are memoized: give them stable handlers and one shared schema object so a
	// selection or edit re-renders only the row it touches.
	const rowSchema = useMemo(() => ({ ...schema, actions: visibleActions }), [schema, visibleActions]);
	const handleToggleActions = useStableCallback(onToggleActions);
	const handleRowSelect = useStableCallback(onRowSelect);
	const handleCellChange = useStableCallback(onCellChange);
	const handleRowAction = useStableCallback(onRowAction);
	const handleSaveRow = useStableCallback(onSaveRow);
	const handleResetRow = useStableCallback(onResetRow);

	const selected = data.filter(row => selectedRows.has(rowKeyOf(row))).length;
	const colSpan = visibleColumns.length + (schema.bulkActions?.length ? 1 : 0) + 1;

	return (
		<div className={cn(!embedded && 'overflow-hidden rounded-xl border border-border bg-surface')}>
			<div className="@container w-full overflow-x-auto">
				{error && !isLoading && (
					<div className="p-4">
						<LoadError message={error} onRetry={() => onRetry?.()} />
					</div>
				)}
				<table className="w-full min-w-full" style={{ tableLayout: 'auto' }}>
					<TableHeader
						schema={schema}
						visibleColumns={visibleColumns}
						sortColumn={query.sortColumn}
						sortDirection={query.sortDirection}
						onSort={query.handleSort}
						selection={selected === 0 ? 'none' : selected === data.length ? 'all' : 'some'}
						onSelectAll={onSelectAll}
					/>
					<tbody>
						{isLoading ? (
							<tr>
								<td colSpan={colSpan} className="px-4 py-12 text-center">
									<Spinner label={translate('core:common.loading_ellipsis')} />
								</td>
							</tr>
						) : data.length === 0 && error ? null : data.length === 0 ? (
							<tr>
								<td colSpan={colSpan}>
									{/* In the middle of what is seen of a wide table */}
									<div className="sticky left-0 w-[100cqw]">
										{needsSearch ? (
											<EmptyState
												title={translate('core:table.needs_search')}
												description={translate('core:table.needs_search_hint')}
											/>
										) : (
											<EmptyState
												title={translate('core:table.no_records')}
												description={translate(
													query.isFiltered
														? 'core:table.no_records_hint'
														: 'core:table.nothing_yet',
												)}
											/>
										)}
									</div>
								</td>
							</tr>
						) : (
							data.map((row, rowIndex) => {
								const rowId = rowKeyOf(row);
								return (
									<TableRow
										key={rowId ?? `row ${rowIndex}`}
										schema={rowSchema}
										row={row}
										rowIndex={rowIndex}
										rowId={rowId}
										visibleColumns={visibleColumns}
										isSelected={selectedRows.has(rowId)}
										hasChanges={changedRows.has(rowId)}
										isSaving={savingRows?.has(rowId) ?? false}
										cellsAreEditable={cellsAreEditable}
										isActionsOpen={openActionsRowId === rowId}
										onRowSelect={handleRowSelect}
										onCellChange={handleCellChange}
										onRowAction={handleRowAction}
										onSaveRow={handleSaveRow}
										onResetRow={handleResetRow}
										onToggleActions={handleToggleActions}
									/>
								);
							})
						)}
					</tbody>
				</table>
			</div>
		</div>
	);
}
