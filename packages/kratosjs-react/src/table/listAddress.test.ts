import { describe, expect, it } from 'vitest';
import { readListAddress, tableDefaults, writeListAddress } from './listAddress';

const schema = {
	columns: [{ name: 'total', sortable: true }, { name: 'note' }],
	recordsPerPage: 25,
	recordsPerPageOptions: [25, 50],
	defaultSort: { column: 'createdAt', direction: 'desc' },
	tabs: [{ key: 'open', default: true }, { key: 'late' }],
	filters: [
		{ name: 'status', type: 'select', default: 'new', options: { new: 'New', paid: 'Paid' } },
		{ name: 'paid', type: 'ternary' },
		{ name: 'created', type: 'date' },
		{ name: 'email', type: 'custom' },
		{ name: 'owner', type: 'custom', inUrl: true },
		{ name: 'person', type: 'select', inUrl: false, options: { a: 'A' } },
		{ name: 'advanced', type: 'queryBuilder' },
	],
} as any;

const query = (changes: Record<string, unknown> = {}) => ({
	...tableDefaults(schema),
	currentPage: 1,
	searchQuery: '',
	...changes,
});
const write = (changes?: Record<string, unknown>, opened?: string) =>
	writeListAddress(schema, query(changes) as any, opened);

describe('the address of a list', () => {
	it('is empty while the table is as it starts', () => {
		expect(write()).toBe('');
	});

	it('tells what was changed, and reads back as the same', () => {
		const changed = {
			activeTab: 'late',
			currentPage: 3,
			perPage: 50,
			sortColumn: 'total',
			sortDirection: 'desc',
			filters: { paid: false, created: { from: '2026-01-01' }, owner: ['ann', 'bo'] },
		};
		const address = write(changed);
		expect(new URLSearchParams(address).get('sort')).toBe('-total');
		expect(readListAddress(schema, address)).toEqual(changed);
	});

	it('tells the "All" tab and a cleared default apart from the defaults', () => {
		const address = write({ activeTab: null, filters: {} });
		expect(address).toBe('?tab=&filter.status=');
		expect(readListAddress(schema, address)).toMatchObject({ activeTab: null, filters: {} });
	});

	it('leaves out what may be personal, and then the page as well', () => {
		expect(write({ searchQuery: 'jane@example.com', currentPage: 2 })).toBe('');
		expect(write({ filters: { status: 'new', email: 'jane@example.com' }, currentPage: 2 })).toBe('');
		expect(write({ filters: { status: 'new', person: 'a' } })).toBe('');
		expect(write({ queryBuilders: { advanced: [{ field: 'email', value: 'x' }] }, currentPage: 2 })).toBe('');
		expect(readListAddress(schema, '?filter.email=x&filter.person=a').filters).toBeUndefined();
	});

	it('ignores what the table does not have', () => {
		const address = '?tab=gone&sort=secret&page=-1&perPage=100000&filter.status=toString&filter.paid=x';
		expect(readListAddress(schema, address)).toEqual({ currentPage: undefined });
	});

	it('keeps a parameter that is not the table’s', () => {
		expect(write({ activeTab: 'late' }, '?campaign=may&tab=open&page=2')).toBe('?campaign=may&tab=late');
	});
});
