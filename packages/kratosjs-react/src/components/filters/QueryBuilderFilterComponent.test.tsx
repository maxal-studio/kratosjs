import { expect, it, vi } from 'vitest';
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryBuilderFilterComponent } from './QueryBuilderFilterComponent';

const filter = {
	type: 'queryBuilder',
	name: 'advanced',
	label: 'Advanced',
	constraints: [
		{
			name: 'role',
			label: 'Role',
			dataType: 'select',
			operators: [
				{ name: 'equals', label: 'Is' },
				{ name: 'in', label: 'Is any of', settings: { options: { admin: 'Admin', user: 'User' } } },
			],
		},
		{ name: 'code', label: 'Code', dataType: 'text', operators: [{ name: 'in', label: 'Is any of' }] },
		{ name: 'active', label: 'Active', dataType: 'boolean', operators: [{ name: 'equals', label: 'Is' }] },
	],
} as any;

function open() {
	const onChange = vi.fn();
	render(<QueryBuilderFilterComponent filter={filter} onChange={onChange} />);
	fireEvent.click(screen.getByRole('button', { name: /advanced/i }));
	fireEvent.click(screen.getByRole('button', { name: /^\+ add rule$/i }));
	const applied = () => {
		fireEvent.click(screen.getByRole('button', { name: /apply/i }));
		return onChange.mock.lastCall![0].map((rule: any) => rule.data);
	};
	const pick = (name: RegExp, value: string) =>
		fireEvent.change(screen.getByRole('combobox', { name }), { target: { value } });
	return { applied, pick };
}

it('a choice is picked by its name, and several are sent as a list', () => {
	const { applied, pick } = open();
	pick(/operator/i, 'in');
	fireEvent.click(screen.getByRole('checkbox', { name: 'Admin' }));
	fireEvent.click(screen.getByRole('checkbox', { name: 'User' }));
	expect(applied()).toEqual([{ operator: 'in', settings: { field: 'role', value: ['admin', 'user'] } }]);
});

it('without choices a list is typed, separated by commas', () => {
	const { applied, pick } = open();
	pick(/field/i, 'code');
	fireEvent.change(screen.getByRole('textbox', { name: /value/i }), { target: { value: 'A1, B2,' } });
	expect(applied()).toEqual([{ operator: 'in', settings: { field: 'code', value: ['A1', 'B2'] } }]);
});

it('a yes/no field offers yes and no', () => {
	const { applied, pick } = open();
	pick(/field/i, 'active');
	pick(/value/i, 'false');
	expect(applied()).toEqual([{ operator: 'equals', settings: { field: 'active', value: 'false' } }]);
});
