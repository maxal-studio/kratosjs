import { describe, expect, it } from 'vitest';
import React, { useState } from 'react';
import { render, fireEvent } from '@testing-library/react';
import { TableView } from './TableView';
import { TableProvider, TableContextValue } from '../TableContext';
import { ColumnRegistryProvider } from '../../contexts/ColumnRegistryContext';

const renders: Record<string, number> = {};
function CountingColumn({ record }: { record: any }) {
	renders[record.id] = (renders[record.id] ?? 0) + 1;
	return <span>{record.name}</span>;
}

const column = { type: 'counting', name: 'name' } as any;
const schema = { columns: [column], bulkActions: [{ name: 'delete' }], actions: [] } as any;
const rows = [
	{ id: 'a', name: 'A' },
	{ id: 'b', name: 'B' },
	{ id: 'c', name: 'C' },
];
const visibleColumns = [column];
const visibleActions: any[] = [];
const query = { sortColumn: undefined, sortDirection: 'asc', handleSort: () => {} } as any;

/** Mirrors TableRenderer: state lives above, handlers are re-created on every render. */
function Harness() {
	const [selected, setSelected] = useState<Set<any>>(new Set());
	const value: TableContextValue = {
		schema,
		visibleColumns,
		visibleActions,
		data: rows,
		isLoading: false,
		error: null,
		setError: () => {},
		selectedRows: selected,
		changedRows: new Map(),
		openActionsRowId: null,
		onToggleActions: () => {},
		onRowSelect: id =>
			setSelected(prev => {
				const next = new Set(prev);
				if (next.has(id)) next.delete(id);
				else next.add(id);
				return next;
			}),
		onSelectAll: () => {},
		onCellChange: () => {},
		onRowAction: () => {},
		onSaveRow: () => {},
		onResetRow: () => {},
	};
	return (
		<TableProvider value={value}>
			<TableView query={query} />
		</TableProvider>
	);
}

describe('TableView row memoization', () => {
	it('selecting a row re-renders only that row', () => {
		const registry = { counting: CountingColumn };
		const { container } = render(
			<ColumnRegistryProvider registry={registry}>
				<Harness />
			</ColumnRegistryProvider>,
		);
		const before = { ...renders };
		fireEvent.click(container.querySelector('#checkbox-a')!);
		expect((container.querySelector('#checkbox-a') as HTMLInputElement).checked).toBe(true);
		expect(renders.a).toBe(before.a + 1);
		expect(renders.b).toBe(before.b);
		expect(renders.c).toBe(before.c);
	});
});
