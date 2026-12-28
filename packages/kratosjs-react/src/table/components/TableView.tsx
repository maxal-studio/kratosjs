import React, { useMemo } from 'react';
import { useStableCallback } from '../../hooks/useStableCallback';
import { TableHeader } from '../../components/table/TableHeader';
import { TableRow } from '../../components/table/TableRow';
import { Spinner } from '../../components/ui/Spinner';
import { EmptyState } from '../../components/ui/EmptyState';
import { ErrorAlert } from '../../components/ui/ErrorAlert';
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
		setError,
		selectedRows,
		changedRows,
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

	const colSpan = visibleColumns.length + (schema.bulkActions?.length ? 1 : 0) + 1;

	return (
		<div className={cn(!embedded && 'overflow-hidden rounded-xl border border-border bg-surface')}>
			<div className="w-full overflow-x-auto">
				{error ? <ErrorAlert className="m-4" message={error} onDismiss={() => setError(null)} /> : null}
				<table className="w-full min-w-full" style={{ tableLayout: 'auto' }}>
					<TableHeader
						schema={schema}
						visibleColumns={visibleColumns}
						sortColumn={query.sortColumn}
						sortDirection={query.sortDirection}
						onSort={query.handleSort}
						selectedRowsCount={selectedRows.size}
						totalRows={data.length}
						onSelectAll={onSelectAll}
					/>
					<tbody>
						{isLoading ? (
							<tr>
								<td colSpan={colSpan} className="px-4 py-12 text-center">
									<Spinner label={translate('core:common.loading_ellipsis')} />
								</td>
							</tr>
						) : data.length === 0 ? (
							<tr>
								<td colSpan={colSpan}>
									{needsSearch ? (
										<EmptyState
											title={translate('core:table.needs_search')}
											description={translate('core:table.needs_search_hint')}
										/>
									) : (
										<EmptyState
											title={translate('core:table.no_records')}
											description={translate('core:table.no_records_hint')}
										/>
									)}
								</td>
							</tr>
						) : (
							data.map((row, rowIndex) => {
								const rowId = rowKeyOf(row) || rowIndex;
								return (
									<TableRow
										key={rowId}
										schema={rowSchema}
										row={row}
										rowIndex={rowIndex}
										totalRows={data.length}
										rowId={rowId}
										visibleColumns={visibleColumns}
										isSelected={selectedRows.has(rowId)}
										hasChanges={changedRows.has(rowId)}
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
