import { useEffect, useMemo, useState } from 'react';
import { authenticatedFetch } from '../api/authenticatedFetch';
import { translate } from '../i18n/activeLocale';
import type { PageMetadata, ResourceMetadata } from '../components/layout/Sidebar';

export interface PanelMetadata {
	id: string;
	title?: string;
	icon?: string;
	favicon?: string;
	basePath: string;
	resources: ResourceMetadata[];
	pages: PageMetadata[];
	globalSearchAvailable: boolean;
	/** Names of custom components registered server-side (informational) */
	customFields?: string[];
	customColumns?: string[];
	customWidgets?: string[];
	customBlocks?: string[];
}

type BadgeMap = Record<string, { value: string | number | null; color?: string } | null>;
interface Badges {
	resources?: BadgeMap;
	pages?: BadgeMap;
}

function mergeBadges(meta: PanelMetadata, badges: Badges): PanelMetadata {
	return {
		...meta,
		resources: (meta.resources || []).map(r => {
			const b = badges.resources?.[r.slug];
			return { ...r, badge: b?.value ?? null, badgeColor: b?.color };
		}),
		pages: (meta.pages || []).map(p => {
			const b = badges.pages?.[p.slug];
			return { ...p, badge: b?.value ?? null, badgeColor: b?.color };
		}),
	};
}

/**
 * Loads `/meta` (navigation) and `/meta/badges` independently: the panel renders as
 * soon as `/meta` arrives and badges fill in when (and if) they come. Badges refetch
 * on the `kratosjs-refresh-badges` window event. `locale` re-fetches localized labels.
 */
export function usePanelMetadata(apiBaseUrl: string, panelId: string | undefined, locale: string) {
	const [meta, setMeta] = useState<PanelMetadata | null>(null);
	const [badges, setBadges] = useState<Badges>({});
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	const query = panelId ? `?panelId=${encodeURIComponent(panelId)}` : '';
	const badgesUrl = `${apiBaseUrl}/meta/badges${query}`;

	useEffect(() => {
		let active = true;
		authenticatedFetch(`${apiBaseUrl}/meta${query}`, {}, apiBaseUrl)
			.then(async res => {
				if (!res.ok) {
					if (res.status === 401) throw new Error('Unauthorized - Please login again');
					throw new Error(translate('core:error.connect'));
				}
				const data: PanelMetadata = await res.json();
				if (active) setMeta(data);
			})
			.catch(err => {
				if (active) setError(err instanceof Error ? err.message : translate('core:error.connect'));
			})
			.finally(() => {
				if (active) setLoading(false);
			});
		return () => {
			active = false;
		};
	}, [apiBaseUrl, query, locale]);

	useEffect(() => {
		let active = true;
		const load = async () => {
			try {
				const res = await authenticatedFetch(badgesUrl, {}, apiBaseUrl);
				if (res.ok && active) setBadges(await res.json());
			} catch {
				// Badges are decorative; navigation works without them.
			}
		};
		load();
		window.addEventListener('kratosjs-refresh-badges', load);
		return () => {
			active = false;
			window.removeEventListener('kratosjs-refresh-badges', load);
		};
	}, [apiBaseUrl, badgesUrl, locale]);

	const metadata = useMemo(() => (meta ? mergeBadges(meta, badges) : null), [meta, badges]);
	return { metadata, loading, error };
}
