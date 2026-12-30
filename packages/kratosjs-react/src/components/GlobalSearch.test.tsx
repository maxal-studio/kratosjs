import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { PanelMetadataProvider } from '../contexts/PanelMetadataContext';
import { ResourceModalProvider, useResourceModal } from '../contexts/ResourceModalContext';
import { mockFetch, restoreFetch } from '../test/mockFetch';
import { GlobalSearch } from './GlobalSearch';
import { ModalDrawer } from './ModalDrawer';

const entry = (label: string, extra: object = {}): any => ({
	slug: label.toLowerCase(),
	label,
	pluralLabel: label,
	navigationGroup: 'Shop',
	...extra,
});
const resources = [entry('Orders'), entry('Payments'), entry('Hidden', { hidden: true })];
const record = (title: string) => ({
	customers: { label: 'Customer', pluralLabel: 'Customers', results: [{ _id: '7', title, record: {} }] },
});

let modals: ReturnType<typeof useResourceModal>;
function Probe() {
	modals = useResourceModal();
	const top = modals.modalStack[modals.modalStack.length - 1];
	return (
		<>
			<output>{useLocation().pathname}</output>
			{top && (
				<ModalDrawer isOpen onClose={modals.closeModal} title={`${top.mode} ${top.resource}`}>
					<input aria-label="field" />
				</ModalDrawer>
			)}
		</>
	);
}

const show = (props: object = {}) =>
	render(
		<MemoryRouter initialEntries={['/start']}>
			<PanelMetadataProvider resources={resources} pages={[]}>
				<ResourceModalProvider>
					<GlobalSearch apiBaseUrl="/api" {...props} />
					<Probe />
					<main tabIndex={-1} />
				</ResourceModalProvider>
			</PanelMetadataProvider>
		</MemoryRouter>,
	);
const shortcut = () => fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
const type = async (text: string) => {
	const input = await screen.findByRole('combobox');
	fireEvent.change(input, { target: { value: text } });
	return input;
};
const titles = () => screen.queryAllByRole('option').map(option => option.textContent);
const selected = () => screen.queryByRole('option', { selected: true })?.textContent;

afterEach(() => {
	restoreFetch();
	window.history.replaceState(null, '', '/');
});

describe('pages of the menu', () => {
	it('are found without asking the server, and Enter opens the first', async () => {
		const requests = mockFetch([]);
		show({ recordsAvailable: false });
		shortcut();
		const input = await type('ord');
		expect(titles()).toEqual(['OrdersShop']);
		expect(input).toHaveFocus();
		expect(input.getAttribute('aria-activedescendant')).toBe(screen.getByRole('option').id);
		await userEvent.keyboard('{Enter}');
		expect(screen.getByRole('status', { hidden: true })).toHaveTextContent('/orders');
		expect(screen.queryByRole('dialog')).toBeNull();
		await waitFor(() => expect(document.querySelector('main')).toHaveFocus());
		await afterPause();
		expect(requests).toEqual([]);
	});

	it('leave out hidden entries', async () => {
		show({ recordsAvailable: false });
		shortcut();
		await type('hidden');
		expect(titles()).toEqual([]);
		expect(screen.getAllByText('No results for “hidden”').length).toBeGreaterThan(0);
	});

	it('opened above a record: the record closes and Back leads to the page under it', async () => {
		window.history.replaceState(null, '', '/customers/7');
		show({ recordsAvailable: false });
		act(() => modals.openModal('customers', 'view', '7', undefined, undefined, '/start'));
		shortcut();
		await type('pay');
		await userEvent.keyboard('{Enter}');
		expect(modals.modalStack).toEqual([]);
		expect(window.location.pathname).toBe('/start');
		await waitFor(() => expect(document.querySelector('main')).toHaveFocus());
	});
});

describe('records', () => {
	it('arrive below the pages and do not move the selection', async () => {
		mockFetch([{ match: '/global-search', body: record('Payton') }]);
		show();
		shortcut();
		await type('pay');
		expect(titles()).toEqual(['PaymentsShop']);
		await waitFor(() => expect(titles()).toEqual(['PaymentsShop', 'PaytonCustomer']));
		expect(selected()).toBe('PaymentsShop');
		await userEvent.keyboard('{ArrowDown}');
		expect(selected()).toBe('PaytonCustomer');
		await userEvent.keyboard('{Enter}');
		expect(modals.modalStack[0]).toMatchObject({ resource: 'customers', recordId: '7', originUrl: '/' });
	});

	it('of an older text are never shown for a newer one', async () => {
		let release: (() => void) | undefined;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: string, init: RequestInit) => {
				const { query } = JSON.parse(init.body as string);
				if (query === 'old') await new Promise<void>(resolve => (release = resolve));
				return new Response(JSON.stringify(record(query)), { status: 200 });
			}),
		);
		show();
		shortcut();
		await type('old');
		await waitFor(() => expect(release).toBeDefined());
		await type('new');
		await waitFor(() => expect(titles()).toEqual(['newCustomer']));
		await act(async () => release!());
		expect(titles()).toEqual(['newCustomer']);
	});

	it('that could not be searched are not called "no results"', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		mockFetch([{ match: '/global-search', status: 500, body: {} }]);
		show();
		shortcut();
		await type('zzz');
		expect((await screen.findAllByText(/could not be searched/)).length).toBeGreaterThan(0);
		expect(screen.queryByText(/No results/)).toBeNull();
	});
});

describe('the shortcut', () => {
	it('does nothing above a form, which would lose its input', () => {
		show();
		act(() => modals.openModal('orders', 'edit', '1'));
		shortcut();
		expect(screen.queryByRole('combobox')).toBeNull();
	});

	it('Escape closes the search only, and the focus goes back', async () => {
		show();
		act(() => modals.openModal('orders', 'view', '1'));
		screen.getByLabelText('field').focus();
		shortcut();
		expect(await screen.findByRole('combobox')).toHaveFocus();
		await userEvent.keyboard('{Escape}');
		expect(screen.queryByRole('combobox')).toBeNull();
		expect(modals.modalStack).toHaveLength(1);
		expect(screen.getByLabelText('field')).toHaveFocus();
	});
});

/** Longer than the pause before records are asked for. */
const afterPause = () => act(() => new Promise(resolve => setTimeout(resolve, 350)));
