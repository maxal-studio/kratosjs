import React from 'react';
import { SerializedTable } from '@maxal_studio/kratosjs';
import { Icon } from '../utils/Icon';
import { cn } from '../../utils/classNames';
import { actionTextClass } from '../../utils/actionColor';
import { translate } from '../../i18n/activeLocale';
import { actionsForSelection } from '../../table/actionState';

interface TableBulkActionsProps {
	schema: SerializedTable;
	selectedCount: number;
	/** The selected rows: their `__actions` hide or disable conditional bulk actions */
	selectedRows?: any[];
	onBulkAction: (actionName: string, selectedIds: any[]) => void;
	onClearSelection: () => void;
	canDelete?: boolean;
}

export function TableBulkActions({
	schema,
	selectedCount,
	selectedRows = [],
	onBulkAction,
	onClearSelection,
	canDelete = true,
}: TableBulkActionsProps) {
	if (selectedCount === 0 || !schema.bulkActions || schema.bulkActions.length === 0) {
		return null;
	}

	const visibleBulkActions = actionsForSelection(schema.bulkActions, selectedRows).filter(action => {
		if ((action.name === 'delete' || action.name === 'bulkDelete') && !canDelete) {
			return false;
		}
		return true;
	});

	if (visibleBulkActions.length === 0) {
		return null;
	}

	return (
		<div className="mb-4 flex items-center justify-between gap-3 rounded-full border border-border bg-raised/60 px-4 py-2.5 shadow-soft-sm">
			<span className="shrink-0 text-sm font-medium text-fg">
				{translate('core:table.selected_count', { count: selectedCount })}
			</span>
			{/* One line that scrolls on a phone */}
			<div className="flex min-w-0 items-center gap-2 overflow-x-auto sm:flex-wrap">
				{visibleBulkActions.map(action => (
					<button
						key={action.name}
						disabled={action.disabled}
						onClick={() => !action.disabled && onBulkAction(action.name, [])}
						className={cn(
							'inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium transition-colors',
							action.disabled && 'cursor-not-allowed opacity-50',
							'hover:bg-hover/70',
							action.color ? actionTextClass(action.color) : 'text-fg-secondary hover:text-fg',
						)}>
						{action.icon && <Icon name={action.icon} size={16} />}
						{action.label || action.name}
					</button>
				))}
				<button
					onClick={onClearSelection}
					className="shrink-0 rounded-full px-3 py-1.5 text-sm font-medium text-fg-muted transition-colors hover:bg-hover/70 hover:text-fg">
					{translate('core:common.clear')}
				</button>
			</div>
		</div>
	);
}
