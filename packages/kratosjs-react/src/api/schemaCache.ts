import { apiGet } from './http';
import { getActiveLocale } from '../i18n/activeLocale';

export type SchemaKind = 'table' | 'form';

// Table/form schemas are static for a session: fetch each (slug, kind) once instead of
// on every navigation and modal open. Labels are localized and capability flags are
// per user, so the cache is dropped when the locale changes and on login/logout.
// A schema with options per request (`options(async …)`) is not kept: they change with the data.
const cache = new Map<string, Promise<any>>();
let cachedLocale: string | null = null;

/** Drop every cached schema (called on login/logout; safe to call any time). */
export function clearSchemaCache(): void {
	cache.clear();
}

/** Whether a select, radio or filter anywhere in the schema (action forms too) has options per request. */
function hasRequestOptions(node: unknown): boolean {
	if (typeof node !== 'object' || node === null) return false;
	return (node as any).asyncOptions === true || Object.values(node).some(hasRequestOptions);
}

/**
 * GET `/:slug/schema/:kind`, cached in memory per (panel API, slug, kind, locale).
 * Resolves to the raw response body (`{ schema, canCreate, … }`); each caller gets its
 * own copy. Failed requests are not cached, nor schemas with options per request.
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
		const forget = () => {
			if (cache.get(key) === request) cache.delete(key);
		};
		request.then(body => hasRequestOptions(body) && forget(), forget);
	}
	return structuredClone(await request);
}
