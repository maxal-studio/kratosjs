import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { TableBlockRenderer } from './TableBlockRenderer';
import { ResourceModalProvider } from '../../contexts/ResourceModalContext';
import { clearSchemaCache } from '../../api/schemaCache';
import { mockFetch, restoreFetch, type RecordedRequest } from '../../test/mockFetch';

/**
 * Gamnoid #5 (client): a resource TableBlock (e.g. returned by a FormBlock's onSubmit) uses
 * the resource's own table schema and list, limited to the block's records.
 */
const API = 'http://api.test/admin';

describe('TableBlockRenderer for a resource', () => {
	let requests: RecordedRequest[];

	beforeEach(() => {
		clearSchemaCache();
		localStorage.clear();
		requests = mockFetch([
			{
				match: '/accounts/schema/table',
				body: {
					resource: 'accounts',
					schema: { columns: [{ name: 'email', label: 'Email', type: 'text' }], actions: [] },
					canCreate: true,
					canEdit: true,
					canDelete: false,
					canView: true,
				},
			},
			{
				match: '/accounts/list',
				body: {
					data: [{ id: 7, email: 'a@example.com' }],
					pagination: { page: 1, limit: 10, total: 1, pages: 1, hasNext: false, hasPrev: false },
				},
			},
		]);
	});

	afterEach(() => restoreFetch());

	it("loads the resource's table and lists only the block's records", async () => {
		render(
			<MemoryRouter>
				<ResourceModalProvider>
					<TableBlockRenderer
						block={{ type: 'table', resource: 'accounts', recordIds: [7], recordKey: 'id' }}
						apiBaseUrl={API}
					/>
				</ResourceModalProvider>
			</MemoryRouter>,
		);
		expect(await screen.findByText('a@example.com')).toBeInTheDocument();
		const list = requests.find(r => r.url.endsWith('/accounts/list'));
		await waitFor(() => expect(list).toBeDefined());
		expect((list!.body as any).filters).toEqual({ id: [7] });
	});

	it('an empty recordIds list shows no rows and lists nothing (the list drops empty filters)', async () => {
		render(
			<MemoryRouter>
				<ResourceModalProvider>
					<TableBlockRenderer
						block={{ type: 'table', resource: 'accounts', recordIds: [], recordKey: 'id' }}
						apiBaseUrl={API}
					/>
				</ResourceModalProvider>
			</MemoryRouter>,
		);
		// Give a list request the time to happen
		await new Promise(resolve => setTimeout(resolve, 50));
		expect(screen.queryByText('a@example.com')).not.toBeInTheDocument();
		expect(requests.some(r => r.url.endsWith('/accounts/list'))).toBe(false);
	});
});
