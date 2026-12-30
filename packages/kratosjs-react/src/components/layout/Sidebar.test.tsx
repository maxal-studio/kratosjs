import { beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { ResourceModalProvider } from '../../contexts/ResourceModalContext';
import { SlotRegistryProvider } from '../../contexts/SlotRegistryContext';
import { Sidebar, type SidebarProps } from './Sidebar';

const entry = (label: string, navigationGroup?: string, extra: object = {}): any => ({
	slug: label.toLowerCase(),
	label,
	pluralLabel: label,
	navigationGroup,
	...extra,
});
const resources = [
	entry('Users'),
	entry('Orders', 'Shop', { badge: 7, badgeColor: 'blue' }),
	entry('Refunds', 'Shop', { badge: 3, badgeColor: 'red' }),
	entry('Carts', 'Shop', { badge: 0, badgeColor: 'red' }),
	entry('Backups', 'System'),
	entry('Logs', 'System'),
];

let go: (path: string) => void;
function Navigate() {
	go = useNavigate();
	return null;
}

const show = (path = '/users', props: Partial<SidebarProps> = {}) =>
	render(
		<MemoryRouter initialEntries={[path]}>
			<SlotRegistryProvider slots={{}}>
				<ResourceModalProvider>
					<Navigate />
					<Sidebar resources={resources} mobileOpen={false} onMobileClose={vi.fn()} {...props} />
				</ResourceModalProvider>
			</SlotRegistryProvider>
		</MemoryRouter>,
	);
const heading = (name: RegExp) => screen.getByRole('button', { name });
const isOpen = (name: RegExp) => heading(name).getAttribute('aria-expanded') === 'true';
const allClosed = { collapsedGroups: ['Shop', 'System'] };

beforeEach(() => localStorage.clear());

describe('groups', () => {
	it('open and close, and the browser remembers it per key', async () => {
		const first = show('/users', { storageKey: 'a' });
		expect(isOpen(/shop/i)).toBe(true);
		await userEvent.click(heading(/shop/i));
		expect(screen.queryByRole('link', { name: /orders/i })).toBeNull();
		first.unmount();

		const again = show('/users', { storageKey: 'a' });
		expect([isOpen(/shop/i), isOpen(/system/i)]).toEqual([false, true]);
		again.unmount();
		show('/users', { storageKey: 'b' });
		expect(isOpen(/shop/i)).toBe(true);
	});

	it('start closed when the panel says so, and a broken memory changes nothing', () => {
		localStorage.setItem('kratosjs_nav_groups', '{"Shop":"yes"');
		show('/users', allClosed);
		expect([isOpen(/shop/i), isOpen(/system/i)]).toEqual([false, false]);
	});

	it('open for the open page, the last one only', async () => {
		show('/orders', allClosed);
		expect(isOpen(/shop/i)).toBe(true);
		expect(screen.getByRole('link', { name: /orders/i })).toHaveAttribute('aria-current', 'page');

		await React.act(async () => go('/logs'));
		expect([isOpen(/shop/i), isOpen(/system/i)]).toEqual([false, true]);
		// (a single entry closes nothing: what is below must not move while it is clicked)
		await React.act(async () => go('/users'));
		expect(isOpen(/system/i)).toBe(true);
		expect(localStorage.length).toBe(0);
	});

	it('can be closed around the open page, and the heading says where it is', async () => {
		show('/orders');
		await userEvent.click(heading(/shop/i));
		expect(isOpen(/shop/i)).toBe(false);
		expect(heading(/shop/i)).toHaveAttribute('aria-current', 'true');
		await React.act(async () => go('/refunds'));
		expect(isOpen(/shop/i)).toBe(true);
	});

	it('tell about the badges inside while closed, the most urgent colour first', async () => {
		show('/users', allClosed);
		const shop = heading(/shop/i);
		expect(shop).toHaveAccessibleName(/Shop.*Orders: 7, Refunds: 3/);
		expect(shop.querySelector('.bg-danger')).not.toBeNull();
		await userEvent.click(shop);
		expect(shop).toHaveAccessibleName('Shop');
	});
});

it('entries are links with an address', () => {
	show('/users', { pages: [{ slug: 'home', label: 'Home' }] });
	expect(screen.getByRole('link', { name: 'Home' })).toHaveAttribute('href', '/page/home');
	expect(screen.getByRole('link', { name: 'Backups' })).toHaveAttribute('href', '/backups');
});
