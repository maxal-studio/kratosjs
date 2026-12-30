import { afterEach, describe, expect, it, vi } from 'vitest';
import { StrictMode, type ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FormProvider, useForm, type UseFormReturn } from 'react-hook-form';
import { RichEditorField } from './RichEditorField';

let form: UseFormReturn<any>;
const onSubmit = vi.fn();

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

const required = { rules: ['required'] } as any;
const toolbarButtons = ['bold', 'undo', 'htmlSource'];

describe('RichEditorField', () => {
	afterEach(() => onSubmit.mockReset());

	it('opens under StrictMode, which destroys the first editor', async () => {
		render(
			<StrictMode>
				<Form defaults={{ body: '<p>hi</p>' }}>
					<RichEditorField type="richEditor" name="body" label="Body" maxLength={10} />
				</Form>
			</StrictMode>,
		);
		await act(() => new Promise(resolve => setTimeout(resolve, 20)));
		expect(screen.getByRole('textbox', { name: 'Body' })).toHaveTextContent('hi');
		expect(screen.getByText('2 / 10')).toBeInTheDocument();
	});

	it('submits what was typed in the HTML view, also without switching back', async () => {
		render(
			<Form defaults={{ body: '<p>old</p>' }}>
				<RichEditorField
					type="richEditor"
					name="body"
					label="Body"
					toolbarButtons={toolbarButtons}
					{...({ htmlSource: true } as any)}
				/>
			</Form>,
		);
		fireEvent.click(await screen.findByRole('button', { name: 'HTML Source' }));
		const source = screen.getByRole('textbox', { name: 'Body' });
		expect(source).toHaveValue('<p>old</p>');
		fireEvent.change(source, { target: { value: '<p>new</p>' } });
		expect(screen.getByRole('button', { name: 'Bold' })).toBeDisabled();
		fireEvent.click(screen.getByText('Submit'));
		await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({ body: '<p>new</p>' }));

		fireEvent.click(screen.getByRole('button', { name: 'Rich Text View' }));
		await waitFor(() => expect(screen.getByRole('textbox', { name: 'Body' })).toHaveTextContent('new'));
	});

	it('leaves a stored value as it is until it is edited', async () => {
		const stored = '<table><tbody><tr><td>cell</td></tr></tbody></table>';
		render(
			<Form defaults={{ body: stored }}>
				<RichEditorField type="richEditor" name="body" label="Body" />
			</Form>,
		);
		await screen.findByText('cell');
		await act(async () => {});
		expect(form.getValues('body')).toBe(stored);
	});

	it('says which rule failed, focuses the editor and names the toolbar', async () => {
		render(
			<Form>
				<RichEditorField
					type="richEditor"
					name="body"
					label="Body"
					validation={required}
					toolbarButtons={toolbarButtons}
				/>
			</Form>,
		);
		const editor = await screen.findByRole('textbox', { name: 'Body' });
		expect(screen.queryByText('This field is required')).toBeNull();
		fireEvent.click(screen.getByText('Submit'));
		expect(await screen.findByText('This field is required')).toBeInTheDocument();
		await waitFor(() => expect(editor).toHaveFocus());
		expect(editor).toHaveAttribute('aria-invalid', 'true');
		expect(editor).toHaveAccessibleDescription('This field is required');
		expect(screen.getByRole('button', { name: 'Bold' })).toHaveAttribute('aria-pressed', 'false');
		expect(screen.getByRole('button', { name: 'Undo' })).not.toHaveAttribute('aria-pressed');
		expect(onSubmit).not.toHaveBeenCalled();
	});
});
