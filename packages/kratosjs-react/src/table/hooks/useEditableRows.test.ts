import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { useEditableRows } from './useEditableRows';

const initialRows = [
	{ id: 1, name: 'Jane' },
	{ id: 2, name: 'Bob' },
];

function setup(saveRecord = vi.fn().mockResolvedValue(undefined), onSaveError?: (e: Error) => void) {
	const hook = renderHook(() => {
		const [data, setData] = useState(initialRows);
		const editable = useEditableRows({ setData, saveRecord, onSaveError });
		return { data, editable };
	});
	act(() => hook.result.current.editable.resetTracking(initialRows));
	return hook;
}

describe('useEditableRows', () => {
	it('tracks cell changes optimistically', () => {
		const hook = setup();
		act(() => hook.result.current.editable.handleCellChange(1, 'name', 'Janet'));

		expect(hook.result.current.data.find(r => r.id === 1)?.name).toBe('Janet');
		expect(hook.result.current.editable.changedRows.get(1)).toEqual({ name: 'Janet' });
	});

	it('saves only the changed cells and clears the dirty state', async () => {
		const saveRecord = vi.fn().mockResolvedValue(undefined);
		const hook = setup(saveRecord);

		act(() => hook.result.current.editable.handleCellChange(1, 'name', 'Janet'));
		await act(() => hook.result.current.editable.handleSaveRow(1));

		expect(saveRecord).toHaveBeenCalledWith(1, { name: 'Janet' });
		expect(hook.result.current.editable.changedRows.has(1)).toBe(false);
	});

	it('reset restores the original row values', () => {
		const hook = setup();
		act(() => hook.result.current.editable.handleCellChange(2, 'name', 'Robert'));
		expect(hook.result.current.data.find(r => r.id === 2)?.name).toBe('Robert');

		act(() => hook.result.current.editable.handleResetRow(2));
		expect(hook.result.current.data.find(r => r.id === 2)?.name).toBe('Bob');
		expect(hook.result.current.editable.changedRows.has(2)).toBe(false);
	});

	it('reports save failures and keeps the dirty state', async () => {
		const onSaveError = vi.fn();
		const saveRecord = vi.fn().mockRejectedValue(new Error('boom'));
		const hook = setup(saveRecord, onSaveError);

		act(() => hook.result.current.editable.handleCellChange(1, 'name', 'Janet'));
		await act(() => hook.result.current.editable.handleSaveRow(1));

		expect(onSaveError).toHaveBeenCalled();
		expect(hook.result.current.editable.changedRows.has(1)).toBe(true);
	});

	it('puts unsaved changes back on the rows of a reload, and resets to what was loaded', () => {
		const hook = setup();
		act(() => hook.result.current.editable.handleCellChange(1, 'name', 'Janet'));
		act(() => hook.result.current.editable.resetTracking([{ id: 1, name: 'Jane (server)' }]));
		expect(hook.result.current.data).toEqual([{ id: 1, name: 'Janet' }]);
		expect(hook.result.current.editable.changedRows.get(1)).toEqual({ name: 'Janet' });

		act(() => hook.result.current.editable.handleResetRow(1));
		expect(hook.result.current.data).toEqual([{ id: 1, name: 'Jane (server)' }]);
	});

	it('keeps what was typed while a save ran, and is busy until it ends', async () => {
		let finish = () => {};
		const saveRecord = vi.fn(() => new Promise<void>(resolve => (finish = resolve)));
		const hook = setup(saveRecord as any);
		act(() => hook.result.current.editable.handleCellChange(1, 'name', 'Janet'));
		act(() => hook.result.current.editable.handleCellChange(1, 'city', 'Tirana'));
		let save = Promise.resolve();
		act(() => {
			save = hook.result.current.editable.handleSaveRow(1);
		});
		expect(hook.result.current.editable.savingRows.has(1)).toBe(true);
		act(() => hook.result.current.editable.handleCellChange(1, 'name', 'Janette'));
		await act(async () => {
			finish();
			await save;
		});
		expect(hook.result.current.editable.savingRows.has(1)).toBe(false);
		expect(hook.result.current.editable.changedRows.get(1)).toEqual({ name: 'Janette' });
		act(() => hook.result.current.editable.handleResetRow(1));
		expect(hook.result.current.data[0]).toMatchObject({ name: 'Janet', city: 'Tirana' });
	});

	it('does nothing when saving a row without changes', async () => {
		const saveRecord = vi.fn();
		const hook = setup(saveRecord);
		await act(() => hook.result.current.editable.handleSaveRow(1));
		expect(saveRecord).not.toHaveBeenCalled();
	});
});
