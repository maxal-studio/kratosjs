import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FormBuilder, Group, Repeater, Section, Tabs, TextInput, Toggle, when } from '@maxal_studio/kratosjs';
import { FormRenderer } from '../FormRenderer';
import { FieldRegistryProvider } from '../contexts/FieldRegistryContext';
import { RowScopeContext } from '../runtime/valueScope';
import { RecordDetails } from './modals/view/RecordDetails';

const form = (...schema: any[]) => FormBuilder.make().schema(schema).toJSON();

function edit(schema: any, defaultValues: Record<string, any>) {
	const onSubmit = vi.fn();
	render(
		<FieldRegistryProvider>
			<FormRenderer schema={schema} onSubmit={onSubmit} defaultValues={defaultValues} />
		</FieldRegistryProvider>,
	);
	return onSubmit;
}

const view = (schema: any, record: Record<string, any>) =>
	render(
		<FieldRegistryProvider>
			<RecordDetails formSchema={schema} recordData={record} resourceSlug="orders" />
		</FieldRegistryProvider>,
	);

const submit = () => userEvent.click(screen.getByRole('button', { name: /submit/i }));

describe('conditions in a Repeater row', () => {
	const reason = () => TextInput.make('reason').label('Reason').required();

	it('read the row, for the fields of the row', async () => {
		const schema = form(
			TextInput.make('kind').label('Form kind'),
			Repeater.make('items').schema([
				TextInput.make('kind').label('Kind'),
				reason().hidden(when.field('kind').ne('refund')),
			]),
		);
		const onSubmit = edit(schema, { kind: 'refund', items: [{ kind: 'sale' }] });
		expect(screen.queryByLabelText(/reason/i)).toBeNull();

		const kind = screen.getByLabelText('Kind');
		await userEvent.clear(kind);
		await userEvent.type(kind, 'refund');
		await userEvent.type(await screen.findByLabelText(/reason/i), 'broken');
		await submit();
		await waitFor(() => expect(onSubmit).toHaveBeenCalled());
		expect(onSubmit.mock.calls[0][0].items).toEqual([{ kind: 'refund', reason: 'broken' }]);
	});

	it('read the form, for other names', () => {
		const schema = form(
			TextInput.make('status').label('Status'),
			Repeater.make('items').schema([
				TextInput.make('price').label('Price').disabled(when.field('status').eq('closed')),
			]),
		);
		edit(schema, { status: 'closed', items: [{ price: '1' }] });
		expect(screen.getByLabelText('Price')).toBeDisabled();
	});

	it('compare fields of the same row (`same`)', async () => {
		const schema = form(
			Repeater.make('items').schema([
				TextInput.make('code').label('Code'),
				TextInput.make('again').label('Again').rule('same:code'),
			]),
		);
		const onSubmit = edit(schema, { items: [{ code: 'a', again: 'a' }] });
		await submit();
		await waitFor(() => expect(onSubmit).toHaveBeenCalled());
	});

	it('put the fields of a section in the row', async () => {
		const schema = form(
			Repeater.make('items').schema([
				Group.make('g')
					.label('G')
					.schema([TextInput.make('sku').label('Sku')]),
			]),
		);
		const onSubmit = edit(schema, { items: [{ sku: 'a' }] });
		await userEvent.type(screen.getByLabelText('Sku'), 'b');
		await submit();
		await waitFor(() => expect(onSubmit).toHaveBeenCalled());
		expect(onSubmit.mock.calls[0][0]).toEqual({ items: [{ sku: 'ab' }] });
	});
});

it('a form opened from a row does not read the row', () => {
	const schema = form(
		TextInput.make('kind').label('Kind'),
		TextInput.make('why').label('Why').hidden(when.field('kind').ne('refund')),
	);
	render(
		<FieldRegistryProvider>
			<RowScopeContext.Provider value={{ path: 'items.0', names: new Set(['kind']), parent: null }}>
				<FormRenderer schema={schema} onSubmit={vi.fn()} defaultValues={{ kind: 'refund' }} />
			</RowScopeContext.Provider>
		</FieldRegistryProvider>,
	);
	expect(screen.getByLabelText('Why')).toBeInTheDocument();
});

describe('a locked field', () => {
	it('is not required, unless its value is saved', async () => {
		const onSubmit = edit(form(TextInput.make('a').label('A').required().disabled()), {});
		await submit();
		await waitFor(() => expect(onSubmit).toHaveBeenCalled());
	});

	it('marked dehydrated(true) stays required', async () => {
		const onSubmit = edit(form(TextInput.make('a').label('A').required().disabled().dehydrated(true)), {});
		await submit();
		await waitFor(() => expect(screen.getByText(/this field is required/i)).toBeInTheDocument());
		expect(onSubmit).not.toHaveBeenCalled();
	});
});

describe('a record view', () => {
	it('decides what is hidden from the record', () => {
		const schema = form(
			TextInput.make('status').label('Status'),
			Section.make('s')
				.heading('S')
				.schema([
					TextInput.make('published').label('Published at').hidden(when.field('status').ne('live')),
					TextInput.make('draft').label('Draft note').hidden(when.field('status').eq('live')),
				]),
		);
		view(schema, { status: 'live', published: 'today', draft: 'secret' });
		expect(screen.getByText('today')).toBeInTheDocument();
		expect(screen.queryByText('secret')).toBeNull();
	});

	it('shows fields in nested layouts, and a Repeater in a tab', () => {
		const schema = form(
			Group.make('g')
				.label('G')
				.schema([
					Section.make('s')
						.heading('S')
						.schema([TextInput.make('deep').label('Deep')]),
				]),
			Tabs.make('t').tabs([
				{
					label: 'Rows',
					schema: [
						Repeater.make('items').schema([
							TextInput.make('kind').label('Kind'),
							Toggle.make('flag').label('Flag').hidden(),
							Group.make('rg')
								.label('RG')
								.schema([TextInput.make('why').label('Why').hidden(when.field('kind').eq('sale'))]),
						]),
					],
				},
			]),
		);
		view(schema, {
			deep: 'found',
			items: [
				{ kind: 'sale', why: 'no' },
				{ kind: 'refund', why: 'broken' },
			],
		});
		expect(screen.getByText('found')).toBeInTheDocument();
		expect(screen.getByText('broken')).toBeInTheDocument();
		expect(screen.queryByText('no')).toBeNull();
	});
});
