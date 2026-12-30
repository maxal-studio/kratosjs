import React from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { SerializedColumn } from '@maxal_studio/kratosjs';
import { TableQueryApi } from '../hooks/useTableQuery';
import { TableToolbarIconButton } from './TableToolbarButton';
import { Select } from '../../components/ui/Select';
import { translate } from '../../i18n/activeLocale';

/** Sorting for the grid layout, which has no column headers to click. */
export function GridSort({ columns, query }: { columns: SerializedColumn[]; query: TableQueryApi }) {
	const sortable = columns.filter(column => column.sortable);
	if (sortable.length === 0) return null;

	const sorted = sortable.find(column => column.name === query.sortColumn);
	const ascending = query.sortDirection === 'asc';
	const directionLabel = translate(ascending ? 'core:table.sort_ascending' : 'core:table.sort_descending');

	return (
		<div className="flex items-center justify-end gap-2 border-b border-border/60 px-4 py-2.5">
			<Select
				className="w-48 max-w-full"
				aria-label={translate('core:table.sort_by')}
				value={sorted?.name ?? ''}
				onChange={e => query.handleSort(e.target.value)}>
				{!sorted && (
					<option value="" disabled>
						{translate('core:table.sort_by')}
					</option>
				)}
				{sortable.map(column => (
					<option key={column.name} value={column.name}>
						{String(column.label || column.name)}
					</option>
				))}
			</Select>
			{sorted && (
				<TableToolbarIconButton
					onClick={() => query.handleSort(sorted.name)}
					aria-label={directionLabel}
					title={directionLabel}>
					{ascending ? <ArrowUp className="h-4 w-4" /> : <ArrowDown className="h-4 w-4" />}
				</TableToolbarIconButton>
			)}
		</div>
	);
}
