import { beforeEach, expect, it } from 'vitest';
import { fromList, restorePageUrl } from './leaveDrawers';

beforeEach(() => window.history.replaceState(null, '', '/orders'));

it('a record opened after another was closed replaces the entry that shows the list twice', () => {
	expect(fromList().replace).toBe(false);
	window.history.pushState(fromList().state, '', '/orders/1');
	restorePageUrl([{ resource: 'orders', recordId: '1', mode: 'view', depth: 0 }]);
	expect(window.location.pathname).toBe('/orders');
	expect(fromList().replace).toBe(true);
});

it('the address goes back to the page a record was opened above', () => {
	window.history.replaceState(null, '', '/customers/7');
	restorePageUrl([{ resource: 'customers', recordId: '7', mode: 'view', depth: 0, originUrl: '/orders?page=2' }]);
	expect(window.location.pathname + window.location.search).toBe('/orders?page=2');
});
