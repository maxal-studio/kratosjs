import type { Panel } from '../Panel';
import { NavigationBadge, NavigationOptions, PanelMetadata, ResourceMetadata } from './types';
import { AuthUser } from '../auth/types';
import { checkOperationAccess, isResourceAuthorized } from './access';
import type { PageAccessCheckHook } from './PanelHooks';
import { getLogger } from '../http/logger';
import { parseDuration } from '../auth/duration';

/**
 * Build panel metadata for frontend consumption.
 * Hidden resources/pages keep their hidden flag; excluded ones are omitted entirely.
 * The result can be filtered by the registered metadata filter hook.
 */
export function buildPanelMetadata(panel: Panel, user?: AuthUser): PanelMetadata | Promise<PanelMetadata> {
	// Before sign-in only the branding the login page shows: the navigation (resource and
	// page names) is not public
	if (panel.getAuthService() && !user) {
		return {
			id: panel.getId(),
			...(panel.getTitle() ? { title: panel.getTitle() } : {}),
			...(panel.getIcon() ? { icon: panel.getIcon() } : {}),
			...(panel.getFavicon() ? { favicon: panel.getFavicon() } : {}),
			basePath: panel.getBasePath(),
			resources: [],
			pages: [],
			globalSearchAvailable: false,
		};
	}

	const resources: PanelMetadata['resources'] = [];
	const pages: PanelMetadata['pages'] = [];
	const searchable = new Set<string>();

	for (const [slug, registered] of panel.getResources()) {
		// Skip excluded resources
		if (registered.resourceClass.excluded) {
			continue;
		}

		// Check if this resource has globally searchable attributes
		const searchableFields = registered.resourceClass.getGloballySearchableAttributes();
		if (searchableFields && searchableFields.length > 0) {
			searchable.add(slug);
		}

		const entry = {
			slug,
			label: registered.resourceClass.getLabel(),
			pluralLabel: registered.resourceClass.getPluralLabel(),
			icon: registered.resourceClass.getIcon(),
			navigationGroup: registered.resourceClass.getNavigationGroup(),
			navigationSort: registered.resourceClass.getNavigationSort(),
			// (a hidden entry is not found by the search)
			navigationKeywords: registered.resourceClass.hidden
				? undefined
				: registered.resourceClass.getNavigationKeywords(),
			hidden: registered.resourceClass.hidden,
		} as ResourceMetadata;
		// The has* flags build the resource's form and table (the request's builds, shared
		// with the rest of the request): computed when first read, so callers that only
		// need the navigation (badges) build nothing
		lazyFlag(entry, 'hasForm', () => (panel.resourceForm(registered).toJSON().components?.length ?? 0) > 0);
		lazyFlag(entry, 'hasTable', () => (panel.resourceTable(registered).toJSON().columns?.length ?? 0) > 0);
		lazyFlag(entry, 'hasActions', () => registered.resourceClass.hasActions());
		lazyFlag(entry, 'hasRelations', () => registered.resourceClass.hasRelations());
		resources.push(entry);
	}

	resources.sort(byNavigationSortThenLabel);

	// Add pages to metadata
	for (const [slug, PageClass] of panel.getPages()) {
		// Skip excluded pages
		if (PageClass.excluded) {
			continue;
		}

		pages.push({
			slug,
			label: PageClass.label,
			icon: PageClass.icon,
			navigationGroup: PageClass.navigationGroup,
			navigationSort: PageClass.navigationSort,
			navigationKeywords: PageClass.hidden ? undefined : PageClass.navigationKeywords,
			hidden: PageClass.hidden,
		});
	}

	pages.sort(byNavigationSortThenLabel);

	// Custom component type names registered by plugins. The matching React
	// components are bundled into the app's admin client via plugin client
	// manifests, so the metadata only carries the names (informational).
	const components = panel.getCustomComponents();
	const customBlocks = [...components.blocks];
	const customFields = [...components.fields];
	const customColumns = [...components.columns];
	const customWidgets = [...components.widgets];

	const metadata: PanelMetadata = {
		id: panel.getId(),
		...(panel.getTitle() ? { title: panel.getTitle() } : {}),
		...(panel.getIcon() ? { icon: panel.getIcon() } : {}),
		...(panel.getFavicon() ? { favicon: panel.getFavicon() } : {}),
		basePath: panel.getBasePath(),
		resources,
		pages,
		globalSearchAvailable: searchable.size > 0,
		...(customBlocks.length > 0 ? { customBlocks } : {}),
		...(customFields.length > 0 ? { customFields } : {}),
		...(customColumns.length > 0 ? { customColumns } : {}),
		...(customWidgets.length > 0 ? { customWidgets } : {}),
	};

	const finish = (result: PanelMetadata) => {
		const answer = panel.hooks.metadataFilter ? panel.hooks.metadataFilter(result, user) : result;
		return answer instanceof Promise ? answer.then(forUser) : forUser(answer);
	};
	// What depends on the entries this user keeps
	const options = navigationOptions(panel, [...resources, ...pages]);
	const forUser = (answer: PanelMetadata): PanelMetadata => ({
		...answer,
		globalSearchAvailable: answer.globalSearchAvailable && answer.resources.some(r => searchable.has(r.slug)),
		...navigationOf(answer, options),
	});
	// Entries this user may not open are out of the navigation: resources with their own
	// authorize(), and pages the pageAccessCheck hook refuses
	const guarded = [...panel.getResources().values()].filter(
		r => typeof (r.resourceClass as any).authorize === 'function',
	);
	const { pageAccessCheck } = panel.hooks;
	if (guarded.length > 0 || (pageAccessCheck && pages.length > 0)) {
		const refusedResources = guarded.map(async r =>
			(await isResourceAuthorized(panel, r.resourceClass, user)) ? undefined : r.resourceClass.getSlug(),
		);
		const refusedPages = pages.map(async ({ slug }) =>
			!pageAccessCheck || (await isPageAllowed(pageAccessCheck, slug, user)) ? undefined : slug,
		);
		return Promise.all([Promise.all(refusedResources), Promise.all(refusedPages)]).then(([noResources, noPages]) =>
			finish({
				...metadata,
				resources: metadata.resources.filter(r => !noResources.includes(r.slug)),
				pages: metadata.pages.filter(p => !noPages.includes(p.slug)),
			}),
		);
	}
	return finish(metadata);
}

async function isPageAllowed(check: PageAccessCheckHook, slug: string, user?: AuthUser): Promise<boolean> {
	try {
		return Boolean(await check(slug, user));
	} catch (error) {
		getLogger().error(`Page "${slug}" left out of the navigation: its access check failed`, { error });
		return false; // fail closed
	}
}

/** Seconds between two requests for the badges, at least and (a browser's timer ends at 24 days) at most. */
const MIN_BADGES_EVERY = 30;
const MAX_BADGES_EVERY = 86_400;

/** `panel.navigation()` for the page. Closed groups: only those of this user, as a name may tell something. */
function navigationOf(metadata: PanelMetadata, options: NavigationOptions): Pick<PanelMetadata, 'navigation'> {
	const names = new Set<string>();
	for (const { navigationGroup, hidden } of [...metadata.resources, ...metadata.pages]) {
		if (navigationGroup && !hidden && startsCollapsed(options, navigationGroup)) names.add(navigationGroup);
	}
	const navigation = {
		...(names.size > 0 ? { collapsedGroups: [...names] } : {}),
		...(options.badgesEvery
			? {
					badgesEvery: Math.min(
						MAX_BADGES_EVERY,
						Math.max(MIN_BADGES_EVERY, parseDuration(options.badgesEvery)),
					),
				}
			: {}),
	};
	return Object.keys(navigation).length > 0 ? { navigation } : {};
}

function startsCollapsed({ groups, collapsed = false }: NavigationOptions, name: string): boolean {
	const own = groups && Object.keys(groups).includes(name) ? groups[name].collapsed : undefined;
	return own ?? collapsed;
}

/** The unknown group names already reported: a typo is told once, not on every request. */
const reported = new WeakMap<Panel, Set<string>>();

/** `panel.navigation()` for this request; a failing function leaves the groups open. */
function navigationOptions(panel: Panel, entries: { navigationGroup?: string }[]): NavigationOptions {
	let options: NavigationOptions;
	try {
		options = panel.resolveNavigation();
		if (options.badgesEvery) parseDuration(options.badgesEvery);
	} catch (error) {
		getLogger().error('panel.navigation() failed, its defaults are used', { error });
		return {};
	}
	if (!options.groups || process.env.NODE_ENV === 'production') return options;
	const known = new Set(entries.map(entry => entry.navigationGroup));
	const told = reported.get(panel) ?? new Set();
	reported.set(panel, told);
	for (const name of Object.keys(options.groups)) {
		if (known.has(name) || told.has(name)) continue;
		told.add(name);
		getLogger().warn(
			`panel.navigation(): no resource or page has the navigationGroup "${name}". ` +
				`A translated group name needs the function form: navigation(() => ({ groups: { [t('…')]: … } })).`,
		);
	}
	return options;
}

/** A boolean metadata flag computed on first read (an enumerable property, so JSON has it). */
function lazyFlag(entry: ResourceMetadata, key: keyof ResourceMetadata, compute: () => boolean): void {
	let value: boolean | undefined;
	Object.defineProperty(entry, key, {
		enumerable: true,
		configurable: true,
		get: () => (value ??= compute()),
		set: (next: boolean) => {
			value = next;
		},
	});
}

/** Which badges a `/meta/badges` request asks for (all when a list is not given). */
export interface BadgeSelection {
	resources?: string[];
	pages?: string[];
	/**
	 * Slugs whose badge a write changed, or `['*']`: computed again for this user, not taken from the
	 * cache. The write may have been answered by another server process, whose cache alone it dropped.
	 */
	changed?: string[];
}

type BadgeEntry = { value: string | number | null; color?: string } | null;

/**
 * Get navigation badge values for the resources and pages the user sees (same visibility
 * as metadata). Used by GET /meta/badges for initial load and refresh. Building the
 * navigation builds no form or table; badges run in parallel; a class with
 * `navigationBadgeTtl` answers from the panel's badge cache while it is fresh.
 */
export async function buildPanelBadges(
	panel: Panel,
	user?: AuthUser,
	selection: BadgeSelection = {},
): Promise<{
	resources: Record<string, BadgeEntry>;
	pages: Record<string, BadgeEntry>;
}> {
	const metadata = await Promise.resolve(buildPanelMetadata(panel, user));
	const resources: Record<string, BadgeEntry> = {};
	const pages: Record<string, BadgeEntry> = {};
	const wanted = (list: string[] | undefined, slug: string) => !list || list.includes(slug);
	const changed = (slug: string) =>
		!!selection.changed && (selection.changed.includes(slug) || selection.changed.includes('*'));

	// Each badge on its own: one that fails is left out, the others are answered
	const safely = async (kind: string, slug: string, badge: () => Promise<BadgeEntry>) => {
		try {
			return [slug, await badge()] as const;
		} catch (error) {
			getLogger().error(`The navigation badge of the ${kind} "${slug}" failed`, { error });
			return [slug, null] as const;
		}
	};

	const resourcePromises = metadata.resources
		.filter(r => wanted(selection.resources, r.slug))
		.map(r =>
			safely('resource', r.slug, async () => {
				const registered = panel.getResources().get(r.slug);
				if (!registered || typeof registered.resourceClass.getNavigationBadge !== 'function') {
					return null;
				}
				// A badge (often a count) only for resources the user may view
				if (!(await checkOperationAccess(panel, registered, 'read', user)).allowed) {
					return null;
				}
				const ResourceClass = registered.resourceClass;
				const result = await panel.badgeCache.get(
					'resource',
					r.slug,
					user,
					ResourceClass.navigationBadgeTtl,
					() => ResourceClass.getNavigationBadge!(),
					changed(r.slug),
				);
				return toEntry(result);
			}),
		);

	const pagePromises = metadata.pages
		.filter(p => wanted(selection.pages, p.slug))
		.map(p =>
			safely('page', p.slug, async () => {
				const PageClass = panel.getPages().get(p.slug);
				if (!PageClass || typeof (PageClass as any).getNavigationBadge !== 'function') {
					return null;
				}
				const result = await panel.badgeCache.get(
					'page',
					p.slug,
					user,
					PageClass.navigationBadgeTtl,
					() => (PageClass as any).getNavigationBadge(),
					changed(p.slug),
				);
				return toEntry(result);
			}),
		);

	const [resourceResults, pageResults] = await Promise.all([
		Promise.all(resourcePromises),
		Promise.all(pagePromises),
	]);

	resourceResults.forEach(([slug, entry]) => {
		resources[slug] = entry;
	});
	pageResults.forEach(([slug, entry]) => {
		pages[slug] = entry;
	});

	return { resources, pages };
}

function toEntry(result: NavigationBadge | null | undefined): BadgeEntry {
	return result == null ? null : { value: result.value, color: result.color };
}

function byNavigationSortThenLabel(
	a: { navigationSort?: number; label: string },
	b: { navigationSort?: number; label: string },
): number {
	if (a.navigationSort !== undefined && b.navigationSort !== undefined) {
		return a.navigationSort - b.navigationSort;
	}
	if (a.navigationSort !== undefined) return -1;
	if (b.navigationSort !== undefined) return 1;
	return a.label.localeCompare(b.label);
}
