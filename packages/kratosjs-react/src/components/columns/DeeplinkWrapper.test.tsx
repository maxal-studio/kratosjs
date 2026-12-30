import { beforeEach, expect, it, vi } from 'vitest';
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { DeeplinkWrapper } from './DeeplinkWrapper';
import { ResourceModalProvider, useResourceModal } from '../../contexts/ResourceModalContext';

let stack: ReturnType<typeof useResourceModal>['modalStack'];
let routed: string;

beforeEach(() => window.history.replaceState(null, '', '/orders?tab=late'));

function Probe() {
	stack = useResourceModal().modalStack;
	const { pathname, search } = useLocation();
	routed = pathname + search;
	return null;
}

function show(deeplink: Record<string, unknown>, record: Record<string, unknown> = {}) {
	render(
		<MemoryRouter>
			<ResourceModalProvider>
				<Probe />
				<DeeplinkWrapper column={{ name: 'game', type: 'text', deeplink } as any} record={record} value="Chess">
					Chess
				</DeeplinkWrapper>
			</ResourceModalProvider>
		</MemoryRouter>,
	);
}

it('opens the record the server named, above the page as its address is now', () => {
	show({ resource: 'games', idField: 'gameRow' }, { __links: { game: '7' } });
	const link = screen.getByRole('link', { name: 'Chess' });
	expect(link.getAttribute('href')).toBe('/games/7');
	fireEvent.click(link);
	expect(stack).toMatchObject([{ resource: 'games', recordId: '7', mode: 'view', originUrl: '/orders?tab=late' }]);
});

it('is plain text in a row without a linked record', () => {
	show({ resource: 'games', idField: 'gameRow' }, { __links: {}, gameRow: 7 });
	expect(screen.queryByRole('link')).toBeNull();
	expect(screen.getByText('Chess')).toBeTruthy();
});

it('reads the row itself when an app’s own endpoint sent it', () => {
	show({ resource: 'games', idField: 'game.id' }, { game: { id: 9 } });
	expect(screen.getByRole('link').getAttribute('href')).toBe('/games/9');
});

it('opens a list on a tab', () => {
	show({ resource: 'refunds', tab: 'to do' });
	const link = screen.getByRole('link');
	expect(link.getAttribute('href')).toBe('/refunds?tab=to%20do');
	fireEvent.click(link);
	expect(routed).toBe('/refunds?tab=to%20do');
});

it('leaves a click with ctrl or cmd to the browser', () => {
	show({ resource: 'games', id: '3' });
	const left = vi.fn();
	// (the last listener: jsdom cannot follow a link)
	const last = (event: Event) => {
		left(event.defaultPrevented);
		event.preventDefault();
	};
	window.addEventListener('click', last, { once: true });
	const link = screen.getByRole('link');
	link.addEventListener('click', event => last(event), { once: true });
	fireEvent.click(link, { metaKey: true });
	expect(left).toHaveBeenCalledWith(false);
	expect(stack).toEqual([]);
	window.removeEventListener('click', last);
});
