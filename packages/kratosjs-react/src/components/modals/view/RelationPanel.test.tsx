import { afterEach, beforeEach, expect, it } from 'vitest';
import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { RelationPanel } from './RelationPanel';
import { ResourceModalProvider } from '../../../contexts/ResourceModalContext';
import { PanelMetadataProvider } from '../../../contexts/PanelMetadataContext';
import { FieldRegistryProvider } from '../../../contexts/FieldRegistryContext';
import { ToastProvider } from '../../ui/Toast';
import { ConfirmProvider } from '../../ui/ConfirmDialog';
import { mockFetch, RecordedRequest, restoreFetch } from '../../../test/mockFetch';

let requests: RecordedRequest[];
beforeEach(() => {
	requests = mockFetch([
		{
			match: '/list',
			body: {
				data: [{ id: 1, name: 'First', paid: true }],
				pagination: { page: 1, limit: 10, total: 1, pages: 1 },
			},
		},
	]);
});
afterEach(restoreFetch);

const schema = {
	canCreate: true,
	canEdit: true,
	canDelete: true,
	canView: true,
	columns: [
		{ name: 'name', label: 'Name', type: 'textinput' },
		{ name: 'paid', label: 'Paid', type: 'toggle' },
	],
	headerActions: [{ type: 'action', name: 'export', label: 'Export' }],
	bulkActions: [{ type: 'bulk-action', name: 'delete', label: 'Delete selected' }],
	tabs: [
		{ key: 'late', label: 'Late', default: true },
		{ key: 'done', label: 'Done' },
	],
} as any;

async function show(relation: Record<string, unknown>) {
	render(
		<MemoryRouter>
			<ToastProvider>
				<ConfirmProvider>
					<ResourceModalProvider>
						<PanelMetadataProvider resources={[]} pages={[]}>
							<FieldRegistryProvider>
								<RelationPanel
									relation={
										{ name: 'orders', label: 'Order', resourceSlug: 'orders', ...relation } as any
									}
									schema={schema}
									onRetry={() => {}}
									apiBaseUrl="/api"
									parentResourceSlug="customers"
									parentRecordId="5"
									refreshKey={0}
									depth={0}
									onAddRelation={() => {}}
								/>
							</FieldRegistryProvider>
						</PanelMetadataProvider>
					</ResourceModalProvider>
				</ConfirmProvider>
			</ToastProvider>
		</MemoryRouter>,
	);
	await screen.findAllByRole('checkbox');
}
const tabsSent = () => new Set(requests.map(({ body }) => (body as any).tab));

it('a relation can be edited and opens on the default tab', async () => {
	await show({});
	expect(await screen.findByDisplayValue('First')).toBeTruthy();
	expect(screen.getByRole('button', { name: /Add/ })).toBeTruthy();
	expect(screen.getByRole('button', { name: 'Export' })).toBeTruthy();
	expect(tabsSent()).toEqual(new Set(['late']));
});

it('a read-only relation shows values and offers no change', async () => {
	await show({ readOnly: true, headerActions: false });
	expect(await screen.findByText('First')).toBeTruthy();
	expect(screen.getByText('Yes')).toBeTruthy();
	expect(screen.queryByRole('textbox', { name: /First|Name/ })).toBeNull();
	expect(screen.queryByRole('switch')).toBeNull();
	expect(screen.queryByRole('button', { name: /Add/ })).toBeNull();
	expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
});

it('opens on the tab the relation names', async () => {
	await show({ tab: 'done' });
	expect(tabsSent()).toEqual(new Set(['done']));
});

it('opens on "All" with tab null, and on the default tab when the named one is gone', async () => {
	await show({ tab: null });
	expect(tabsSent()).toEqual(new Set([undefined]));
	requests.length = 0;
	document.body.innerHTML = '';
	await show({ tab: 'gone' });
	expect(tabsSent()).toEqual(new Set(['late']));
});
