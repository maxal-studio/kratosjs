import { apiGet } from './http';
import { getActiveLocale } from '../i18n/activeLocale';

export type SchemaKind = 'table' | 'form';

// Table/form schemas are static for a session: fetch each (slug, kind) once instead of
// on every navigation and modal open. Labels are localized and capability flags are
// per user, so the cache is dropped when the locale changes and on login/logout.
const cache = new Map<string, Promise<any>>();
let cachedLocale: string | null = null;

/** Drop every cached schema (called on login/logout; safe to call any time). */
export function clearSchemaCache(): void {
	cache.clear();
}

/**
 * GET `/:slug/schema/:kind`, cached in memory per (panel API, slug, kind, locale).
 * Resolves to the raw response body (`{ schema, canCreate, … }`); each caller gets its
 * own copy. Failed requests are not cached.
 */
export async function fetchSchema(apiBaseUrl: string, slug: string, kind: SchemaKind): Promise<any> {
	const locale = getActiveLocale();
	if (locale !== cachedLocale) {
		cache.clear();
		cachedLocale = locale;
	}

	const key = `${apiBaseUrl}|${slug}|${kind}|${locale}`;
	let request = cache.get(key);
	if (!request) {
		request = apiGet<any>(`${apiBaseUrl}/${slug}/schema/${kind}`, apiBaseUrl);
		cache.set(key, request);
		request.catch(() => {
			if (cache.get(key) === request) cache.delete(key);
		});
	}
	return structuredClone(await request);
}
