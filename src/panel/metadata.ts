import type { Panel } from '../Panel';
import { NavigationBadge, PanelMetadata, ResourceMetadata } from './types';
import { AuthUser } from '../auth/types';
import { checkOperationAccess, isResourceAuthorized } from './access';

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
	let globalSearchAvailable = false;

	for (const [slug, registered] of panel.getResources()) {
		// Skip excluded resources
		if (registered.resourceClass.excluded) {
			continue;
		}

		// Check if this resource has globally searchable attributes
		const searchableFields = registered.resourceClass.getGloballySearchableAttributes();
		if (searchableFields && searchableFields.length > 0) {
			globalSearchAvailable = true;
		}

		const entry = {
			slug,
			label: registered.resourceClass.getLabel(),
			pluralLabel: registered.resourceClass.getPluralLabel(),
			icon: registered.resourceClass.getIcon(),
			navigationGroup: registered.resourceClass.getNavigationGroup(),
			navigationSort: registered.resourceClass.getNavigationSort(),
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
		globalSearchAvailable,
		...(customBlocks.length > 0 ? { customBlocks } : {}),
		...(customFields.length > 0 ? { customFields } : {}),
		...(customColumns.length > 0 ? { customColumns } : {}),
		...(customWidgets.length > 0 ? { customWidgets } : {}),
	};

	const finish = (result: PanelMetadata) =>
		panel.hooks.metadataFilter ? panel.hooks.metadataFilter(result, user) : result;
	// Resources with their own authorize(): out of the navigation of users it refuses
	const guarded = [...panel.getResources().values()].filter(
		r => typeof (r.resourceClass as any).authorize === 'function',
	);
	if (guarded.length > 0) {
		return Promise.all(
			guarded.map(
				async r =>
					[r.resourceClass.getSlug(), await isResourceAuthorized(panel, r.resourceClass, user)] as const,
			),
		).then(results => {
			const refused = new Set(results.filter(([, ok]) => !ok).map(([slug]) => slug));
			return finish({ ...metadata, resources: metadata.resources.filter(r => !refused.has(r.slug)) });
		});
	}
	return finish(metadata);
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

	const resourcePromises = metadata.resources
		.filter(r => wanted(selection.resources, r.slug))
		.map(async r => {
			const registered = panel.getResources().get(r.slug);
			if (!registered || typeof registered.resourceClass.getNavigationBadge !== 'function') {
				return [r.slug, null] as const;
			}
			// A badge (often a count) only for resources the user may view
			if (!(await checkOperationAccess(panel, registered, 'read', user)).allowed) {
				return [r.slug, null] as const;
			}
			const ResourceClass = registered.resourceClass;
			const result = await panel.badgeCache.get('resource', r.slug, user, ResourceClass.navigationBadgeTtl, () =>
				ResourceClass.getNavigationBadge!(),
			);
			return [r.slug, toEntry(result)] as const;
		});

	const pagePromises = metadata.pages
		.filter(p => wanted(selection.pages, p.slug))
		.map(async p => {
			const PageClass = panel.getPages().get(p.slug);
			if (!PageClass || typeof (PageClass as any).getNavigationBadge !== 'function') {
				return [p.slug, null] as const;
			}
			if (panel.hooks.pageAccessCheck && !(await panel.hooks.pageAccessCheck(p.slug, user))) {
				return [p.slug, null] as const;
			}
			const result = await panel.badgeCache.get('page', p.slug, user, PageClass.navigationBadgeTtl, () =>
				(PageClass as any).getNavigationBadge(),
			);
			return [p.slug, toEntry(result)] as const;
		});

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
