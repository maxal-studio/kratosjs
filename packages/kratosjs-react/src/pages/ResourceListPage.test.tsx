import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { ResourceListPage } from './ResourceListPage';
import { clearSchemaCache } from '../api/schemaCache';
import { ResourceModalProvider, useResourceModal } from '../contexts/ResourceModalContext';
import { TableRefreshProvider } from '../contexts/TableRefreshContext';
import { PanelMetadataProvider } from '../contexts/PanelMetadataContext';
import { FieldRegistryProvider } from '../contexts/FieldRegistryContext';
import { ToastProvider } from '../components/ui/Toast';
import { ConfirmProvider } from '../components/ui/ConfirmDialog';
import { currentUrl, fromList, restorePageUrl, useBackClosesDrawers, useOpenPage } from '../navigation/leaveDrawers';
import { useUnsavedChanges } from '../hooks/useUnsavedChanges';
import { useModalUrlSync } from '../hooks/useModalUrlSync';
import { mockFetch, RecordedRequest, restoreFetch } from '../test/mockFetch';

let requests: RecordedRequest[];
let go: ReturnType<typeof useNavigate>;
let openPage: (path: string) => void;
let closeRecord: () => void;
let showAgain: () => void;
let openLinked: () => void;
let drawers: () => unknown[];
let setUnsaved: (unsaved: boolean) => void;

beforeEach(() => {
	clearSchemaCache();
	window.history.replaceState(null, '', '/orders');
	requests = mockFetch([
		{
			match: /schema.*table|table.*schema/,
			body: {
				schema: {
					resource: 'orders',
					recordsPerPage: 10,
					paginate: true,
					columns: [{ name: 'name', label: 'Name', type: 'text' }],
					tabs: [
						{ key: 'late', label: 'Late' },
						{ key: 'paid', label: 'Paid' },
					],
					filters: [
						{ name: 'status', label: 'Status', type: 'select', options: { open: 'Open', done: 'Done' } },
					],
				},
			},
		},
		{
			match: '/list',
			body: { data: [{ id: 1, name: 'First' }], pagination: { page: 1, limit: 10, total: 1, pages: 1 } },
		},
	]);
});
afterEach(restoreFetch);

function Shell({ children }: { children: React.ReactNode }) {
	go = useNavigate();
	openPage = useOpenPage();
	const { modalStack, openModal, closeAllModals } = useResourceModal();
	openLinked = () => openModal('customers', 'view', '7', undefined, undefined, currentUrl());
	useModalUrlSync(modalStack);
	useBackClosesDrawers();
	drawers = () => modalStack;
	const [unsaved, setUnsavedInput] = React.useState(false);
	setUnsaved = setUnsavedInput;
	useUnsavedChanges(unsaved && modalStack.length > 0, 0);
	closeRecord = () => {
		restorePageUrl(modalStack);
		closeAllModals();
	};
	const [shown, setShown] = React.useState(0);
	showAgain = () => setShown(shown + 1);
	return <React.Fragment key={shown}>{children}</React.Fragment>;
}

function open(address: string) {
	window.history.replaceState(null, '', address);
	const page = <ResourceListPage apiBaseUrl="/api" resourceSlug="orders" resourceName="Order" pluralLabel="Orders" />;
	return render(
		<React.StrictMode>
			<BrowserRouter>
				<ToastProvider>
					<ConfirmProvider>
						<TableRefreshProvider>
							<ResourceModalProvider>
								<PanelMetadataProvider resources={[]} pages={[]}>
									<FieldRegistryProvider>
										<Shell>
											<Routes>
												<Route path="/orders/*" element={page} />
												<Route path="*" element={<p>Another page</p>} />
											</Routes>
										</Shell>
									</FieldRegistryProvider>
								</PanelMetadataProvider>
							</ResourceModalProvider>
						</TableRefreshProvider>
					</ConfirmProvider>
				</ToastProvider>
			</BrowserRouter>
		</React.StrictMode>,
	);
}

const lists = () => requests.filter(({ url }) => url.endsWith('/list')).map(({ body }) => body as any);
const address = () => window.location.pathname + window.location.search;
const selected = (name: string) => screen.getByRole('tab', { name }).getAttribute('aria-selected');

it('starts with what the address says', async () => {
	open('/orders?tab=late&filter.status=open&page=2');
	await screen.findByText('First');
	for (const list of lists()) expect(list).toMatchObject({ tab: 'late', page: 2, filters: { status: 'open' } });
	expect(selected('Late')).toBe('true');
});

it('the address follows the table without a new history entry', async () => {
	const user = userEvent.setup();
	open('/orders');
	await screen.findByText('First');
	const entries = window.history.length;
	await user.click(screen.getByRole('tab', { name: 'Late' }));
	expect(address()).toBe('/orders?tab=late');
	await user.selectOptions(screen.getByLabelText('Status'), 'done');
	expect(address()).toBe('/orders?filter.status=done');
	expect(window.history.length).toBe(entries);
});

it('the address and the table stay as they were around an open record', async () => {
	const user = userEvent.setup();
	open('/orders');
	await screen.findByText('First');
	await user.click(screen.getByRole('tab', { name: 'Late' }));

	act(() => void go('/orders/1'));
	expect(address()).toBe('/orders/1');
	act(() => closeRecord());
	expect(address()).toBe('/orders?tab=late');
	expect(selected('Late')).toBe('true');

	// Changed after the record was closed: Back leads to the list as it is now
	await user.click(screen.getByRole('tab', { name: 'Paid' }));
	expect(address()).toBe('/orders?tab=paid');
	await act(async () => {
		window.history.back();
		await new Promise(resolve => setTimeout(resolve, 50));
	});
	expect(selected('Paid')).toBe('true');
	expect(address()).toBe('/orders?tab=paid');
});

it('Back from another page shows the same rows again', async () => {
	const user = userEvent.setup();
	open('/orders');
	await screen.findByText('First');
	await user.click(screen.getByRole('tab', { name: 'Late' }));
	act(() => openPage('/dashboard'));
	await screen.findByText('Another page');
	act(() => window.history.back());
	await waitFor(() => expect(selected('Late')).toBe('true'));
	expect(address()).toBe('/orders?tab=late');
	expect(lists().at(-1)).toMatchObject({ tab: 'late' });
});

it('a link to the same list with another address starts the table anew', async () => {
	const user = userEvent.setup();
	open('/orders?tab=late');
	await screen.findByText('First');
	act(() => openPage('/orders?tab=paid'));
	await waitFor(() => expect(selected('Paid')).toBe('true'));
	expect(address()).toBe('/orders?tab=paid');
	await user.click(await screen.findByRole('tab', { name: 'Late' }));

	// The menu entry: the list as it starts
	act(() => openPage('/orders'));
	await waitFor(() => expect(selected('All')).toBe('true'));
	expect(address()).toBe('/orders');
});

const openRecord = (id: number) => act(() => void go(`/orders/${id}`, fromList()));
const back = () =>
	act(async () => {
		window.history.back();
		await new Promise(resolve => setTimeout(resolve, 50));
	});

it('shown again without a navigation (a new sign-in), it keeps what the address says', async () => {
	const user = userEvent.setup();
	open('/orders');
	await screen.findByText('First');
	await user.click(screen.getByRole('tab', { name: 'Late' }));
	act(() => showAgain());
	await screen.findByText('First');
	expect(address()).toBe('/orders?tab=late');
	expect(selected('Late')).toBe('true');
});

it('Back from a record leads to the list, also after a record that another page opened', async () => {
	open('/orders');
	await screen.findByText('First');
	openRecord(1);
	act(() => closeRecord());
	act(() => openPage('/dashboard'));
	await screen.findByText('Another page');
	act(() => void go('/orders/9'));
	await screen.findByText('First');
	act(() => closeRecord());
	openRecord(3);
	await back();
	expect(address()).toBe('/orders');
});

it('several records opened from the list add one entry', async () => {
	open('/orders');
	await screen.findByText('First');
	openRecord(1);
	act(() => closeRecord());
	const entries = window.history.length;
	openRecord(2);
	act(() => closeRecord());
	openRecord(3);
	expect(window.history.length).toBe(entries);
});

it('the address and the table agree on every step back', async () => {
	const user = userEvent.setup();
	open('/orders');
	await screen.findByText('First');
	openRecord(1);
	act(() => closeRecord());
	await user.click(screen.getByRole('tab', { name: 'Late' }));
	act(() => openPage('/dashboard'));
	await screen.findByText('Another page');
	for (let i = 0; i < 2; i++) {
		await back();
		await screen.findByText('First');
		expect(address() === '/orders?tab=late').toBe(selected('Late') === 'true');
	}
});

describe('Back above a form with changes', () => {
	const changedForm = async (user: ReturnType<typeof userEvent.setup>) => {
		open('/orders');
		await screen.findByText('First');
		act(() => void go('/orders/create', fromList()));
		act(() => setUnsaved(true));
		await back();
		return user.click.bind(user);
	};

	it('asks, and stays with the form', async () => {
		const click = await changedForm(userEvent.setup());
		expect(address()).toBe('/orders');
		await click(await screen.findByRole('button', { name: 'Keep editing' }));
		expect(drawers()).toHaveLength(1);
		expect(address()).toBe('/orders/create');
		// and asks the next time too
		await back();
		expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
	});

	it('or leaves it', async () => {
		const click = await changedForm(userEvent.setup());
		await click(await screen.findByRole('button', { name: 'Discard' }));
		await waitFor(() => expect(drawers()).toHaveLength(0));
		expect(address()).toBe('/orders');
	});
});

it('Back closes a record of another resource and stays on the page it was opened on', async () => {
	open('/elsewhere');
	act(() => void go('/orders?tab=late'));
	await screen.findByText('First');
	act(() => openLinked());
	expect(address()).toBe('/customers/7');
	await back();
	expect(drawers()).toHaveLength(0);
	expect(address()).toBe('/orders?tab=late');
	expect(screen.getByText('First')).toBeInTheDocument();
	// closed with its button and opened again it adds one entry
	for (let i = 0; i < 3; i++) {
		act(() => openLinked());
		act(() => closeRecord());
		expect(address()).toBe('/orders?tab=late');
	}
	await back();
	await back();
	expect(address()).toBe('/elsewhere');
});

it.each(['a/b c', '100%', 'red~ann'])('opens the record whose key is %s from its address', async key => {
	open(`/orders/${encodeURIComponent(key)}`);
	await waitFor(() => expect(drawers()).toMatchObject([{ mode: 'view', recordId: key }]));
});
