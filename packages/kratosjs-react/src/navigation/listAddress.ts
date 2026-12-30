import { stripPanelBase, withPanelBase } from '../utils/panelPath';

/**
 * The list page on the screen and its address (`/orders`, `?tab=late`). The router does not know the
 * address: the table writes it with `replaceState`, so that a change of a filter adds no history.
 */
interface OpenList {
	path: string;
	search: string;
	/** Marks this list's entries in the browser's history */
	id: string;
}
let openList: OpenList | undefined;

/** What a history entry of a list holds beside the router's own state. */
export const listIdOf = (state: unknown): string | undefined =>
	(state as { kratosList?: string } | null)?.kratosList ?? undefined;

const isAt = (path: string) => stripPanelBase(window.location.pathname) === path;

/** What the address bar holds of this list, when it is at its page. */
export const addressOf = (path: string): string | undefined => (isAt(path) ? window.location.search : undefined);

/** The table shows something else (or was just opened): its address follows, unless a record is open above it. */
export function rememberList(list: OpenList): void {
	openList = list;
	if (!isAt(list.path)) return;
	const { state, location } = { state: window.history.state, location: window.location };
	if (location.search === list.search && listIdOf(state) === list.id) return;
	window.history.replaceState({ ...state, kratosList: list.id }, '', withPanelBase(list.path + list.search));
}

/** The list page is left. */
export function forgetList(id: string): void {
	if (openList?.id === id) openList = undefined;
}

/** The open list's address as it is now, when `path` is its page. */
export const openListAt = (path: string): OpenList | undefined => (openList?.path === path ? openList : undefined);
