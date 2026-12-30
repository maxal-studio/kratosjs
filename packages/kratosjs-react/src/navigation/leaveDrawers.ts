import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useResourceModal, type ModalState } from '../contexts/ResourceModalContext';
import { stripPanelBase, withPanelBase } from '../utils/panelPath';
import { buildModalPath } from '../utils/modalUrl';
import { useStableCallback } from '../hooks/useStableCallback';
import { hasUnsavedChanges, useLeaveUnsaved } from '../hooks/useUnsavedChanges';
import { openListAt } from './listAddress';

/** The page in the address bar, without the panel's base path (the router may not know it: drawers replace it). */
export const currentUrl = () => stripPanelBase(window.location.pathname) + window.location.search;

/** Marks a history entry of a record that was closed: the entry before it shows the same list. */
const LIST_AGAIN = { kratosListAgain: true };
/** Marks a history entry of a record that was opened from a page: the entry before it is that page. */
const FROM_LIST = { kratosFromList: true };

/**
 * How a record is opened from the list (options of `navigate`). After a closed record the current
 * entry shows the list a second time and is replaced: Back would seem to do nothing once per
 * opened record.
 */
export const fromList = () => ({ replace: window.history.state?.kratosListAgain === true, state: FROM_LIST });

// (what is given to `navigate` is in the router's `usr`)
const openedFromList = (state = window.history.state): boolean =>
	Boolean(state?.kratosFromList || state?.usr?.kratosFromList);

/** Write the address of a drawer opened on this page as an entry of its own: Back closes it. */
export function writeOpened(path: string): void {
	const { replace, state } = fromList();
	window.history[replace ? 'replaceState' : 'pushState'](state, '', withPanelBase(path));
}

/** The state for the entry of an open record when its address is replaced. */
export const recordState = () => (openedFromList() ? FROM_LIST : null);

/** Put the address of the page under the open drawers back, as when they are all closed. */
export function restorePageUrl(drawers: ModalState[]): void {
	const root = drawers[0];
	if (!root) return;
	// A list below the drawers may have gone on: its address is the one it has now
	const restore = (url: string, mark = {}) => {
		const path = url.split('?')[0];
		const list = openListAt(path);
		const state = { ...mark, ...(list ? { kratosList: list.id } : {}) };
		window.history.replaceState(
			Object.keys(state).length > 0 ? state : null,
			'',
			withPanelBase(list ? list.path + list.search : url),
		);
	};
	if (root.originUrl) {
		// Opened from another page: back to where the user was
		restore(root.originUrl, openedFromList() ? LIST_AGAIN : {});
		return;
	}
	const firstSegment = stripPanelBase(window.location.pathname).split('/').filter(Boolean)[0] ?? '';
	if (firstSegment === root.resource) {
		restore(`/${root.resource}`, openedFromList() ? LIST_AGAIN : {});
	}
}

/**
 * Close every drawer before another page is opened. The address goes back first, so the
 * browser's Back button returns to the page and not to a record that was open above it.
 */
export function useLeaveDrawers(): () => void {
	const { modalStack, closeAllModals } = useResourceModal();
	return () => {
		if (modalStack.length === 0) return;
		restorePageUrl(modalStack);
		closeAllModals();
	};
}

/** Open a page of the panel from anywhere, also from above open drawers. */
export function useOpenPage(): (path: string) => void {
	const navigate = useNavigate();
	const leaveDrawers = useLeaveDrawers();
	return path => {
		leaveDrawers();
		navigate(path);
		// What had the focus may be gone: the keyboard goes on in the page
		requestAnimationFrame(() => document.querySelector<HTMLElement>('main')?.focus());
	};
}

/**
 * The browser's Back (or Forward) to another address closes the open drawers. With unsaved input
 * it asks first; to stay, the address of the drawer is put back.
 */
export function useBackClosesDrawers(): void {
	const { modalStack, closeAllModals } = useResourceModal();
	const leave = useLeaveUnsaved();
	const asking = useRef(false);
	const onBack = useStableCallback(() => {
		if (modalStack.length === 0 || asking.current) return;
		const address = modalStack.map(buildModalPath).filter(Boolean).pop();
		if (address === stripPanelBase(window.location.pathname)) return;
		if (!hasUnsavedChanges()) return closeAllModals();
		asking.current = true;
		leave(
			0,
			() => {
				asking.current = false;
				closeAllModals();
			},
			() => {
				asking.current = false;
				if (address) window.history.pushState(FROM_LIST, '', withPanelBase(address));
			},
		);
	});
	// (not the router's location: it does not change for an entry the router did not write. And
	// before the router, which opens the record of the new address)
	useEffect(() => {
		window.addEventListener('popstate', onBack, { capture: true });
		return () => window.removeEventListener('popstate', onBack, { capture: true });
	}, [onBack]);
}
