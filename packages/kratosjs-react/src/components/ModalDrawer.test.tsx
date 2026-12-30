import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ResourceModalProvider } from '../contexts/ResourceModalContext';
import { ConfirmProvider } from './ui/ConfirmDialog';
import { ModalDrawer } from './ModalDrawer';

// The backdrop is the transparent overlay behind the panel (aria-hidden). It is the
// only element carrying the `transition-opacity` class.
function getBackdrop(container: HTMLElement): HTMLElement {
	const el = container.querySelector('.transition-opacity');
	if (!el) throw new Error('backdrop not found');
	return el as HTMLElement;
}

function renderDrawer(props: Partial<React.ComponentProps<typeof ModalDrawer>>) {
	return render(
		<ResourceModalProvider>
			<ModalDrawer isOpen onClose={() => {}} title="Test" depth={1} {...props}>
				<div>body</div>
			</ModalDrawer>
		</ResourceModalProvider>,
	);
}

describe('ModalDrawer backdrop', () => {
	it('closes the whole stack on backdrop click by default', async () => {
		const user = userEvent.setup();
		const onClose = vi.fn();
		const onCloseAll = vi.fn();
		const { container } = renderDrawer({ onClose, onCloseAll });

		await user.click(getBackdrop(container));

		expect(onCloseAll).toHaveBeenCalledTimes(1);
		expect(onClose).not.toHaveBeenCalled();
	});

	it('closes only this modal on backdrop click when backdropClosesAll is false (action modals)', async () => {
		const user = userEvent.setup();
		const onClose = vi.fn();
		const onCloseAll = vi.fn();
		const { container } = renderDrawer({ onClose, onCloseAll, backdropClosesAll: false });

		await user.click(getBackdrop(container));

		expect(onClose).toHaveBeenCalledTimes(1);
		expect(onCloseAll).not.toHaveBeenCalled();
	});
});

describe('unsaved input', () => {
	const show = (unsaved: boolean, onClose: () => void, onCloseAll?: () => void) =>
		render(
			<ConfirmProvider>
				<ResourceModalProvider>
					<ModalDrawer isOpen onClose={() => {}} title="Below" unsaved={unsaved}>
						<div />
					</ModalDrawer>
					<ModalDrawer isOpen onClose={onClose} onCloseAll={onCloseAll} title="Top" depth={1}>
						<button>inside</button>
					</ModalDrawer>
				</ResourceModalProvider>
			</ConfirmProvider>,
		);

	it('is asked about before it is thrown away, only by what would close its drawer', async () => {
		const [onClose, onCloseAll] = [vi.fn(), vi.fn()];
		show(true, onClose, onCloseAll);
		await userEvent.keyboard('{Escape}');
		expect(onClose).toHaveBeenCalledTimes(1);

		await userEvent.click(screen.getByRole('button', { name: /close all/i }));
		await userEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
		expect(onCloseAll).not.toHaveBeenCalled();
		await userEvent.click(screen.getByRole('button', { name: /close all/i }));
		await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
		expect(onCloseAll).toHaveBeenCalledTimes(1);
	});

	it('is not asked about when there is none', async () => {
		const onCloseAll = vi.fn();
		show(false, vi.fn(), onCloseAll);
		await userEvent.click(screen.getByRole('button', { name: /close all/i }));
		expect(onCloseAll).toHaveBeenCalledTimes(1);
	});
});

it('the page stays locked until the last drawer is closed', () => {
	const drawers = (depths: number[]) => (
		<ResourceModalProvider>
			{depths.map(depth => (
				<ModalDrawer key={depth} isOpen onClose={() => {}} title="Test" depth={depth}>
					<div />
				</ModalDrawer>
			))}
		</ResourceModalProvider>
	);
	const { rerender } = render(drawers([0, 1]));
	rerender(drawers([0]));
	expect(document.body.style.overflow).toBe('hidden');
	rerender(drawers([]));
	expect(document.body.style.overflow).toBe('');
});
