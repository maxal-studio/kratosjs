import React, { createContext, useContext } from 'react';
import { SerializedColumn, SerializedTable } from '@maxal_studio/kratosjs';

/**
 * Shared table state and handlers for row-level components (TableRow,
 * GridCard, TableView). Replaces the 15-prop drilling of v1.
 */
export interface TableContextValue {
	schema: SerializedTable & { canCreate?: boolean; canEdit?: boolean; canDelete?: boolean; canView?: boolean };
	visibleColumns: SerializedColumn[];
	/** Actions filtered by the resource's can* capabilities */
	visibleActions: any[];
	data: any[];
	isLoading: boolean;
	/** The table requires a search and none is given yet (`requireSearch()`) */
	needsSearch?: boolean;
	error: string | null;
	setError: (error: string | null) => void;
	/** Loads the rows again (after a failed load) */
	onRetry?: () => void;
	selectedRows: Set<any>;
	changedRows: Map<any, any>;
	/** Whether editable columns take input here (default); else they show their value */
	cellsAreEditable?: boolean;
	/** The rows whose inline edits are being saved */
	savingRows?: Set<any>;
	openActionsRowId: any;
	onToggleActions: (rowId: any) => void;
	onRowSelect: (rowId: any) => void;
	onSelectAll: () => void;
	onCellChange: (rowId: any, columnName: string, value: any) => void;
	onRowAction: (actionName: string, rowId: any) => void;
	onSaveRow: (rowId: any) => void;
	onResetRow: (rowId: any) => void;
}

const TableContext = createContext<TableContextValue | null>(null);

export function TableProvider({ value, children }: { value: TableContextValue; children: React.ReactNode }) {
	return <TableContext.Provider value={value}>{children}</TableContext.Provider>;
}

export function useTableContext(): TableContextValue {
	const context = useContext(TableContext);
	if (!context) {
		throw new Error('useTableContext must be used within a TableRenderer');
	}
	return context;
}
