import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { render, screen } from '@testing-library/react';
import { TablePagination } from './TablePagination';

const base = { paginate: true, recordsPerPage: 10, columns: [] } as any;

function renderPagination(props: Partial<React.ComponentProps<typeof TablePagination>>) {
	return render(
		<TablePagination
			schema={base}
			currentPage={1}
			perPage={10}
			totalRecords={0}
			onPageChange={vi.fn()}
			onPageSizeChange={vi.fn()}
			{...props}
		/>,
	);
}

describe('TablePagination (F9 simple pagination)', () => {
	it('shows previous/next without a total or page numbers', () => {
		const onPageChange = vi.fn();
		renderPagination({
			schema: { ...base, simplePagination: true },
			currentPage: 2,
			totalRecords: 20,
			hasNext: true,
			onPageChange,
		});
		expect(screen.getByText('Showing 11 to 20')).toBeTruthy();
		expect(screen.queryByText(/of/)).toBeNull();
		const next = screen.getByLabelText('Next page') as HTMLButtonElement;
		expect(next.disabled).toBe(false);
		next.click();
		expect(onPageChange).toHaveBeenCalledWith(3);
	});

	it('disables next on the last page', () => {
		renderPagination({
			schema: { ...base, simplePagination: true },
			currentPage: 3,
			totalRecords: 24,
			hasNext: false,
		});
		expect((screen.getByLabelText('Next page') as HTMLButtonElement).disabled).toBe(true);
		expect(screen.getByText('Showing 21 to 24')).toBeTruthy();
	});

	it('counted tables keep page numbers and the total', () => {
		renderPagination({ currentPage: 1, totalRecords: 25 });
		expect(screen.getByText('Showing 1 to 10 of 25 results')).toBeTruthy();
		expect(screen.getByText('3')).toBeTruthy();
	});
});
