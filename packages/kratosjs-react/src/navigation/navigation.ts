import type { PageMetadata, ResourceMetadata } from '../components/layout/Sidebar';

export type NavItem = (ResourceMetadata & { type: 'resource' }) | (PageMetadata & { type: 'page' });

/** A line of the navigation: a single entry, or a group with its entries. */
export type NavElement = { type: 'ungrouped'; item: NavItem } | { type: 'group'; group: string; items: NavItem[] };

export const navItemKey = (item: NavItem) => `${item.type}-${item.slug}`;
export const navItemLabel = (item: NavItem) => (item.type === 'resource' ? item.pluralLabel : item.label);
export const navItemPath = (item: NavItem) => (item.type === 'page' ? `/page/${item.slug}` : `/${item.slug}`);
export const navItemIcon = (item: NavItem) => item.icon || (item.type === 'page' ? 'FileText' : 'Menu');

/** Whether the entry's page is the open one, by the router's path. */
export function isNavItemActive(item: NavItem, path: string): boolean {
	const [first, second] = path.split('/').filter(Boolean);
	return item.type === 'page' ? first === 'page' && second === item.slug : first === item.slug;
}

function bySortThen(sortA: number | undefined, sortB: number | undefined, otherwise: () => number): number {
	if (sortA !== undefined && sortB !== undefined) return sortA - sortB;
	if (sortA !== undefined) return -1;
	if (sortB !== undefined) return 1;
	return otherwise();
}

/** The navigation as the sidebar shows it: hidden entries left out, groups by their first entry's sort. */
export function navigationElements(resources: ResourceMetadata[], pages: PageMetadata[]): NavElement[] {
	const items: NavItem[] = [
		...resources.map(resource => ({ ...resource, type: 'resource' as const })),
		...pages.map(page => ({ ...page, type: 'page' as const })),
	]
		.filter(item => !item.hidden)
		.sort((a, b) => bySortThen(a.navigationSort, b.navigationSort, () => a.label.localeCompare(b.label)));

	const elements: NavElement[] = [];
	const groups = new Map<string, NavItem[]>();
	for (const item of items) {
		if (!item.navigationGroup) {
			elements.push({ type: 'ungrouped', item });
			continue;
		}
		const group = groups.get(item.navigationGroup);
		if (group) group.push(item);
		else groups.set(item.navigationGroup, [item]);
	}
	for (const [group, members] of groups) elements.push({ type: 'group', group, items: members });

	// (the members are sorted: the first one has the lowest sort, if any has one)
	const sortOf = (element: NavElement) =>
		element.type === 'group' ? element.items[0].navigationSort : element.item.navigationSort;
	const nameOf = (element: NavElement) => (element.type === 'group' ? element.group : element.item.label);
	return elements.sort((a, b) =>
		bySortThen(sortOf(a), sortOf(b), () => {
			if (a.type !== b.type) return a.type === 'ungrouped' ? -1 : 1;
			return nameOf(a).localeCompare(nameOf(b));
		}),
	);
}

/** Lower case and without diacritics, so `e` finds `ë`. */
const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** How well one typed word fits an entry (lower is better), or undefined when it does not. */
function fit(word: string, label: string, item: NavItem): number | undefined {
	if (label.startsWith(word)) return 0;
	if (label.split(/[^\p{L}\p{N}]+/u).some(part => part.startsWith(word))) return 1;
	if (label.includes(word) || plain(item.label).includes(word)) return 2;
	if (item.navigationKeywords?.some(keyword => plain(keyword).includes(word))) return 3;
	if (item.navigationGroup && plain(item.navigationGroup).includes(word)) return 4;
	return item.slug.toLowerCase().includes(word) ? 5 : undefined;
}

/** The entries every typed word fits, the best first. */
export function searchNavigation(elements: NavElement[], query: string, limit = 8): NavItem[] {
	const typed = plain(query.trim());
	if (!typed) return [];
	const words = typed.split(/\s+/);
	const found: { item: NavItem; score: number }[] = [];
	for (const item of elements.flatMap(element => (element.type === 'group' ? element.items : [element.item]))) {
		const label = plain(navItemLabel(item));
		const fits = words.map(word => fit(word, label, item));
		if (fits.includes(undefined)) continue;
		const score = label.startsWith(typed) ? -1 : (fits as number[]).reduce((sum, value) => sum + value, 0);
		found.push({ item, score });
	}
	return found
		.sort((a, b) => a.score - b.score)
		.slice(0, limit)
		.map(({ item }) => item);
}
