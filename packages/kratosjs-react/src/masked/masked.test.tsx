import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FieldRegistryProvider } from '../contexts/FieldRegistryContext';
import { FormRenderer } from '../FormRenderer';
import { RecordDetails } from '../components/modals/view/RecordDetails';
import * as api from '../api/resourceApi';
import { MaskedRecordProvider } from './MaskedRecord';
import { MaskedValue } from './MaskedValue';

const MASKED = 'j••••••@example.com';
const VALUE = 'jane.doe@example.com';
const masked = { reveal: { ttl: 60 } };
const target = { apiBaseUrl: 'http://localhost/api', resource: 'customers', recordId: '7' };

describe('MaskedValue', () => {
	beforeEach(() => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		vi.spyOn(api, 'revealField').mockResolvedValue({ value: VALUE, expiresIn: 60 });
	});
	afterEach(() => {
		cleanup();
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	const show = (props: Partial<React.ComponentProps<typeof MaskedValue>> = {}) => (
		<MaskedRecordProvider {...target}>
			<MaskedValue mask={MASKED} field="email" label="Email" masked={masked} {...props} />
		</MaskedRecordProvider>
	);

	it('shows the value for the time the server allows, then the mask again', async () => {
		render(show());
		expect(screen.getByText(MASKED)).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Show Email' }));
		expect(await screen.findByText(VALUE)).toBeTruthy();
		expect(api.revealField).toHaveBeenCalledWith(target.apiBaseUrl, 'customers', '7', 'email');
		await act(() => vi.advanceTimersByTimeAsync(50_000));
		expect(screen.getByText(VALUE)).toBeTruthy();
		await act(() => vi.advanceTimersByTimeAsync(11_000));
		expect(screen.queryByText(VALUE)).toBeNull();
		expect(screen.getByText(MASKED)).toBeTruthy();
	});

	it('hides on a click, and for another record in the same place', async () => {
		const view = render(show({ recordId: 1 }));
		fireEvent.click(screen.getByRole('button', { name: 'Show Email' }));
		await screen.findByText(VALUE);
		fireEvent.click(screen.getByRole('button', { name: 'Hide Email' }));
		expect(screen.queryByText(VALUE)).toBeNull();

		fireEvent.click(screen.getByRole('button', { name: 'Show Email' }));
		await screen.findByText(VALUE);
		view.rerender(show({ recordId: 2 }));
		expect(screen.queryByText(VALUE)).toBeNull();
	});

	it('has no button for a user who may not reveal it, or without a record', () => {
		render(show({ masked: true }));
		render(<MaskedValue mask={MASKED} field="email" masked={masked} />);
		expect(screen.getAllByText(MASKED)).toHaveLength(2);
		expect(screen.queryByRole('button')).toBeNull();
	});

	it('stays masked when the server refuses', async () => {
		vi.mocked(api.revealField).mockRejectedValue(new Error('no'));
		render(show());
		fireEvent.click(screen.getByRole('button', { name: 'Show Email' }));
		await waitFor(() => expect(screen.getByRole('button').getAttribute('aria-busy')).toBeNull());
		expect(screen.getByText(MASKED)).toBeTruthy();
	});
});

describe('masked fields in a record', () => {
	afterEach(cleanup);
	const schema = {
		type: 'form',
		components: [
			{ type: 'text-input', name: 'name', label: 'Name' },
			{
				type: 'section',
				name: 'contact',
				heading: 'Contact',
				collapsed: false,
				isLayout: true,
				childScope: 'inherit',
				schema: [
					{ type: 'text-input', name: 'email', label: 'Email', validation: { rules: ['required'] }, masked },
				],
			},
		],
	} as any;
	const record = { name: 'Jane', email: MASKED };

	const form = (props: any = {}) => {
		const onSubmit = vi.fn();
		render(
			<FieldRegistryProvider>
				<MaskedRecordProvider {...target}>
					<FormRenderer
						schema={schema}
						defaultValues={record}
						operation="edit"
						onSubmit={onSubmit}
						{...props}
					/>
				</MaskedRecordProvider>
			</FieldRegistryProvider>,
		);
		return onSubmit;
	};
	const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Submit' }));

	it('an edit form shows the mask and never sends it', async () => {
		const onSubmit = form();
		expect(screen.getByText(MASKED)).toBeTruthy();
		submit();
		await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({ name: 'Jane' }));
	});

	it('sends a new value once the user changes the field, and nothing when they keep the old one', async () => {
		const onSubmit = form();
		fireEvent.click(screen.getByRole('button', { name: 'Change Email' }));
		const input = document.querySelector<HTMLInputElement>('input[name="email"]')!;
		expect(input.value).toBe('');
		// Required once it is being changed
		submit();
		await waitFor(() => expect(document.body.textContent).toMatch(/required/i));
		expect(onSubmit).not.toHaveBeenCalled();
		fireEvent.input(input, { target: { value: 'new@example.com' } });
		fireEvent.change(input, { target: { value: 'new@example.com' } });
		submit();
		await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({ name: 'Jane', email: 'new@example.com' }));

		onSubmit.mockClear();
		fireEvent.click(screen.getByRole('button', { name: 'Keep the current value' }));
		submit();
		await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({ name: 'Jane' }));
	});

	it('goes back to the mask when the form is reset', () => {
		form();
		fireEvent.click(screen.getByRole('button', { name: 'Change Email' }));
		expect(screen.queryByText(MASKED)).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
		expect(screen.getByText(MASKED)).toBeTruthy();
	});

	const type = (name: string, value: string) => {
		const input = document.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
		fireEvent.input(input, { target: { value } });
		fireEvent.change(input, { target: { value } });
	};
	const change = () => fireEvent.click(screen.getByRole('button', { name: 'Change Email' }));
	const sends = async (onSubmit: ReturnType<typeof vi.fn>, values: unknown) => {
		submit();
		await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(values));
	};

	it('sends nothing for a changed field after a reset', async () => {
		const onSubmit = form();
		change();
		type('email', 'new@example.com');
		fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
		await sends(onSubmit, { name: 'Jane' });
	});

	it('keeps a new value while its section is closed, and shows it again', async () => {
		const [name, contact] = schema.components;
		const onSubmit = form({ schema: { ...schema, components: [name, { ...contact, collapsible: true }] } });
		change();
		type('email', 'new@example.com');
		const heading = screen.getByText('Contact');
		fireEvent.click(heading);
		await waitFor(() => expect(document.querySelector('input[name="email"]')).toBeNull());
		fireEvent.click(heading);
		await waitFor(() => expect(document.querySelector('input[name="email"]')).toBeTruthy());
		expect(document.querySelector<HTMLInputElement>('input[name="email"]')!.value).toBe('new@example.com');
		expect(screen.queryByText(MASKED)).toBeNull();
		await sends(onSubmit, { name: 'Jane', email: 'new@example.com' });
	});

	it('conditions and rules of other fields count a masked field as filled in', async () => {
		const onSubmit = form({
			schema: {
				type: 'form',
				components: [
					{ type: 'text-input', name: 'email', label: 'Email', masked },
					{
						type: 'text-input',
						name: 'note',
						label: 'Note',
						hiddenFn: "({ get }) => !get('email')",
						validation: { rules: [{ rule: 'required', condition: "({ get }) => !get('email')" }] },
					},
				],
			},
		});
		expect(document.querySelector('input[name="note"]')).toBeTruthy();
		submit();
		await waitFor(() => expect(onSubmit).toHaveBeenCalled());
		// Being changed to nothing, it is empty
		change();
		await waitFor(() => expect(document.querySelector('input[name="note"]')).toBeNull());
	});

	it('moves the focus with the field, and offers no change of a read-only or hidden one', async () => {
		form();
		change();
		expect(document.activeElement).toBe(document.querySelector('input[name="email"]'));
		fireEvent.click(screen.getByRole('button', { name: 'Keep the current value' }));
		expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Change Email' }));
		cleanup();
		const field = { type: 'text-input', name: 'email', label: 'Email', masked };
		form({ schema: { type: 'form', components: [{ ...field, readOnly: true }] } });
		expect(screen.getByText(MASKED)).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Change Email' })).toBeNull();
		cleanup();
		const onSubmit = form({ schema: { type: 'form', components: [{ ...field, type: 'hidden' }] } });
		expect(screen.queryByText(MASKED)).toBeNull();
		await sends(onSubmit, { name: 'Jane' });
	});

	it('does not mark a tab for a masked required field', async () => {
		const required = { rules: ['required'] };
		const tab = (label: string, component: unknown) => ({
			type: 'tab',
			label,
			isLayout: true,
			childScope: 'inherit',
			schema: [component],
		});
		form({
			defaultValues: { ...record, name: '' },
			schema: {
				type: 'form',
				components: [
					{
						type: 'tabs',
						isLayout: true,
						childScope: 'inherit',
						schema: [
							tab('One', { type: 'text-input', name: 'name', label: 'Name', validation: required }),
							tab('Two', {
								type: 'text-input',
								name: 'email',
								label: 'Email',
								validation: required,
								masked,
							}),
						],
					},
				],
			},
		});
		submit();
		await waitFor(() => expect(screen.getAllByLabelText(/error/i)).toHaveLength(1));
	});

	it('is an ordinary field in a create form', () => {
		form({ operation: 'create', defaultValues: undefined });
		expect(document.querySelector('input[name="email"]')).toBeTruthy();
	});

	it('the record view offers the reveal inside a section', () => {
		render(
			<FieldRegistryProvider>
				<RecordDetails
					formSchema={schema}
					recordData={record}
					apiBaseUrl={target.apiBaseUrl}
					resourceSlug="customers"
					recordId="7"
				/>
			</FieldRegistryProvider>,
		);
		expect(screen.getByText(MASKED)).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Show Email' })).toBeTruthy();
	});
});
