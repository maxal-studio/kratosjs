import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { FormRenderer } from './FormRenderer';
import { FieldRegistryProvider } from './contexts/FieldRegistryContext';
import type { FieldProps } from './types';

// A field that only counts how often it renders.
const renders: Record<string, number> = {};
function CounterField(props: FieldProps) {
	renders[props.name] = (renders[props.name] ?? 0) + 1;
	return <div data-testid={`counter-${props.name}`}>{props.label}</div>;
}

function renderForm(components: any[]) {
	for (const k of Object.keys(renders)) delete renders[k];
	render(
		<FieldRegistryProvider customFields={{ counter: CounterField }}>
			<FormRenderer schema={{ type: 'form', components }} onSubmit={vi.fn()} />
		</FieldRegistryProvider>,
	);
	return screen.getByLabelText('Title') as HTMLInputElement;
}

function type(input: HTMLInputElement, text: string) {
	for (let i = 1; i <= text.length; i++) {
		act(() => {
			fireEvent.change(input, { target: { value: text.slice(0, i) } });
		});
	}
}

const title = { type: 'text-input', name: 'title', label: 'Title' };

describe('form re-renders', () => {
	it('typing in one field does not re-render an unrelated field', () => {
		const input = renderForm([title, { type: 'counter', name: 'other', label: 'Other' }]);
		const before = renders.other;
		type(input, 'hello');
		expect(renders.other).toBe(before);
	});

	it('…nor an unrelated field inside tabs', () => {
		const input = renderForm([
			{
				type: 'tabs',
				name: 'tabs',
				schema: [
					{
						type: 'tab',
						label: 'A',
						isLayout: true,
						schema: [title, { type: 'counter', name: 'other', label: 'Other' }],
					},
				],
			},
		]);
		const before = renders.other;
		type(input, 'hello');
		expect(renders.other).toBe(before);
	});

	it('a field whose structured condition reads the typed field still reacts', () => {
		const input = renderForm([
			title,
			{ type: 'counter', name: 'dep', label: 'Dep', hiddenWhen: { op: 'eq', field: 'title', value: 'hide' } },
		]);
		expect(screen.queryByTestId('counter-dep')).not.toBeNull();
		type(input, 'hide');
		expect(screen.queryByTestId('counter-dep')).toBeNull();
	});

	it('a field whose serialized condition reads the typed field still reacts', () => {
		const input = renderForm([
			title,
			{ type: 'counter', name: 'dep', label: 'Dep', hiddenFn: "({ get }) => get('title') === 'hide'" },
		]);
		type(input, 'hide');
		expect(screen.queryByTestId('counter-dep')).toBeNull();
	});

	it('a rule condition on another field is honoured', async () => {
		const input = renderForm([
			title,
			{
				type: 'text-input',
				name: 'code',
				label: 'Code',
				validation: { rules: [{ rule: 'required', condition: { op: 'eq', field: 'title', value: 'x' } }] },
			},
		]);
		type(input, 'x');
		const code = screen.getByLabelText(/Code/);
		expect(code.closest('div')?.parentElement?.textContent).toContain('*');
	});
});
