import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { TableRenderer } from './TableRenderer';
import { ResourceModalProvider, useResourceModal } from '../contexts/ResourceModalContext';
import { PanelMetadataProvider } from '../contexts/PanelMetadataContext';
import { FieldRegistryProvider } from '../contexts/FieldRegistryContext';
import { ToastProvider } from '../components/ui/Toast';
import { ConfirmProvider } from '../components/ui/ConfirmDialog';
import { ModalDrawer } from '../components/ModalDrawer';
import { mockFetch, MockRoute, RecordedRequest, restoreFetch } from '../test/mockFetch';

const API = 'http://api.test/admin';

const baseSchema = {
	resource: 'users',
	searchable: true,
	paginate: true,
	recordsPerPage: 2,
	columns: [
		{ name: 'name', label: 'Name', type: 'text', sortable: true },
		{ name: 'quantity', label: 'Quantity', type: 'textinput', inputType: 'number' },
	],
	actions: [],
	bulkActions: [{ type: 'bulk-action', name: 'delete', label: 'Delete selected' }],
};

let users: Array<{ id: number; name: string; quantity: number | null }>;
let requests: RecordedRequest[];
let stackSize: number;

/** A list endpoint that pages and deletes over `users`. */
function serve(routes: MockRoute[] = []) {
	restoreFetch();
	requests = mockFetch([
		...routes,
		{
			match: '/list',
			body: (_url, init) => {
				const { page, perPage } = JSON.parse(init!.body as string);
				const pages = Math.ceil(users.length / perPage);
				return {
					data: users.slice((page - 1) * perPage, page * perPage),
					pagination: { page, limit: perPage, total: users.length, pages, hasNext: page < pages },
				};
			},
		},
		{
			match: '/bulk-delete',
			body: (_url, init) => {
				const { ids } = JSON.parse(init!.body as string);
				users = users.filter(user => !ids.includes(user.id));
				return { deleted: ids };
			},
		},
		{ match: '/update/', body: { data: {} } },
	]);
}

const sent = (part: string) => requests.filter(request => request.url.includes(part));

function StackProbe() {
	stackSize = useResourceModal().modalStack.length;
	return null;
}

function Providers({ children }: { children: React.ReactNode }) {
	return (
		<MemoryRouter>
			<ToastProvider>
				<ConfirmProvider>
					<ResourceModalProvider>
						<PanelMetadataProvider resources={[]} pages={[]}>
							<FieldRegistryProvider>
								<StackProbe />
								{children}
							</FieldRegistryProvider>
						</PanelMetadataProvider>
					</ResourceModalProvider>
				</ConfirmProvider>
			</ToastProvider>
		</MemoryRouter>
	);
}

const table = (schema: Record<string, unknown> = {}, props: Record<string, unknown> = {}) => (
	<TableRenderer isResource apiUrl={`${API}/users`} schema={{ ...baseSchema, ...schema } as any} {...props} />
);
const renderTable = (schema?: Record<string, unknown>, props?: Record<string, unknown>) =>
	render(<Providers>{table(schema, props)}</Providers>);

const selectRow = (name: string) => screen.getByRole('checkbox', { name: `Select ${name}` });
const selectAll = () => screen.getByRole('checkbox', { name: /select all/i }) as HTMLInputElement;

beforeEach(() => {
	localStorage.clear();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	users = [
		{ id: 1, name: 'Ann', quantity: 0 },
		{ id: 2, name: 'Bob', quantity: 5 },
		{ id: 3, name: 'Cid', quantity: null },
	];
	serve();
});

afterEach(() => {
	restoreFetch();
	vi.restoreAllMocks();
});

describe('creating from a table', () => {
	it("opens one form, which posts to the related resource's endpoint", async () => {
		const user = userEvent.setup();
		serve([
			{
				match: '/orders/schema',
				body: { schema: { type: 'form', components: [{ type: 'text-input', name: 'title', label: 'Title' }] } },
			},
			{ match: /\/admin\/orders$/, method: 'POST', body: { data: { id: 9 } } },
		]);
		renderTable({}, { apiUrl: `${API}/users/1/relations/orders`, apiBaseUrl: API, relatedResourceSlug: 'orders' });
		await screen.findByText('Ann');
		await user.click(screen.getByRole('button', { name: 'Create record' }));
		const dialog = await screen.findByRole('dialog');
		expect(stackSize).toBe(0);
		await user.click(within(dialog).getByRole('button', { name: /create|save|submit/i }));
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		const posts = requests.filter(r => r.method === 'POST' && !r.url.includes('/list'));
		expect(posts.map(r => r.url)).toEqual([expect.stringContaining(`${API}/orders`)]);
	});
});

describe('selection', () => {
	it('covers only the rows on screen', async () => {
		const user = userEvent.setup();
		renderTable();
		await screen.findByText('Ann');
		await user.click(selectRow('Ann'));
		expect(selectAll().indeterminate).toBe(true);
		expect(screen.getByText('1 item selected')).toBeInTheDocument();
		await user.click(selectAll());
		expect(selectAll()).toBeChecked();

		await user.click(screen.getByRole('button', { name: 'Next page' }));
		await screen.findByText('Cid');
		expect(screen.queryByText(/selected$/)).toBeNull();
		expect(selectAll()).not.toBeChecked();
	});

	it('drops a row that is gone after a reload', async () => {
		const user = userEvent.setup();
		const { rerender } = renderTable();
		await screen.findByText('Ann');
		await user.click(selectAll());
		users = users.filter(u => u.id !== 1);
		rerender(<Providers>{table({}, { refreshKey: 1 })}</Providers>);
		await screen.findByText('Cid');
		expect(screen.getByText('1 item selected')).toBeInTheDocument();
	});

	it('gives every checkbox its own id when two tables show the same rows', async () => {
		const { container } = render(
			<Providers>
				{table()}
				{table()}
			</Providers>,
		);
		await waitFor(() => expect(screen.getAllByText('Ann')).toHaveLength(2));
		const ids = [...container.querySelectorAll('[id]')].map(element => element.id);
		expect(new Set(ids).size).toBe(ids.length);
	});
});

describe('inline edits', () => {
	const cell = (row: string) => screen.getByRole('spinbutton', { name: `Quantity, ${row}` });

	it('sends numbers, survives paging, and shows 0', async () => {
		const user = userEvent.setup();
		renderTable();
		await screen.findByText('Ann');
		expect(cell('Ann')).toHaveValue(0);
		await user.clear(cell('Bob'));
		await user.type(cell('Bob'), '7');
		await user.click(screen.getByRole('button', { name: 'Next page' }));
		await screen.findByText('Cid');
		await user.click(screen.getByRole('button', { name: 'Previous page' }));
		await screen.findByText('Bob');
		expect(cell('Bob')).toHaveValue(7);
		await user.click(screen.getByRole('button', { name: 'Save' }));
		expect(await screen.findByText('Saved')).toBeInTheDocument();
		expect(sent('/update/2')[0].body).toEqual({ quantity: 7 });
	});

	it('says why the server refused a save, and keeps the edit', async () => {
		const user = userEvent.setup();
		serve([{ match: '/update/', status: 400, body: { message: 'At most 5 per customer' } }]);
		renderTable();
		await screen.findByText('Ann');
		await user.type(cell('Ann'), '9');
		await user.click(screen.getByRole('button', { name: 'Save' }));
		expect(await within(screen.getByRole('status')).findByText('At most 5 per customer')).toBeInTheDocument();
		expect(cell('Ann')).toHaveValue(9);
		expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
	});
});

describe('actions', () => {
	it('keeps the reason of a failed delete on screen after the reload, and the selection', async () => {
		const user = userEvent.setup();
		serve([{ match: '/bulk-delete', status: 409, body: { message: 'Ann still has orders' } }]);
		renderTable();
		await screen.findByText('Ann');
		await user.click(selectRow('Ann'));
		await user.click(screen.getByRole('button', { name: 'Delete selected' }));
		await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
		expect(await screen.findByText('Ann still has orders')).toBeInTheDocument();
		await waitFor(() => expect(sent('/list')).toHaveLength(2));
		await screen.findByText('Ann');
		expect(screen.getByText('Ann still has orders')).toBeInTheDocument();
		expect(selectRow('Ann')).toBeChecked();
	});

	it('goes to the new last page when the last row of a page is deleted', async () => {
		const user = userEvent.setup();
		renderTable();
		await screen.findByText('Ann');
		await user.click(screen.getByRole('button', { name: 'Next page' }));
		await screen.findByText('Cid');
		await user.click(selectRow('Cid'));
		await user.click(screen.getByRole('button', { name: 'Delete selected' }));
		await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
		expect(await screen.findByText('Ann')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
	});

	it("asks with the action's label, in the danger style when its colour says so", async () => {
		const user = userEvent.setup();
		renderTable({
			bulkActions: [
				{ name: 'wipeAll', label: 'Wipe', hasHandler: true, requiresConfirmation: true, color: 'text-red-600' },
			],
		});
		await screen.findByText('Ann');
		await user.click(selectRow('Ann'));
		await user.click(screen.getByRole('button', { name: 'Wipe' }));
		const dialog = await screen.findByRole('alertdialog');
		expect(dialog).not.toHaveTextContent('wipeAll');
		expect(within(dialog).getByRole('button', { name: 'Wipe' })).toHaveClass('bg-danger');
	});
});

describe('row menu', () => {
	it('works by keyboard inside a drawer, and Escape closes only the menu', async () => {
		const user = userEvent.setup();
		const closeDrawer = vi.fn();
		render(
			<Providers>
				<ModalDrawer isOpen onClose={closeDrawer} title="Customer">
					{table()}
				</ModalDrawer>
			</Providers>,
		);
		await screen.findByText('Ann');
		const button = screen.getAllByRole('button', { name: 'Row actions' })[0];
		button.focus();
		await user.keyboard('{Enter}');
		const menu = screen.getByRole('menu');
		expect(screen.getByRole('dialog', { name: 'Customer' })).toContainElement(menu);
		expect(within(menu).getByRole('menuitem', { name: 'View' })).toHaveFocus();
		await user.keyboard('{ArrowDown}');
		expect(within(menu).getByRole('menuitem', { name: 'Edit' })).toHaveFocus();
		await user.keyboard('{ArrowUp}{ArrowUp}');
		expect(within(menu).getByRole('menuitem', { name: 'Delete' })).toHaveFocus();

		await user.keyboard('{Escape}');
		expect(screen.queryByRole('menu')).toBeNull();
		expect(closeDrawer).not.toHaveBeenCalled();
		expect(button).toHaveFocus();
	});
});

describe('sorting', () => {
	it('is a button in the header that says the direction', async () => {
		const user = userEvent.setup();
		renderTable();
		await screen.findByText('Ann');
		const header = screen.getByRole('columnheader', { name: 'Name' });
		expect(header).toHaveAttribute('aria-sort', 'none');
		within(header).getByRole('button').focus();
		await user.keyboard('{Enter}');
		expect(screen.getByRole('columnheader', { name: 'Name' })).toHaveAttribute('aria-sort', 'ascending');
		await user.click(within(header).getByRole('button'));
		expect(screen.getByRole('columnheader', { name: 'Name' })).toHaveAttribute('aria-sort', 'descending');
	});

	it('is a select in the grid layout', async () => {
		const user = userEvent.setup();
		renderTable({ defaultLayout: 'grid' });
		await screen.findByText('Ann');
		await user.selectOptions(screen.getByRole('combobox', { name: 'Sort by' }), 'Name');
		await waitFor(() => expect(sent('/list').at(-1)?.body).toMatchObject({ sort: 'name', sortDirection: 'asc' }));
		await user.click(await screen.findByRole('button', { name: 'Ascending' }));
		await waitFor(() => expect(sent('/list').at(-1)?.body).toMatchObject({ sortDirection: 'desc' }));
	});
});

it('the page size in use is among the choices', async () => {
	renderTable({ recordsPerPageOptions: [10, 25] });
	expect(await screen.findByRole('combobox', { name: 'Results per page' })).toHaveValue('2');
});

describe('loading states', () => {
	it.each(['table', 'grid'])('offers a retry instead of an empty list after a failed load (%s)', async layout => {
		const user = userEvent.setup();
		serve([{ match: '/list', status: 500, body: { message: 'Database is away' } }]);
		renderTable({ defaultLayout: layout });
		expect(await screen.findByText('Database is away')).toBeInTheDocument();
		expect(screen.queryByText('No records found')).toBeNull();
		serve();
		await user.click(screen.getByRole('button', { name: 'Retry' }));
		expect(await screen.findByText('Ann')).toBeInTheDocument();
		expect(screen.queryByText('Database is away')).toBeNull();
	});

	it('speaks of filters in an empty list only when one is set', async () => {
		const user = userEvent.setup();
		users = [];
		renderTable();
		expect(await screen.findByText('There is nothing here yet.')).toBeInTheDocument();
		await user.type(screen.getByRole('textbox', { name: 'Search records' }), 'x');
		expect(await screen.findByText(/adjusting your search/)).toBeInTheDocument();
	});
});

describe('filters panel', () => {
	const filters = [
		{ type: 'select', name: 'status', label: 'Status', options: { a: 'Active' } },
		{ type: 'date', name: 'created', label: 'Created' },
		{
			type: 'queryBuilder',
			name: 'advanced',
			label: 'Advanced',
			constraints: [
				{ name: 'name', label: 'Name', dataType: 'text', operators: [{ name: 'equals', label: 'is' }] },
			],
		},
	];

	it('applies what was chosen but not applied one by one, without half a rule', async () => {
		const user = userEvent.setup();
		renderTable({ filters, filtersLayout: 'dropdown' });
		await screen.findByText('Ann');
		await user.click(screen.getByRole('button', { name: /^Filters/ }));
		expect(screen.getByRole('combobox', { name: 'Status' })).toHaveTextContent('All Status');
		await user.click(screen.getByRole('button', { name: /^Created:/ }));
		await user.type(screen.getByLabelText('From'), '2026-03-05');
		await user.click(screen.getByRole('button', { name: /^Advanced:/ }));
		await user.click(screen.getByRole('button', { name: '+ Add Rule' }));
		await user.type(screen.getByRole('textbox', { name: 'Value' }), 'Ann');
		await user.click(screen.getByRole('button', { name: '+ Add Rule' }));
		await user.click(screen.getByRole('button', { name: 'Done' }));
		expect(screen.queryByRole('dialog')).toBeNull();
		await waitFor(() => {
			const { filters: values, queryBuilders } = sent('/list').at(-1)!.body as any;
			expect(values).toEqual({ created: { from: '2026-03-05' } });
			expect(queryBuilders.advanced).toHaveLength(1);
			expect(queryBuilders.advanced[0].data.settings.value).toBe('Ann');
		});
		await user.click(screen.getByRole('button', { name: /^Filters/ }));
		expect(screen.getByRole('button', { name: 'Created: From 3/5/2026' })).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Advanced: 1 rule active' })).toBeInTheDocument();
	});

	it('closes one layer per Escape, and changes nothing when nothing was chosen', async () => {
		const user = userEvent.setup();
		const closeDrawer = vi.fn();
		render(
			<Providers>
				<ModalDrawer isOpen onClose={closeDrawer} title="Customer">
					{table({ filters, filtersLayout: 'dropdown' })}
				</ModalDrawer>
			</Providers>,
		);
		await screen.findByText('Ann');
		for (const [button, title] of [
			['Filters', 'Filters'],
			['Column settings', 'Column visibility'],
		]) {
			await user.click(screen.getByRole('button', { name: button }));
			expect(screen.getByRole('dialog', { name: title })).toHaveFocus();
			await user.keyboard('{Escape}');
			expect(screen.queryByRole('dialog', { name: title })).toBeNull();
			expect(screen.getByRole('button', { name: button })).toHaveFocus();
		}
		expect(closeDrawer).not.toHaveBeenCalled();
		expect(sent('/list')).toHaveLength(1);
	});
});

describe('the key of a row', () => {
	const actions = [{ type: 'action', name: 'close', label: 'Close', hasHandler: true, color: 'danger' }];

	it('sends the key the server gave, also when it is 0', async () => {
		serve([
			{
				match: '/list',
				body: {
					data: [{ id: 'shown', __key: 0, name: 'Zero' }],
					pagination: { page: 1, limit: 2, total: 1, pages: 1 },
				},
			},
			{ match: '/actions', body: { success: true } },
		]);
		render(<Providers>{table({ actions })}</Providers>);
		await userEvent.click(await screen.findByRole('button', { name: 'Row actions' }));
		const item = await screen.findByRole('menuitem', { name: 'Close' });
		expect(item).toHaveClass('text-danger-text');
		await userEvent.click(item);
		await waitFor(() => expect(sent('/actions')[0]?.body).toMatchObject({ data: { recordIds: [0] } }));
	});

	it('a row without one is shown, and nothing can be done with it', async () => {
		serve([
			{
				match: '/list',
				body: { data: [{ name: 'Nobody' }], pagination: { page: 1, limit: 2, total: 1, pages: 1 } },
			},
		]);
		render(<Providers>{table({ actions })}</Providers>);
		await screen.findByText('Nobody');
		expect(screen.queryByRole('button', { name: 'Row actions' })).toBeNull();
		expect(screen.queryByRole('spinbutton')).toBeNull();
		expect(screen.queryByRole('checkbox', { name: /Nobody/ })).toBeNull();
	});

	it("a header action has its color, and the button of an action's form its text", async () => {
		serve();
		const form = { type: 'form', components: [{ type: 'text-input', name: 'why', label: 'Why' }] };
		const headerActions = [
			{
				type: 'action',
				name: 'wipe',
				label: 'Wipe',
				submitLabel: 'Wipe now',
				hasHandler: true,
				color: 'warning',
				form,
			},
		];
		render(<Providers>{table({ headerActions })}</Providers>);
		const button = await screen.findByRole('button', { name: 'Wipe' });
		expect(button).toHaveClass('text-warning-text');
		expect(button).not.toHaveClass('text-fg');
		await userEvent.click(button);
		expect(await screen.findByRole('button', { name: 'Wipe now' })).toBeInTheDocument();
	});
});
