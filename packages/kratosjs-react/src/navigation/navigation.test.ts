import { describe, expect, it } from 'vitest';
import { isNavItemActive, navigationElements, navItemLabel, searchNavigation } from './navigation';

const resource = (label: string, extra: object = {}): any => ({
	slug: label.toLowerCase().replace(/\W+/g, '-'),
	label,
	pluralLabel: label,
	...extra,
});

describe('navigationElements', () => {
	it('sorts single entries and groups by sort, then by name', () => {
		const elements = navigationElements(
			[
				resource('Users'),
				resource('Orders', { navigationGroup: 'Shop', navigationSort: 5 }),
				resource('Carts', { navigationGroup: 'Shop', navigationSort: 2 }),
				resource('Logs', { navigationGroup: 'constructor' }),
				resource('Secret', { hidden: true }),
			],
			[{ slug: 'dashboard', label: 'Dashboard', navigationSort: 1 }],
		);
		expect(
			elements.map(e => (e.type === 'group' ? [e.group, ...e.items.map(navItemLabel)] : navItemLabel(e.item))),
		).toEqual(['Dashboard', ['Shop', 'Carts', 'Orders'], 'Users', ['constructor', 'Logs']]);
	});
});

describe('searchNavigation', () => {
	const elements = navigationElements(
		[
			resource('Payments', { navigationGroup: 'Shop' }),
			resource('Failed payments', { navigationGroup: 'Shop' }),
			resource('Orders', { navigationGroup: 'Shop', navigationKeywords: ['Purchases'] }),
			resource('Pëlqimet', { navigationGroup: 'Security' }),
			resource('Secret payments', { hidden: true }),
		],
		[{ slug: 'pay-report', label: 'Revenue', navigationGroup: 'Reports' }],
	);
	const find = (query: string) => searchNavigation(elements, query).map(navItemLabel);

	it('finds by label, keyword, group and slug, the best first', () => {
		expect(find('pay')).toEqual(['Payments', 'Failed payments', 'Revenue']);
		expect(find('purch')).toEqual(['Orders']);
		expect(find('shop')).toEqual(['Failed payments', 'Orders', 'Payments']);
	});

	it('ignores case and diacritics, and needs every word', () => {
		expect(find('PELQ')).toEqual(['Pëlqimet']);
		expect(find('shop fail')).toEqual(['Failed payments']);
		expect(find('payments nothing')).toEqual([]);
		expect(find('  ')).toEqual([]);
	});
});

it('knows the entry of the open page', () => {
	const page: any = { type: 'page', slug: 'orders' };
	const orders: any = { type: 'resource', slug: 'orders' };
	expect([isNavItemActive(page, '/page/orders/x'), isNavItemActive(orders, '/page/orders')]).toEqual([true, false]);
	expect([isNavItemActive(page, '/orders/1'), isNavItemActive(orders, '/orders/1')]).toEqual([false, true]);
});
