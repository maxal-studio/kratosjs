import { useState } from 'react';

const read = (key: string): Map<string, boolean> => {
	try {
		const stored: unknown = JSON.parse(localStorage.getItem(key) ?? '{}');
		if (!stored || typeof stored !== 'object') return new Map();
		return new Map(Object.entries(stored).filter(([, open]) => typeof open === 'boolean'));
	} catch {
		return new Map(); // no storage, or not ours
	}
};

const write = (key: string, choices: Map<string, boolean>) => {
	try {
		localStorage.setItem(key, JSON.stringify(Object.fromEntries(choices)));
	} catch {
		// No storage: the choice holds until the page is reloaded
	}
};

interface NavigationGroups {
	isOpen: (group: string) => boolean;
	toggle: (group: string) => void;
}

/**
 * Which groups of the sidebar are open. The user's own choices are kept in the browser (only
 * where they differ from the panel's default, so a changed default reaches everyone else).
 * Opening a page opens its group; at most one group is open for that reason alone, the last one.
 * @param storageKey - Must differ per panel and user
 * @param active - The open page's entry and group
 */
export function useNavigationGroups(
	storageKey: string,
	collapsedGroups: string[],
	active: { key: string; group?: string } | undefined,
): NavigationGroups {
	const [choices, setChoices] = useState(() => read(storageKey));
	const [visit, setVisit] = useState<{ page?: string; opened?: string }>({});
	const byDefault = (group: string) => !collapsedGroups.includes(group);
	const isChosenOpen = (group: string) => choices.get(group) ?? byDefault(group);

	// Another page was opened: derived while rendering, so its group is never seen closed first
	let { opened } = visit;
	const page = active && JSON.stringify([active.key, active.group]);
	if (page !== visit.page) {
		if (active?.group !== undefined && !isChosenOpen(active.group)) opened = active.group;
		setVisit({ page, opened });
	}

	const isOpen = (group: string) => group === opened || isChosenOpen(group);
	const toggle = (group: string) => {
		const open = !isOpen(group);
		const next = new Map(choices);
		if (open === byDefault(group)) next.delete(group);
		else next.set(group, open);
		setChoices(next);
		write(storageKey, next);
		if (group === opened) setVisit({ page, opened: undefined });
	};
	return { isOpen, toggle };
}
