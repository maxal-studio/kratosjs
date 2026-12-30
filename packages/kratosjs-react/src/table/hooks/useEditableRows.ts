import React, { useRef, useState } from 'react';
import { rowKeyOf } from '../rowKey';

export interface EditableRowsApi {
	changedRows: Map<any, any>;
	/** The rows whose changes are being saved */
	savingRows: Set<any>;
	handleCellChange: (rowId: any, columnName: string, newValue: any) => void;
	handleSaveRow: (rowId: any) => Promise<void>;
	handleResetRow: (rowId: any) => void;
	/** Takes in the rows of a (re)load: changes that are not saved are put back on them */
	resetTracking: (rows: any[]) => void;
}

export interface UseEditableRowsOptions {
	setData: React.Dispatch<React.SetStateAction<any[]>>;
	/** Persists the changed cells of one row */
	saveRecord: (rowId: any, changes: any) => Promise<void>;
	/** Notified when a save fails (e.g. show a toast) */
	onSaveError?: (error: Error) => void;
}

/**
 * Change tracking for inline-editable columns: per-row dirty state,
 * optimistic cell updates, save and reset.
 */
export function useEditableRows({ setData, saveRecord, onSaveError }: UseEditableRowsOptions): EditableRowsApi {
	const [changedRows, setChangedRows] = useState<Map<any, any>>(new Map());
	const [savingRows, setSavingRows] = useState<Set<any>>(new Set());
	// Read after a request, when the state of the render that sent it is old
	const changes = useRef(changedRows);
	const saving = useRef(savingRows);
	const originals = useRef<Map<any, any>>(new Map());

	/** Set the changed cells of a row (none: the row is clean). */
	const setChanges = (rowId: any, cells: Record<string, any>) => {
		const next = new Map(changes.current);
		if (Object.keys(cells).length > 0) next.set(rowId, cells);
		else next.delete(rowId);
		changes.current = next;
		setChangedRows(next);
	};

	const setSaving = (rowId: any, isSaving: boolean) => {
		const next = new Set(saving.current);
		if (isSaving) next.add(rowId);
		else next.delete(rowId);
		saving.current = next;
		setSavingRows(next);
	};

	const resetTracking = (rows: any[]) => {
		originals.current = new Map(rows.map(row => [rowKeyOf(row), row]));
		if (rows.some(row => changes.current.has(rowKeyOf(row)))) {
			setData(rows.map(row => ({ ...row, ...changes.current.get(rowKeyOf(row)) })));
		}
	};

	const handleCellChange = (rowId: any, columnName: string, newValue: any) => {
		// Optimistic UI update
		setData(prevData => prevData.map(row => (rowKeyOf(row) === rowId ? { ...row, [columnName]: newValue } : row)));
		setChanges(rowId, { ...changes.current.get(rowId), [columnName]: newValue });
	};

	const handleSaveRow = async (rowId: any) => {
		const saved = changes.current.get(rowId);
		if (!saved || saving.current.has(rowId)) return;

		setSaving(rowId, true);
		try {
			await saveRecord(rowId, saved);

			// The saved cells become the new original; what was typed meanwhile is still to be saved
			const original = originals.current.get(rowId);
			if (original) originals.current.set(rowId, { ...original, ...saved });
			const left = Object.entries(changes.current.get(rowId) ?? {}).filter(
				([name, value]) => value !== saved[name],
			);
			setChanges(rowId, Object.fromEntries(left));
		} catch (err) {
			console.error('Error saving row:', err);
			onSaveError?.(err instanceof Error ? err : new Error(String(err)));
		} finally {
			setSaving(rowId, false);
		}
	};

	const handleResetRow = (rowId: any) => {
		const original = originals.current.get(rowId);
		if (!original || saving.current.has(rowId)) return;

		setData(prevData => prevData.map(row => (rowKeyOf(row) === rowId ? { ...original } : row)));
		setChanges(rowId, {});
	};

	return { changedRows, savingRows, handleCellChange, handleSaveRow, handleResetRow, resetTracking };
}
