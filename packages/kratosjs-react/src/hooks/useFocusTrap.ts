import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE =
	'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [contenteditable="true"], [tabindex]:not([tabindex="-1"])';

/** Not in a `display: none`, as what a narrow screen leaves out. */
function isRendered(element: HTMLElement): boolean {
	if (element.checkVisibility) return element.checkVisibility();
	for (let at: HTMLElement | null = element; at; at = at.parentElement) {
		if (getComputedStyle(at).display === 'none') return false;
	}
	return true;
}

const isReachable = (element: HTMLElement) =>
	element.tabIndex >= 0 &&
	!element.closest('[hidden], [inert]') &&
	getComputedStyle(element).visibility !== 'hidden' &&
	isRendered(element);

/** What Tab reaches inside `root`, in order. */
export const reachableIn = (root: ParentNode | null | undefined): HTMLElement[] =>
	[...(root?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter(isReachable);

/**
 * Keeps the keyboard inside an open layer: the focus moves in when it opens, Tab goes round
 * inside it, and the element that had the focus gets it back when it closes.
 * @param initial - What gets the focus first (default: the layer itself, which needs `tabIndex={-1}`)
 */
export function useFocusTrap(
	layer: RefObject<HTMLElement | null>,
	active: boolean,
	initial?: () => HTMLElement | null | undefined,
): void {
	// Read while rendering: an `autoFocus` inside has already taken the focus in the effect
	const before = useRef<Element | null>(null);
	const wasActive = useRef(false);
	if (active && !wasActive.current) before.current = document.activeElement;
	wasActive.current = active;

	useEffect(() => {
		const root = layer.current;
		if (!active || !root) return;
		const focusedBefore = document.activeElement;
		if (!root.contains(document.activeElement)) (initial?.() ?? root).focus();

		const onKeyDown = (event: KeyboardEvent) => {
			// (a trap inside this one has dealt with it: a popup in a drawer)
			if (event.key !== 'Tab' || event.defaultPrevented) return;
			const reachable = reachableIn(root);
			const [first, last] = [reachable[0], reachable[reachable.length - 1]];
			const at = document.activeElement;
			if (first && !(event.shiftKey ? at === first || at === root : at === last)) return;
			event.preventDefault();
			(event.shiftKey ? last : first)?.focus();
		};
		root.addEventListener('keydown', onKeyDown);
		// (a drawer that replaces its loading state opens from an element that is gone)
		const opener = before.current?.isConnected ? before.current : focusedBefore;
		return () => {
			root.removeEventListener('keydown', onKeyDown);
			if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
		};
		// `initial` is only read when the layer opens
	}, [active]);
}
