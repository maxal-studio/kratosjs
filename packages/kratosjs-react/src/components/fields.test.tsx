import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FormProvider, useForm, type UseFormReturn } from 'react-hook-form';
import { DateTimePickerField } from './DateTimePickerField';
import { ToggleField } from './ToggleField';
import { CheckboxField } from './CheckboxField';
import { RadioField } from './RadioField';
import { ColorPickerField } from './ColorPickerField';
import { TextareaField } from './TextareaField';
import { Input, Textarea } from './ui/Input';

let form: UseFormReturn<any>;
const onSubmit = vi.fn();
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

const submit = async () => {
	fireEvent.click(screen.getByText('Submit'));
	await act(async () => {});
};

afterEach(() => onSubmit.mockReset());

describe.each([
	['America/New_York', '05:30', '2024-03-15T14:00:00.000Z'],
	['Asia/Tokyo', '18:30', '2024-03-15T01:00:00.000Z'],
])('DateTimePickerField in %s', (timezone, localTime, tenLocal) => {
	beforeEach(() => void vi.stubEnv('TZ', timezone));
	afterEach(() => vi.unstubAllEnvs());

	const show = (value: unknown, format?: string, props = {}) => {
		render(
			<Form defaults={{ at: value }}>
				<DateTimePickerField type="date-time-picker" name="at" label="At" format={format} {...props} />
			</Form>,
		);
		return screen.getByLabelText('At') as HTMLInputElement;
	};
	const DATETIME = 'YYYY-MM-DD HH:mm';

	it('shows a moment in the local time, and stores an edit as a moment again', async () => {
		const input = show('2024-03-15T09:30:12.000Z', DATETIME);
		expect(input).toHaveValue(`2024-03-15T${localTime}`);
		// Passing through the field changes nothing
		fireEvent.focus(input);
		fireEvent.blur(input);
		expect(form.getValues('at')).toBe('2024-03-15T09:30:12.000Z');
		fireEvent.change(input, { target: { value: '' } });
		fireEvent.change(input, { target: { value: '2024-03-15T10:00' } });
		await submit();
		expect(onSubmit).toHaveBeenCalledWith({ at: tenLocal });
		expect(input).toHaveValue('2024-03-15T10:00');
		// A year is typed digit by digit
		fireEvent.change(input, { target: { value: '0002-03-15T10:00' } });
		expect(input).toHaveValue('0002-03-15T10:00');
	});

	it('stores a new value of a moment field as a moment', async () => {
		const input = show(undefined, DATETIME, { instant: true });
		fireEvent.change(input, { target: { value: '2024-03-15T10:00' } });
		await submit();
		expect(onSubmit).toHaveBeenCalledWith({ at: tenLocal });
	});

	it.each([
		['America/New_York', '2024-03-15T05:30', '2024-07-01T14:00:00.000Z'],
		['Asia/Kolkata', '2024-03-15T15:00', '2024-07-01T04:30:00.000Z'],
		['Europe/Tirane', '2024-03-15T10:30', '2024-07-01T08:00:00.000Z'],
	])('shows and takes a moment in %s', async (timezone, shown, stored) => {
		const input = show('2024-03-15T09:30:12.000Z', DATETIME, { instant: true, timezone });
		expect(input).toHaveValue(shown);
		fireEvent.change(input, { target: { value: '2024-07-01T10:00' } });
		await submit();
		expect(onSubmit).toHaveBeenCalledWith({ at: stored });
	});

	it('takes a time on the day the clocks change', async () => {
		const input = show(undefined, DATETIME, { instant: true, timezone: 'America/New_York' });
		fireEvent.change(input, { target: { value: '2024-03-10T01:30' } });
		await submit();
		expect(onSubmit).toHaveBeenLastCalledWith({ at: '2024-03-10T06:30:00.000Z' });
		fireEvent.change(input, { target: { value: '2024-03-10T03:30' } });
		await submit();
		expect(onSubmit).toHaveBeenLastCalledWith({ at: '2024-03-10T07:30:00.000Z' });
	});

	it('uses the local time for a timezone the browser does not know', () => {
		const input = show('2024-03-15T09:30:12.000Z', DATETIME, { instant: true, timezone: 'Mars/Crater' });
		expect(input).toHaveValue(`2024-03-15T${localTime}`);
	});

	it('keeps texts without a timezone as they are', async () => {
		const input = show('2024-03-15 10:30:00', DATETIME);
		expect(input).toHaveValue('2024-03-15T10:30');
		fireEvent.change(input, { target: { value: '2024-03-15T11:00' } });
		await submit();
		expect(onSubmit).toHaveBeenCalledWith({ at: '2024-03-15T11:00' });
	});

	it.each([
		['10:30', 'HH:mm', '10:30'],
		['2024-03-15', undefined, '2024-03-15'],
		// How a Date made of a day arrives
		['2024-03-15T00:00:00.000Z', undefined, '2024-03-15'],
		['no date', undefined, ''],
		['no date', DATETIME, ''],
	])('shows %s (%s) as "%s"', async (value, format, shown) => {
		const input = show(value, format);
		expect(input).toHaveValue(shown);
		fireEvent.blur(input);
		await submit();
		expect(onSubmit).toHaveBeenCalledWith({ at: value });
	});

	it('limits the input in the local time', () => {
		const input = show('', DATETIME, { minDate: '2024-03-15T09:30:00.000Z', maxDate: 'nonsense' });
		expect(input).toHaveAttribute('min', `2024-03-15T${localTime}`);
		expect(input).not.toHaveAttribute('max');
	});

	it('shows a day as that day in a view', () => {
		render(
			<DateTimePickerField
				type="date-time-picker"
				name="at"
				mode="view"
				value="2024-03-15T00:00:00.000Z"
				displayFormat="DD/MM/YYYY"
			/>,
		);
		expect(screen.getByText('15/03/2024')).toBeInTheDocument();
	});
});

describe('ToggleField', () => {
	it('is one named switch', async () => {
		render(
			<Form defaults={{ on: false }}>
				<ToggleField type="toggle" name="on" label="Active" />
			</Form>,
		);
		const toggle = screen.getByRole('switch', { name: 'Active' });
		await userEvent.tab();
		expect(toggle).toHaveFocus();
		await userEvent.keyboard(' ');
		expect(toggle).toBeChecked();
		expect(form.getValues('on')).toBe(true);
	});

	it.each(['disabled', 'readOnly'])('cannot be flipped when %s, and keeps its value', async lock => {
		render(
			<Form defaults={{ on: true }}>
				<ToggleField type="toggle" name="on" label="Active" validation={required} {...{ [lock]: true }} />
			</Form>,
		);
		await userEvent.click(screen.getByText('Active'));
		await userEvent.tab();
		await userEvent.keyboard(' ');
		await submit();
		expect(onSubmit).toHaveBeenCalledWith({ on: true });
	});
});

describe('labels, errors and focus', () => {
	const options = { a: 'Alpha', b: 'Beta' };
	it.each([
		['radiogroup', <RadioField type="radio" name="f" label="Field" options={options} validation={required} />],
		['checkbox', <CheckboxField type="checkbox" name="f" label="Field" validation={required} />],
		['switch', <ToggleField type="toggle" name="f" label="Field" validation={required} />],
		['textbox', <TextareaField type="textarea" name="f" label="Field" maxLength={5} validation={required} />],
	])('ties a %s to its label and error, and focuses it after a failed submit', async (role, field) => {
		render(<Form>{field}</Form>);
		const control = screen.getByRole(role, { name: 'Field' });
		expect(control).toHaveAttribute('aria-required', 'true');
		await submit();
		await waitFor(() => expect(control).toHaveAttribute('aria-invalid', 'true'));
		expect(control).toHaveAccessibleDescription('This field is required');
		expect(control.contains(document.activeElement)).toBe(true);
	});

	it('a locked radio group and checkbox keep their value', async () => {
		render(
			<Form defaults={{ r: 'gone', c: true }}>
				<RadioField type="radio" name="r" label="R" options={options} validation={required} readOnly />
				<CheckboxField type="checkbox" name="c" label="C" validation={required} readOnly />
			</Form>,
		);
		expect(screen.getByRole('radio', { name: 'Alpha' })).toBeDisabled();
		expect(screen.getByRole('checkbox', { name: 'C' })).toBeDisabled();
		await submit();
		expect(onSubmit).toHaveBeenCalledWith({ r: 'gone', c: true });
	});

	it('leaving a color field does not store black', () => {
		render(
			<Form defaults={{ color: null }}>
				<ColorPickerField type="color-picker" name="color" label="Color" />
			</Form>,
		);
		const input = screen.getByLabelText('Color');
		fireEvent.blur(input);
		expect(form.getValues('color')).toBeNull();
		fireEvent.input(input, { target: { value: '#ff0000' } });
		expect(form.getValues('color')).toBe('#ff0000');
	});

	it('Input and Textarea say they are invalid and look read-only', () => {
		render(
			<>
				<Input invalid aria-label="i" readOnly />
				<Textarea invalid aria-label="t" readOnly />
			</>,
		);
		for (const field of screen.getAllByRole('textbox')) {
			expect(field).toHaveAttribute('aria-invalid', 'true');
			expect(field).toHaveClass('bg-muted');
		}
	});
});
