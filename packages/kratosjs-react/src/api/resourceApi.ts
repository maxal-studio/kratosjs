import { apiGet, apiPost } from './http';
import { fetchSchema } from './schemaCache';

/**
 * Typed endpoints for the panel's resource API.
 * All functions take the panel apiBaseUrl (e.g. http://host/kratosjs/api) and a resource slug.
 */

/** Single-record answer of the panel API (find, create, update, relation create). */
export interface RecordEnvelope<T = any> {
	/** The record itself (never a nested `{ data }`). */
	data: T;
	/** Success message on create/update ("Record created successfully"). */
	message?: string;
	metadata?: { recordTitle?: string; refreshBadges?: boolean; [key: string]: any };
}

/** Normalize bare-record responses into the `{ data, metadata }` envelope. */
function toEnvelope<T = any>(result: any): RecordEnvelope<T> {
	if (result && typeof result === 'object' && 'data' in result) {
		return result as RecordEnvelope<T>;
	}
	return { data: result as T };
}

/**
 * GET /:slug/:id: the form's fields. With `{ view: true }` (the record view) what its page shows, and
 * in `metadata.actions` the visible/disabled state of the conditional row actions for the record.
 */
export async function getRecord(
	apiBaseUrl: string,
	slug: string,
	id: string | number,
	options: { view?: boolean } = {},
): Promise<RecordEnvelope> {
	const query = options.view ? '?view=1&actions=1' : '';
	return toEnvelope(await apiGet(`${apiBaseUrl}/${slug}/${encodeURIComponent(id)}${query}`, apiBaseUrl));
}

/** POST /:slug */
export async function createRecord(apiBaseUrl: string, slug: string, payload: any): Promise<RecordEnvelope> {
	return toEnvelope(await apiPost(`${apiBaseUrl}/${slug}`, payload, apiBaseUrl));
}

/** POST /:slug/update/:id */
export async function updateRecord(
	apiBaseUrl: string,
	slug: string,
	id: string | number,
	payload: any,
): Promise<RecordEnvelope> {
	return toEnvelope(await apiPost(`${apiBaseUrl}/${slug}/update/${encodeURIComponent(id)}`, payload, apiBaseUrl));
}

/**
 * POST /:slug/reveal: the value behind a mask (`static maskedFields`), which may be shown for
 * `expiresIn` seconds. Every call is recorded by the server; never store the value.
 */
export function revealField(
	apiBaseUrl: string,
	slug: string,
	id: string | number,
	field: string,
	/** What the reveal asks for first (`reveal: { form }`). */
	formData?: Record<string, any>,
): Promise<{ value: any; expiresIn: number }> {
	return apiPost(`${apiBaseUrl}/${slug}/reveal`, { id, field, ...(formData ? { formData } : {}) }, apiBaseUrl);
}

/** POST /:slug/bulk-delete */
export function bulkDelete(
	apiBaseUrl: string,
	slug: string,
	ids: any[],
): Promise<{ deleted?: any[]; metadata?: { refreshBadges?: boolean }; [key: string]: any }> {
	return apiPost(`${apiBaseUrl}/${slug}/bulk-delete`, { ids }, apiBaseUrl);
}

/** GET /:slug/schema/form (cached per session) — returns the serialized form schema */
export async function getFormSchema(apiBaseUrl: string, slug: string): Promise<any> {
	const result = await fetchSchema(apiBaseUrl, slug, 'form');
	return result?.schema || result;
}

/**
 * GET /:slug/schema/table (cached per session) — returns the serialized table schema with
 * the resource capability flags merged in (as TableRenderer expects).
 */
export async function getTableSchema(apiBaseUrl: string, slug: string): Promise<any> {
	const result = await fetchSchema(apiBaseUrl, slug, 'table');
	return {
		...(result?.schema || result),
		canCreate: result?.canCreate,
		canEdit: result?.canEdit,
		canDelete: result?.canDelete,
		canView: result?.canView,
	};
}

/** GET /:slug/relations — relation metadata for the view modal */
export async function getRelations(apiBaseUrl: string, slug: string): Promise<any[]> {
	const result = await apiGet<any>(`${apiBaseUrl}/${slug}/relations`, apiBaseUrl);
	return result?.relations || [];
}

/** POST /:parentSlug/:parentId/relations/:relationName */
export async function createRelationRecord(
	apiBaseUrl: string,
	parentSlug: string,
	parentId: string | number,
	relationName: string,
	payload: any,
): Promise<RecordEnvelope> {
	return toEnvelope(
		await apiPost(
			`${apiBaseUrl}/${parentSlug}/${encodeURIComponent(parentId)}/relations/${relationName}`,
			payload,
			apiBaseUrl,
		),
	);
}
