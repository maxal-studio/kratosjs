import React from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { SerializedTable } from '@maxal_studio/kratosjs';
import { cn } from '../../utils/classNames';
import { Checkbox } from '../Checkbox';
import { translate } from '../../i18n/activeLocale';

interface TableHeaderProps {
	schema: SerializedTable;
	visibleColumns: any[];
	sortColumn?: string;
	sortDirection: 'asc' | 'desc';
	onSort: (column: string) => void;
	/** Which rows on the page are selected */
	selection: 'all' | 'some' | 'none';
	onSelectAll: () => void;
}

export function TableHeader({
	schema,
	visibleColumns,
	sortColumn,
	sortDirection,
	onSort,
	selection,
	onSelectAll,
}: TableHeaderProps) {
	return (
		<thead className="sticky top-0 z-30 border-b border-border bg-base/80 backdrop-blur-sm">
			<tr>
				{schema.bulkActions && schema.bulkActions.length > 0 && (
					<th scope="col" className="w-12 px-4 py-3">
						<Checkbox
							aria-label={translate('core:table.select_all')}
							checked={selection === 'all'}
							indeterminate={selection === 'some'}
							onChange={onSelectAll}
						/>
					</th>
				)}

				{visibleColumns.map(column => {
					const width = column.width
						? typeof column.width === 'number'
							? `${column.width}px`
							: /^\d+$/.test(column.width)
								? `${column.width}px`
								: column.width
						: undefined;

					const widthStyle = width ? { width, minWidth: width, maxWidth: width } : undefined;
					const isActiveSortColumn = sortColumn === column.name;

					const label = column.label || column.name;

					return (
						<th
							key={column.name}
							scope="col"
							aria-sort={
								!column.sortable
									? undefined
									: !isActiveSortColumn
										? 'none'
										: sortDirection === 'asc'
											? 'ascending'
											: 'descending'
							}
							className={cn(
								'text-left text-[11px] font-medium uppercase tracking-wider text-fg-muted',
								!column.sortable && 'px-4 py-3',
							)}
							style={widthStyle}>
							{column.sortable ? (
								<button
									type="button"
									onClick={() => onSort(column.name)}
									className="flex w-full items-center gap-1.5 px-4 py-3 text-left uppercase transition-colors hover:text-fg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
									<span>{label}</span>
									<span className="inline-flex flex-col" aria-hidden>
										<ChevronUp
											className={cn(
												'-mb-1 h-3 w-3',
												isActiveSortColumn && sortDirection === 'desc' && 'invisible',
												isActiveSortColumn && 'text-fg',
											)}
										/>
										<ChevronDown
											className={cn(
												'h-3 w-3',
												isActiveSortColumn && sortDirection === 'asc' && 'invisible',
												isActiveSortColumn && 'text-fg',
											)}
										/>
									</span>
								</button>
							) : (
								label
							)}
						</th>
					);
				})}

				<th
					scope="col"
					className="sticky -right-px z-20 border-l border-border bg-base px-4 py-3 text-right text-[11px] font-medium uppercase tracking-wider text-fg-muted shadow-[-6px_0_10px_-6px] shadow-black/10">
					{schema.actions && schema.actions.length > 0 ? (
						<span className="hidden sm:inline">{translate('core:common.actions')}</span>
					) : (
						''
					)}
				</th>
			</tr>
		</thead>
	);
}
