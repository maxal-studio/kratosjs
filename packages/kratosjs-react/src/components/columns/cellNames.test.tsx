import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ImageColumnComponent } from './ImageColumnComponent';
import { VideoColumnComponent } from './VideoColumnComponent';
import { MediaColumnComponent } from './MediaColumnComponent';
import { ToggleColumnComponent } from './ToggleColumnComponent';
import { CheckboxColumnComponent } from './CheckboxColumnComponent';
import { SelectColumnComponent } from './SelectColumnComponent';
import { ModalDrawer } from '../ModalDrawer';
import { ResourceModalProvider } from '../../contexts/ResourceModalContext';

afterEach(() => vi.restoreAllMocks());

const cell = { rowIndex: 0, rowName: 'Ann' };

describe('pictures in cells', () => {
	it.each([
		['image', ImageColumnComponent, { clickable: true }],
		['video', VideoColumnComponent, {}],
		['media', MediaColumnComponent, {}],
	])('%s: a named button opens a dialog that Escape closes, not the drawer below', async (_type, Column, extra) => {
		vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
		const user = userEvent.setup();
		const closeDrawer = vi.fn();
		render(
			<ResourceModalProvider>
				<ModalDrawer isOpen onClose={closeDrawer} title="Customer">
					<Column
						{...cell}
						column={{ name: 'file', label: 'Photo', previewTitle: 'Look', ...extra } as any}
						record={{ file: 'https://cdn.test/a.bin' }}
					/>
				</ModalDrawer>
			</ResourceModalProvider>,
		);
		const button = screen.getByRole('button', { name: 'Photo, Ann' });
		button.focus();
		await user.keyboard('{Enter}');
		expect(screen.getByRole('dialog', { name: 'Look' })).toHaveFocus();
		await user.keyboard('{Escape}');
		expect(screen.queryByRole('dialog', { name: 'Look' })).toBeNull();
		expect(closeDrawer).not.toHaveBeenCalled();
		expect(button).toHaveFocus();
	});
});

describe('controls in cells', () => {
	it('are named by their column and row', () => {
		const record = { on: true };
		const column = { name: 'on', label: 'Active' } as any;
		render(
			<>
				<ToggleColumnComponent {...cell} column={column} record={record} />
				<CheckboxColumnComponent {...cell} column={column} record={record} />
			</>,
		);
		expect(screen.getByRole('switch', { name: 'Active, Ann' })).toBeChecked();
		expect(screen.getByRole('checkbox', { name: 'Active, Ann' })).toBeChecked();
	});

	it.each([
		[null, ''],
		['old', 'old'],
		['b', 'B'],
	])('a select shows its own value, not the first option (%s)', (value, shown) => {
		const column = { name: 'kind', label: 'Kind', options: { a: 'A', b: 'B' } } as any;
		render(<SelectColumnComponent {...cell} column={column} record={{ kind: value }} />);
		const select = screen.getByRole('combobox', { name: 'Kind, Ann' }) as HTMLSelectElement;
		expect(select.selectedOptions[0].textContent).toBe(shown);
	});
});
