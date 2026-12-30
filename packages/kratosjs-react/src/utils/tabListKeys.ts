import type { KeyboardEvent } from 'react';

/**
 * Arrow keys, Home and End for a `role="tablist"` (`onKeyDown`): the next tab gets the focus and
 * is opened. Its tabs are `role="tab"` buttons, of which only the open one has `tabIndex={0}`.
 */
export function tabListKeys(event: KeyboardEvent<HTMLElement>): void {
	const tabs = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]:not([disabled])')];
	const at = tabs.indexOf(document.activeElement as HTMLElement);
	if (at < 0) return;
	const next = {
		ArrowRight: at + 1,
		ArrowDown: at + 1,
		ArrowLeft: at - 1,
		ArrowUp: at - 1,
		Home: 0,
		End: tabs.length - 1,
	}[event.key];
	if (next === undefined) return;
	event.preventDefault();
	const tab = tabs[(next + tabs.length) % tabs.length];
	tab.focus();
	tab.click();
}
