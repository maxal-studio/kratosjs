import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TableActionsDropdown } from '../components/table/TableActionsDropdown';
import { TableBulkActions } from '../components/table/TableBulkActions';
import { actionsForRecord, actionsForSelection } from './actionState';

/**
 * Gamnoid #7 (client): list rows carry `__actions` (the server's evaluation of each
 * conditional action for the row). The row menu leaves out the hidden ones and greys out
 * the disabled ones; the bulk bar does the same for a selection.
 */
const schema = {
	columns: [],
	actions: [
		{ type: 'action', name: 'approve', label: 'Approve' },
		{ type: 'action', name: 'reopen', label: 'Reopen' },
		{ type: 'action', name: 'note', label: 'Note' },
	],
	bulkActions: [{ type: 'bulk-action', name: 'approveMany', label: 'Approve all' }],
} as any;

const row = {
	id: 1,
	__actions: { approve: { visible: false, disabled: false }, reopen: { visible: true, disabled: true } },
};

describe('per-record action state in the table', () => {
	it('the row menu hides and disables actions as the row says', async () => {
		const onAction = vi.fn();
		render(
			<TableActionsDropdown
				schema={schema}
				rowId={1}
				row={row}
				rowIndex={0}
				totalRows={10}
				isOpen
				onToggle={() => {}}
				onAction={onAction}
			/>,
		);
		expect(screen.queryByText('Approve')).toBeNull();
		const reopen = screen.getByText('Reopen').closest('button')!;
		expect(reopen).toBeDisabled();
		await userEvent.click(reopen);
		expect(onAction).not.toHaveBeenCalled();
		await userEvent.click(screen.getByText('Note'));
		expect(onAction).toHaveBeenCalledWith('note', 1);
	});

	it('a row without state shows every action', () => {
		expect(actionsForRecord(schema.actions, undefined).map(a => a.name)).toEqual(['approve', 'reopen', 'note']);
	});

	it('the bulk bar hides an action hidden for any selected row', () => {
		const rows = [{ id: 1 }, { id: 2, __actions: { approveMany: { visible: false, disabled: false } } }];
		expect(actionsForSelection(schema.bulkActions, rows)).toEqual([]);
		render(
			<TableBulkActions
				schema={schema}
				selectedCount={2}
				selectedRows={rows}
				onBulkAction={() => {}}
				onClearSelection={() => {}}
			/>,
		);
		expect(screen.queryByText('Approve all')).toBeNull();
	});
});
