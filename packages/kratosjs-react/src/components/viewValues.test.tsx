import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { FileUploadField } from './FileUploadField';
import { ViewFieldWrapper } from './utils/ViewFieldWrapper';
import { TextColumnComponent } from './columns/TextColumnComponent';

const cell = (value: unknown, column = {}) =>
	render(
		<TextColumnComponent
			column={{ name: 'v', type: 'text', ...column } as any}
			record={{ v: value }}
			rowIndex={0}
		/>,
	).container.textContent;

describe('a text column', () => {
	it.each([
		[false, 'No'],
		[true, 'Yes'],
		[0, '0'],
		['', ''],
		[null, ''],
		[undefined, ''],
	])('shows %s as %s', (value, text) => expect(cell(value)).toBe(text));
});

it('0 is a value on a record page', () => {
	render(<ViewFieldWrapper label="Left">{0}</ViewFieldWrapper>);
	expect(screen.getByText('0')).toBeInTheDocument();
});

it('a value without spaces breaks instead of leaving the drawer', () => {
	render(<ViewFieldWrapper label="Hash">{'a'.repeat(200)}</ViewFieldWrapper>);
	expect(screen.getByText(/^a+$/)).toHaveClass('[overflow-wrap:anywhere]');
});

describe('a picture kept in the value itself', () => {
	const show = (value: string) =>
		render(<FileUploadField name="logo" label="Logo" {...({ mode: 'view', value } as any)} />).container;

	it('is shown', () => {
		const src = 'data:image/png;base64,iVBORw0KGgo=';
		expect(show(src).querySelector('img')).toHaveAttribute('src', src);
	});

	it('is not when it is an SVG, which can hold scripts', () => {
		expect(show('data:image/svg+xml;base64,PHN2Zy8+').querySelector('img')).toBeNull();
	});
});
