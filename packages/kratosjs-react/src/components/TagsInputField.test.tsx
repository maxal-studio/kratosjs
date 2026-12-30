import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FormProvider, useForm, type UseFormReturn } from 'react-hook-form';
import { TagsInputField } from './TagsInputField';

let form: UseFormReturn<any>;
const onSubmit = vi.fn();

function show(props: Record<string, any> = {}, tags: string[] = []) {
	function Form() {
		form = useForm({ defaultValues: { t: tags }, mode: 'onChange' });
		return (
			<FormProvider {...form}>
				<form onSubmit={form.handleSubmit(data => onSubmit(data))}>
					<TagsInputField type="tags-input" name="t" label="Colors" {...props} />
					<button>Submit</button>
				</form>
			</FormProvider>
		);
	}
	render(<Form />);
}
const tags = () => form.getValues('t');
const suggestions = ['Red', 'Green', 'Blue'];

afterEach(() => onSubmit.mockReset());

describe('TagsInputField', () => {
	it('splits what is pasted, by the separator and by lines', async () => {
		show();
		await userEvent.click(screen.getByRole('textbox', { name: 'Colors' }));
		await userEvent.paste('a, b,,a');
		expect(tags()).toEqual(['a', 'b']);
		await userEvent.paste('c\nd,e\n');
		expect(tags()).toEqual(['a', 'b', 'c', 'd', 'e']);
	});

	it('adds the typed text when the field is left without suggestions', async () => {
		show();
		await userEvent.type(screen.getByRole('textbox'), 'half');
		await userEvent.click(screen.getByText('Submit'));
		await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({ t: ['half'] }));
	});

	it('picks a suggestion with the keyboard; Escape closes the list', async () => {
		show({ suggestions });
		const input = screen.getByRole('combobox', { name: 'Colors' });
		await userEvent.type(input, 're');
		await userEvent.keyboard('{ArrowDown}{ArrowDown}');
		expect(input).toHaveAttribute('aria-activedescendant', screen.getByRole('option', { name: 'Green' }).id);
		await userEvent.keyboard('{Enter}');
		expect(tags()).toEqual(['Green']);
		await userEvent.type(input, 'b');
		expect(screen.getByRole('listbox')).toBeInTheDocument();
		await userEvent.keyboard('{Escape}');
		expect(screen.queryByRole('listbox')).toBeNull();
		expect(input).toHaveValue('b');
	});

	it('keeps text that names no suggestion, says so and does not submit without it', async () => {
		show({ suggestions });
		const input = screen.getByRole('combobox');
		await userEvent.type(input, 'blue');
		await userEvent.tab();
		expect(tags()).toEqual(['Blue']);

		await userEvent.type(input, 'gr');
		await userEvent.tab();
		expect(tags()).toEqual(['Blue']);
		expect(await screen.findByText(/“gr” is not added yet/)).toBeInTheDocument();
		await userEvent.click(screen.getByText('Submit'));
		await waitFor(() => expect(input).toHaveFocus());
		expect(onSubmit).not.toHaveBeenCalled();
		await userEvent.keyboard('{Enter}');
		expect(tags()).toEqual(['Blue', 'gr']);
		await waitFor(() => expect(screen.queryByText(/not added yet/)).toBeNull());
	});

	it('moves a tag with the arrow keys', async () => {
		show({}, ['a', 'b', 'c']);
		act(() => screen.getByRole('button', { name: 'Move a' }).focus());
		await userEvent.keyboard('{ArrowRight}');
		expect(tags()).toEqual(['b', 'a', 'c']);
		expect(screen.getByRole('button', { name: 'Move a' })).toHaveFocus();
		expect(screen.getByRole('status')).toHaveTextContent('a: 2 of 3');
		await userEvent.keyboard('{ArrowRight}{ArrowRight}');
		expect(tags()).toEqual(['b', 'c', 'a']);
	});

	it('is locked when read-only', () => {
		show({ readOnly: true }, ['a', 'b']);
		expect(screen.queryByRole('textbox')).toBeNull();
		expect(screen.getAllByRole('button')).toHaveLength(1);
	});

	it('says how many are needed and focuses the field', async () => {
		show({ minItems: 2, maxItems: 3 });
		expect(screen.getByText('Minimum: 2 • Maximum: 3')).toBeInTheDocument();
		fireEvent.click(screen.getByText('Submit'));
		await waitFor(() => expect(screen.getByRole('textbox')).toHaveFocus());
		expect(screen.getByRole('textbox')).toHaveAccessibleDescription('At least 2 items are required');
	});

	it('the popup of a view closes with Escape and gives the focus back', async () => {
		render(<TagsInputField type="tags-input" name="t" mode="view" showInPopup value={['a', 'b']} />);
		await userEvent.click(screen.getByRole('button', { name: '2 tags' }));
		expect(screen.getByRole('dialog')).toHaveFocus();
		await userEvent.keyboard('{Escape}');
		expect(screen.queryByRole('dialog')).toBeNull();
		expect(screen.getByRole('button', { name: '2 tags' })).toHaveFocus();
	});
});
