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
	/** Groups that start closed (servers from 5.6) */
	navigation?: { collapsedGroups?: string[]; badgesEvery?: number };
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

/** Badges older than this are asked for again when the window comes to the front. */
const BADGES_STALE_MS = 60_000;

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
 * on the `kratosjs-refresh-badges` window event (what changed is in its `detail`), when the
 * window comes to the front, and every `navigation.badgesEvery` seconds. `locale` re-fetches localized labels.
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
					if (res.status === 401) throw new Error(translate('core:error.session_expired'));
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

	const badgesEvery = meta?.navigation?.badgesEvery;
	useEffect(() => {
		let active = true;
		let askedAt = 0;
		// Answers may overtake each other: a badge shows the one asked for last
		let requests = 0;
		const newest = new Map<string, number>();
		const fresh = (kind: string, map: BadgeMap = {}, request: number): BadgeMap =>
			Object.fromEntries(
				Object.entries(map).filter(([slug]) => {
					const id = `${kind}:${slug}`;
					if ((newest.get(id) ?? 0) > request) return false;
					newest.set(id, request);
					return true;
				}),
			);
		const load = async (what: { changed?: string[]; only?: boolean; byItself?: boolean } = {}) => {
			if (!what.only) askedAt = Date.now();
			const request = ++requests;
			const names = (what.changed ?? []).join(',');
			const url = new URL(badgesUrl, window.location.origin);
			if (what.only) {
				url.searchParams.set('resources', names);
				url.searchParams.set('pages', names);
			}
			if (names) url.searchParams.set('changed', names);
			try {
				const res = await authenticatedFetch(
					url.href,
					what.byItself ? { headers: { 'X-KratosJs-Background': '1' } } : {},
					apiBaseUrl,
				);
				if (!res.ok || !active) return;
				const answer: Badges = await res.json();
				const next = {
					resources: fresh('resource', answer.resources, request),
					pages: fresh('page', answer.pages, request),
				};
				setBadges(shown => ({
					resources: { ...shown.resources, ...next.resources },
					pages: { ...shown.pages, ...next.pages },
				}));
			} catch {
				// Badges are decorative; navigation works without them.
			}
		};
		const onRefresh = (event: Event) => load((event as CustomEvent).detail ?? undefined);
		// Back at the window after a while: others may have worked meanwhile
		const onReturn = () => {
			if (document.visibilityState === 'visible' && Date.now() - askedAt > BADGES_STALE_MS) load();
		};
		load();
		window.addEventListener('kratosjs-refresh-badges', onRefresh);
		window.addEventListener('focus', onReturn);
		document.addEventListener('visibilitychange', onReturn);
		return () => {
			active = false;
			window.removeEventListener('kratosjs-refresh-badges', onRefresh);
			window.removeEventListener('focus', onReturn);
			document.removeEventListener('visibilitychange', onReturn);
		};
	}, [apiBaseUrl, badgesUrl, locale]);

	// `panel.navigation({ badgesEvery })`. The first time at a random moment, so that many open
	// panels do not ask together
	useEffect(() => {
		if (!badgesEvery) return;
		let timer: ReturnType<typeof setTimeout>;
		const next = (delay: number) => {
			timer = setTimeout(() => {
				if (document.visibilityState === 'visible') {
					window.dispatchEvent(new CustomEvent('kratosjs-refresh-badges', { detail: { byItself: true } }));
				}
				next(badgesEvery * 1000);
			}, delay);
		};
		next(badgesEvery * 1000 * (0.5 + Math.random() / 2));
		return () => clearTimeout(timer);
	}, [badgesEvery]);

	const metadata = useMemo(() => (meta ? mergeBadges(meta, badges) : null), [meta, badges]);
	return { metadata, loading, error };
}
