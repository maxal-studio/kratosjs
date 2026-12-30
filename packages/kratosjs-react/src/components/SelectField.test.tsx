import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { FormProvider, useForm, type UseFormReturn } from 'react-hook-form';
import { SelectField } from './SelectField';
import { ModalDrawer } from './ModalDrawer';
import { FormRenderer } from '../FormRenderer';
import { ConfirmProvider } from './ui/ConfirmDialog';
import { ToastProvider } from './ui/Toast';
import { ResourceModalProvider } from '../contexts/ResourceModalContext';
import { PanelMetadataProvider } from '../contexts/PanelMetadataContext';
import { FieldRegistryProvider } from '../contexts/FieldRegistryContext';
import { mockFetch, restoreFetch } from '../test/mockFetch';

let form: UseFormReturn<any>;
const onSubmit = vi.fn();
const options = { a: 'Alpha', b: 'Beta', c: 'Gamma' };
const required = { rules: ['required'] } as any;

function Form({ children, defaults }: { children: ReactNode; defaults?: Record<string, any> }) {
	form = useForm({ defaultValues: defaults, mode: 'onChange' });
	return (
		<FormProvider {...form}>
			<form onSubmit={form.handleSubmit(data => onSubmit(data))}>
				{children}
				<button>Submit</button>
			</form>
		</FormProvider>
	);
}

afterEach(() => {
	onSubmit.mockReset();
	restoreFetch();
});

describe('SelectField with the keyboard', () => {
	it('picks options in the list, which closes when the focus leaves', async () => {
		render(
			<Form defaults={{ s: ['a'] }}>
				<SelectField type="select" name="s" label="Letters" multiple options={options} />
			</Form>,
		);
		const input = screen.getByRole('combobox', { name: 'Letters' });
		expect(input).toHaveAccessibleDescription('Alpha');
		act(() => input.focus());
		expect(input).toHaveAttribute('aria-expanded', 'true');
		const active = () => document.getElementById(input.getAttribute('aria-activedescendant') ?? '');
		expect(active()).toHaveTextContent('Alpha');
		expect(active()).toHaveAttribute('aria-selected', 'true');
		await userEvent.keyboard('{ArrowDown}{Enter}');
		expect(form.getValues('s')).toEqual(['a', 'b']);
		await userEvent.keyboard('{ArrowUp}{ArrowUp}');
		expect(active()).toHaveTextContent('Gamma');

		await userEvent.click(screen.getByRole('button', { name: 'Remove Alpha' }));
		expect(form.getValues('s')).toEqual(['b']);
		expect(input).toHaveFocus();
		expect(screen.getByRole('listbox')).toBeInTheDocument();
		await userEvent.tab();
		expect(screen.queryByRole('listbox')).toBeNull();
	});

	it('Escape closes only the list, not the drawer around it', async () => {
		const onClose = vi.fn();
		render(
			<MemoryRouter>
				<ConfirmProvider>
					<ResourceModalProvider>
						<ModalDrawer isOpen onClose={onClose} title="Edit">
							<Form>
								<SelectField type="select" name="s" label="Letter" creatable options={options} />
							</Form>
						</ModalDrawer>
					</ResourceModalProvider>
				</ConfirmProvider>
			</MemoryRouter>,
		);
		await userEvent.click(screen.getByRole('combobox'));
		expect(screen.getByRole('listbox')).toBeInTheDocument();
		await userEvent.keyboard('{Escape}');
		expect(screen.queryByRole('listbox')).toBeNull();
		expect(onClose).not.toHaveBeenCalled();
		await userEvent.keyboard('{Escape}');
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it.each([{ native: true }, { creatable: true }])('gets the focus after a failed submit (%o)', async props => {
		render(
			<Form>
				<SelectField
					type="select"
					name="s"
					label="Letter"
					placeholder="Pick"
					options={options}
					validation={required}
					{...(props as any)}
				/>
			</Form>,
		);
		fireEvent.click(screen.getByText('Submit'));
		const control = screen.getByRole('combobox', { name: 'Letter' });
		await waitFor(() => expect(control).toHaveFocus());
		expect(control).toHaveAttribute('aria-invalid', 'true');
		expect(control).toHaveAccessibleDescription('This field is required');
		expect(screen.queryByRole('listbox')).toBeNull();
	});

	it('a read-only select cannot be changed', async () => {
		render(
			<Form defaults={{ s: ['a'] }}>
				<SelectField type="select" name="s" label="Letters" multiple options={options} readOnly />
			</Form>,
		);
		expect(screen.getByRole('combobox')).toBeDisabled();
		await userEvent.click(screen.getByText('Alpha'));
		expect(screen.queryByRole('listbox')).toBeNull();
		expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull();
	});

	it('a native select keeps a stored value that is no longer an option', async () => {
		render(
			<Form defaults={{ s: 'gone' }}>
				<SelectField type="select" name="s" label="Letter" options={options} />
			</Form>,
		);
		fireEvent.blur(screen.getByRole('combobox'));
		await act(async () => {});
		expect(form.getValues('s')).toBe('gone');
	});
});

describe('SelectField with a relationship', () => {
	const relationship = { name: 'authors', resource: 'authors', titleAttribute: 'name' };

	it('says when the options could not be loaded, and tries again', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		mockFetch([{ match: '/authors/list', status: 500, body: { message: 'down' } }]);
		render(
			<Form>
				<SelectField
					type="select"
					name="s"
					label="Author"
					relationship={relationship}
					{...({ apiBaseUrl: '/api' } as any)}
				/>
			</Form>,
		);
		await userEvent.click(screen.getByRole('combobox'));
		expect(await screen.findByText('The options could not be loaded.')).toBeInTheDocument();
		expect(screen.queryByText('No options available')).toBeNull();
		mockFetch([{ match: '/authors/list', body: { data: [{ id: '1', name: 'Ada' }] } }]);
		await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
		expect(await screen.findByRole('option', { name: 'Ada' })).toBeInTheDocument();
		vi.restoreAllMocks();
	});

	it('creates a related record without submitting the form around it', async () => {
		const requests = mockFetch([
			{ match: '/authors/list', body: { data: [] } },
			{ match: '/authors', method: 'POST', body: { data: { id: '7', name: 'Grace' } } },
		]);
		const schema = {
			type: 'form',
			components: [
				{ type: 'text-input', name: 'name', label: 'Name' },
				{
					type: 'select',
					name: 'author',
					label: 'Author',
					relationship,
					createOptionForm: [{ type: 'text-input', name: 'name', label: 'Name' }],
				},
			],
		} as any;
		render(
			<MemoryRouter>
				<ToastProvider>
					<ConfirmProvider>
						<ResourceModalProvider>
							<PanelMetadataProvider resources={[]} pages={[]}>
								<FieldRegistryProvider>
									<FormRenderer
										schema={schema}
										onSubmit={onSubmit}
										apiBaseUrl="/api"
										operation="create"
									/>
								</FieldRegistryProvider>
							</PanelMetadataProvider>
						</ResourceModalProvider>
					</ConfirmProvider>
				</ToastProvider>
			</MemoryRouter>,
		);
		const outer = screen.getByRole('textbox', { name: 'Name' });
		await userEvent.click(screen.getByRole('combobox', { name: 'Author' }));
		await userEvent.click(screen.getByRole('option', { name: 'Create New' }));
		const drawer = screen.getByRole('dialog');
		expect(outer.closest('form')).not.toContainElement(drawer);
		const inner = within(drawer).getByRole('textbox', { name: 'Name' });
		expect(inner.id).not.toBe(outer.id);
		await userEvent.type(inner, 'Grace');
		await userEvent.click(within(drawer).getByRole('button', { name: 'Submit' }));

		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(screen.getByRole('button', { name: 'Remove Grace' })).toBeInTheDocument();
		expect(screen.getByRole('combobox', { name: 'Author' })).toHaveFocus();
		expect(screen.queryByRole('listbox')).toBeNull();
		expect(requests.filter(({ url }) => !url.endsWith('/list'))).toEqual([
			{ url: '/api/authors', method: 'POST', body: { name: 'Grace' } },
		]);
		expect(onSubmit).not.toHaveBeenCalled();
		expect(outer).toHaveValue('');
	});
});

describe('SelectField that nothing was chosen in', () => {
	it('sends no value, and says so, without a placeholder of its own', async () => {
		render(
			<Form>
				<SelectField type="select" name="s" label="Letter" options={options} />
			</Form>,
		);
		const select = screen.getByRole('combobox', { name: 'Letter' });
		expect(select).toHaveDisplayValue('Select...');
		await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
		expect(onSubmit).toHaveBeenCalledWith({ s: '' });

		await userEvent.selectOptions(select, 'Beta');
		await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
		expect(onSubmit).toHaveBeenLastCalledWith({ s: 'b' });
	});

	it('does not pass a required rule', async () => {
		render(
			<Form>
				<SelectField type="select" name="s" label="Letter" options={options} validation={required} />
			</Form>,
		);
		await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
		await waitFor(() => expect(screen.getByRole('combobox', { name: 'Letter' })).toBeInvalid());
		expect(onSubmit).not.toHaveBeenCalled();
	});

	it('keeps an option of its own for the empty value', () => {
		render(
			<Form defaults={{ s: '' }}>
				<SelectField type="select" name="s" label="Letter" options={{ '': 'Any', ...options }} />
			</Form>,
		);
		expect(screen.getAllByRole('option')).toHaveLength(4);
		expect(screen.getByRole('combobox')).toHaveDisplayValue('Any');
	});
});
