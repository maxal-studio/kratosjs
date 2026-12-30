import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FormBuilder, Group, Repeater, Section, SelectInput, Tabs, TextInput, Toggle } from '@maxal_studio/kratosjs';
import { ApiError } from './api/http';
import { FormRenderer } from './FormRenderer';
import { FieldRegistryProvider } from './contexts/FieldRegistryContext';
import { TabsBlockRenderer } from './components/blocks/TabsBlockRenderer';

const form = (...schema: any[]) => FormBuilder.make().schema(schema).toJSON();
const text = (name: string, label = name) => TextInput.make(name).label(label);

function show(schema: any, props: Partial<React.ComponentProps<typeof FormRenderer>> = {}) {
	const onSubmit = vi.fn();
	const onDirtyChange = vi.fn();
	const view = render(
		<React.StrictMode>
			<FieldRegistryProvider>
				<FormRenderer schema={schema} onSubmit={onSubmit} onDirtyChange={onDirtyChange} {...props} />
			</FieldRegistryProvider>
		</React.StrictMode>,
	);
	return { onSubmit, onDirtyChange, ...view };
}
const press = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }));
const submit = () => press(/^submit$/i);

describe('onDirtyChange', () => {
	it('says when the form has unsaved input, and when it has none again', async () => {
		const { onDirtyChange, unmount } = show(form(text('name')), { defaultValues: { name: 'a' } });
		const input = screen.getByLabelText('name');
		await userEvent.type(input, 'b');
		expect(onDirtyChange.mock.calls).toEqual([[true]]);
		await userEvent.type(input, '{Backspace}');
		expect(onDirtyChange).toHaveBeenLastCalledWith(false);

		await userEvent.type(input, 'c');
		await press('Reset');
		expect(onDirtyChange).toHaveBeenLastCalledWith(false);
		await userEvent.type(input, 'd');
		await submit();
		await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
		await userEvent.type(input, '{Backspace}');
		expect(onDirtyChange).toHaveBeenLastCalledWith(true);
		unmount();
		expect(onDirtyChange).toHaveBeenLastCalledWith(false);
	});

	it('stays unsaved when the submit fails', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const onSubmit = vi.fn().mockRejectedValue(new Error('down'));
		const { onDirtyChange } = show(form(text('name')), { onSubmit });
		await userEvent.type(screen.getByLabelText('name'), 'b');
		await submit();
		await waitFor(() => expect(log).toHaveBeenCalled());
		expect(onDirtyChange.mock.calls).toEqual([[true]]);
		log.mockRestore();
	});

	it('counts fields that write with setValue and new rows, not what fields write when they appear', async () => {
		const schema = form(
			text('name'),
			Toggle.make('on').label('on'),
			SelectInput.make('kind').label('kind').options({ a: 'A', b: 'B' }).multiple(),
			Repeater.make('rows')
				.label('rows')
				.schema([text('sku')]),
		);
		// The select replaces the loaded record by its id
		const { onDirtyChange } = show(schema, { defaultValues: { kind: [{ id: 'a' }] } });
		await userEvent.click(screen.getByLabelText('name'));
		await userEvent.tab();
		expect(onDirtyChange).not.toHaveBeenCalled();
		await press('Add');
		await waitFor(() => expect(onDirtyChange.mock.calls).toEqual([[true]]));
		await press('Delete');
		await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
		await userEvent.click(screen.getByRole('combobox'));
		await userEvent.click(screen.getByText('B'));
		await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));
	});

	it('counts a masked field that is being changed', async () => {
		const schema = {
			type: 'form',
			components: [{ type: 'text-input', name: 'email', label: 'Email', masked: true }],
		} as any;
		const { onDirtyChange } = show(schema, { operation: 'edit', defaultValues: { email: 'j•••@x.com' } });
		const change = screen.queryByRole('button', { name: 'Change Email' });
		expect(change).not.toBeNull();
		await userEvent.click(change!);
		expect(onDirtyChange.mock.calls).toEqual([[true]]);
		await press('Keep the current value');
		expect(onDirtyChange).toHaveBeenLastCalledWith(false);
	});
});

describe('after a failed submit', () => {
	it('opens the tab and section of the first missing field, and focuses it', async () => {
		show(
			form(
				Tabs.make('t').tabs([
					{ label: 'One', schema: [text('a')] },
					{
						label: 'Two',
						schema: [
							Section.make('s')
								.heading('More')
								.collapsible()
								.schema([text('b').required()]),
						],
					},
				]),
				text('c').required(),
			),
		);
		expect(screen.getByLabelText(/^b/)).not.toBeVisible();
		await submit();
		await waitFor(() => expect(screen.getByLabelText(/^b/)).toHaveFocus());
		expect(screen.getByLabelText(/^b/)).toBeVisible();
		expect(screen.getByRole('tab', { name: /two/i })).toHaveAttribute('aria-selected', 'true');
	});

	it('opens a closed row, and does so again after a reset', async () => {
		show(
			form(
				Repeater.make('rows')
					.label('rows')
					.itemLabel('Row')
					.collapsible()
					.schema([text('sku').required()]),
			),
			{ defaultValues: { rows: [{ sku: 'x' }, { sku: '' }] } },
		);
		for (let i = 0; i < 2; i++) {
			await press('Row 2');
			expect(screen.getByRole('button', { name: 'Row 2' })).toHaveAttribute('aria-expanded', 'false');
			await submit();
			await waitFor(() => expect(screen.getAllByLabelText(/^sku/)[1]).toHaveFocus());
			await press('Reset');
		}
	});
});

describe('an error the server answers', () => {
	const refuse = (details: object) =>
		vi.fn().mockRejectedValueOnce(new ApiError('Refused', 400, { message: 'Refused', ...details }));
	const schema = form(
		Tabs.make('t').tabs([
			{ label: 'One', schema: [text('name')] },
			{ label: 'Two', schema: [text('code')] },
		]),
		Repeater.make('rows')
			.label('rows')
			.schema([text('name'), text('sku')]),
	);

	it('is shown at its field until that changes, and does not hold up the next submit', async () => {
		const onSubmit = refuse({
			field: 'code',
			messageKey: 'validation.min_items',
			params: { label: 'Code', param: 3 },
		});
		show(schema, { onSubmit });
		await submit();
		const code = screen.getByLabelText('code');
		await waitFor(() => expect(code).toHaveFocus());
		expect(code).toBeVisible();
		expect(code).toHaveAccessibleDescription('Field "Code" must have at least 3 items');
		await userEvent.type(code, 'x');
		await waitFor(() => expect(code).not.toBeInvalid());

		onSubmit.mockRejectedValueOnce(new ApiError('Taken', 400, { message: 'Taken', field: 'code' }));
		await submit();
		await waitFor(() => expect(screen.getByText('Taken')).toBeInTheDocument());
		await submit();
		await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(3));
		expect(screen.queryByText('Taken')).toBeNull();
	});

	it('belongs to the Repeater for a field of its rows, and to nobody when it is not clear', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { unmount } = show(schema, { onSubmit: refuse({ field: 'sku' }) });
		await submit();
		await waitFor(() => expect(screen.getByRole('group', { name: 'rows' })).toHaveAccessibleDescription('Refused'));
		expect(log).not.toHaveBeenCalled();
		unmount();
		show(schema, { onSubmit: refuse({ field: 'name' }) });
		await submit();
		await waitFor(() => expect(log).toHaveBeenCalled());
		expect(screen.queryByText('Refused')).toBeNull();
		log.mockRestore();
	});
});

it('focuses the field with autofocus when the form opens', () => {
	show(form(text('a'), Group.make('g').schema([text('b').autofocus()])));
	expect(screen.getByLabelText('b')).toHaveFocus();
});

describe('Section', () => {
	const section = () => Section.make().schema([text('inner').default('x'), text('empty')]);

	it('is opened with the keyboard, and sends the same closed as open', async () => {
		const { onSubmit } = show(form(section().heading('More').collapsible()));
		const toggle = within(screen.getByRole('heading')).getByRole('button', { name: 'More' });
		expect(toggle).toHaveAttribute('aria-expanded', 'false');
		await submit();
		await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
		toggle.focus();
		await userEvent.keyboard('{Enter}');
		expect(toggle).toHaveAttribute('aria-expanded', 'true');
		expect(document.getElementById(toggle.getAttribute('aria-controls')!)).toContainElement(
			screen.getByLabelText('inner'),
		);
		expect(screen.getByLabelText('inner')).toBeVisible();
		await submit();
		await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
		expect(onSubmit.mock.calls[0][0]).toEqual(onSubmit.mock.calls[1][0]);
	});

	it('has a toggle on its description, and is open when it has none', async () => {
		show(form(section().description('About').collapsible()));
		await press('About');
		expect(screen.getByLabelText('inner')).toBeVisible();
	});

	it.each([
		['not collapsible', () => section().heading('More')],
		['without a heading', () => section().collapsible()],
	])('%s: shows its fields', (_name, make) => {
		show(form(make()));
		expect(screen.getByLabelText('inner')).toBeVisible();
	});
});

describe('Repeater', () => {
	it('says that rows are missing until there are enough', async () => {
		const { onSubmit } = show(
			form(
				Repeater.make('rows')
					.label('Rows')
					.minItems(2)
					.schema([text('sku').default('new')]),
			),
			{ defaultValues: { rows: [] } },
		);
		await submit();
		const group = screen.getByRole('group', { name: 'Rows' });
		await waitFor(() => expect(group).toHaveAccessibleDescription('Field "Rows" must have at least 2 items'));
		await waitFor(() => expect(screen.getByRole('button', { name: 'Add' })).toHaveFocus());
		await press('Add');
		await press('Add');
		await waitFor(() => expect(group).not.toHaveAccessibleDescription());
		// Added rows have the defaults of their fields
		await submit();
		await waitFor(() => expect(onSubmit).toHaveBeenCalled());
		expect(onSubmit.mock.calls[0][0].rows).toEqual([{ sku: 'new' }, { sku: 'new' }]);
	});
});

describe('tabs', () => {
	it.each([
		[
			'of a disabled form',
			() =>
				show({
					type: 'form',
					components: [
						{
							type: 'tabs',
							isLayout: true,
							disabled: true,
							schema: ['One', 'Two'].map(label => ({
								type: 'tab',
								isLayout: true,
								label,
								schema: [{ type: 'text-input', name: label, label }],
							})),
						},
					],
				} as any),
		],
		[
			'of rows',
			() =>
				show(
					form(
						Repeater.make('rows')
							.itemLabel('Row')
							.schema([text('sku')]),
					),
					{
						defaultValues: { rows: [{}, {}] },
					},
				),
		],
		[
			'of blocks',
			() =>
				render(
					<TabsBlockRenderer
						block={{
							tabs: [
								{ label: 'One', blocks: [] },
								{ label: 'Two', blocks: [] },
							],
						}}
					/>,
				),
		],
	])('%s: arrow keys open the next one, tied to its panel', async (_name, open) => {
		open();
		const [first, second] = within(screen.getByRole('tablist')).getAllByRole('tab');
		first.focus();
		await userEvent.keyboard('{ArrowRight}');
		expect(second).toHaveFocus();
		expect(second).toHaveAttribute('aria-selected', 'true');
		expect(first).toHaveAttribute('tabindex', '-1');
		expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', second.id);
		expect(screen.getByRole('tabpanel').id).toBe(second.getAttribute('aria-controls'));
	});
});

afterEach(() => vi.restoreAllMocks());
