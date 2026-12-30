import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { FieldRegistryProvider } from '../contexts/FieldRegistryContext';
import { ResourceModalProvider } from '../contexts/ResourceModalContext';
import { PanelMetadataProvider } from '../contexts/PanelMetadataContext';
import { TableRefreshProvider, useTableRefresh } from '../contexts/TableRefreshContext';
import { clearSchemaCache } from '../api/schemaCache';
import { mockFetch, restoreFetch, type MockRoute } from '../test/mockFetch';
import { ConfirmProvider } from './ui/ConfirmDialog';
import { ToastProvider } from './ui/Toast';
import { ResourceModalRenderer } from './ResourceModalRenderer';

const API = 'http://api.test/admin';
const form = { type: 'form', components: [{ type: 'text-input', name: 'name', label: 'Name' }] };
const routes: MockRoute[] = [
	{ match: '/users/schema/form', body: { schema: form, resource: 'User' } },
	{
		match: '/users/relations',
		body: {
			relations: [
				{ name: 'posts', resourceSlug: 'posts', label: 'Post', pluralLabel: 'Posts', foreignKey: 'author' },
			],
		},
	},
	{ match: '/bulk-delete', method: 'POST', body: { success: true } },
	{ match: '/users/1', body: { data: { id: '1', name: 'Ada' }, metadata: { recordTitle: 'Ada' } } },
];

const refreshed = vi.fn();
function List() {
	const { registerRefresh } = useTableRefresh();
	React.useEffect(() => registerRefresh('users', refreshed), [registerRefresh]);
	return null;
}

const show = () =>
	render(
		<MemoryRouter>
			<ToastProvider>
				<ConfirmProvider>
					<PanelMetadataProvider resources={[{ slug: 'users', label: 'User' } as any]} pages={[]}>
						<ResourceModalProvider>
							<TableRefreshProvider>
								<FieldRegistryProvider>
									<List />
									<ResourceModalRenderer
										modal={{ resource: 'users', mode: 'view', recordId: '1', depth: 0 }}
										apiBaseUrl={API}
										onClose={vi.fn()}
										onCloseAll={vi.fn()}
									/>
								</FieldRegistryProvider>
							</TableRefreshProvider>
						</ResourceModalProvider>
					</PanelMetadataProvider>
				</ConfirmProvider>
			</ToastProvider>
		</MemoryRouter>,
	);

beforeEach(() => {
	clearSchemaCache();
	refreshed.mockClear();
});
afterEach(() => restoreFetch());

it('deleting the record refreshes the list behind', async () => {
	mockFetch(routes);
	show();
	await userEvent.click(await screen.findByRole('button', { name: 'Delete' }));
	await userEvent.click((await screen.findAllByRole('button', { name: 'Delete' })).at(-1)!);
	await waitFor(() => expect(refreshed).toHaveBeenCalled());
});

it('a relation whose table cannot be loaded says why, and can be tried again', async () => {
	const requests = mockFetch([
		{ match: '/posts/schema/table', status: 500, body: { message: 'No posts today' } },
		...routes,
	]);
	show();
	await userEvent.click(await screen.findByRole('tab', { name: 'Posts' }));
	expect(await screen.findByText('No posts today')).toBeInTheDocument();
	const asked = () => requests.filter(request => request.url.includes('/posts/schema/table')).length;
	const before = asked();
	await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
	await waitFor(() => expect(asked()).toBeGreaterThan(before));
});

it('a drawer whose form cannot be loaded stays open with the reason', async () => {
	mockFetch([{ match: '/users/schema/form', status: 500, body: { message: 'Schema broken' } }]);
	show();
	expect(await screen.findByText('Schema broken')).toBeInTheDocument();
	expect(screen.getByRole('dialog', { name: 'User' })).toBeInTheDocument();
});

const withSchema = (schema: object, data: object, metadata: object = {}) =>
	mockFetch([
		{ match: '/users/schema/form', body: { schema: { ...form, components: [], ...schema }, resource: 'User' } },
		{ match: '/users/relations', body: { relations: [] } },
		{ match: '/users/1', body: { data, metadata } },
	]);

it('a resource without a form shows the columns of its list', async () => {
	const requests = withSchema(
		{
			viewColumns: [
				{ type: 'text', name: 'hash', label: 'Checksum', limit: 5 },
				{ type: 'text', name: 'active' },
				{ type: 'textinput', name: 'stock', label: 'Stock' },
				{ type: 'text', name: 'email', label: 'Email', masked: { reveal: {} } },
				{ type: 'text', name: 'note', label: 'Note' },
			],
		},
		{
			id: '1',
			hash: 'abcdefghij',
			active: false,
			stock: 3,
			email: { masked: true, value: 'a***@x.test' },
			note: null,
		},
	);
	show();
	// The whole text, not the list's five letters
	expect(await screen.findByText('abcdefghij')).toBeInTheDocument();
	expect(screen.getByText('Checksum:')).toBeInTheDocument();
	expect(screen.getByText('active:')).toBeInTheDocument();
	expect(screen.getByText('No')).toBeInTheDocument();
	expect(screen.getByText('3')).toBeInTheDocument();
	expect(screen.queryByRole('textbox')).toBeNull();
	expect(screen.getByText('-')).toBeInTheDocument();
	expect(screen.queryByText('No fields to display')).toBeNull();
	expect(requests.some(request => /\/users\/1\?.*view=1/.test(request.url))).toBe(true);
});

it("a resource with view() shows those fields, not the form's", async () => {
	withSchema(
		{
			components: form.components,
			view: { type: 'form', components: [{ type: 'text-input', name: 'ip', label: 'Address' }] },
		},
		{ id: '1', ip: '10.0.0.1' },
	);
	show();
	expect(await screen.findByText('10.0.0.1')).toBeInTheDocument();
	expect(screen.queryByText('Name')).toBeNull();
});
