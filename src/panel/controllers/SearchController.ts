import { handleError } from '../../http/errors';
import type { KratosRequest, KratosReply } from '../../http/types';
import type { Panel } from '../../Panel';
import { checkOperationAccess } from '../access';
import type { RegisteredResource } from '../types';
import { getLogger } from '../../http/logger';
import { isHttpError } from '../../http/HttpError';
import { TableValidator } from '../../validators/TableValidator';
import { searchModesOf } from '../listQuery';
import { primaryKeyOf, storedKeyOf } from '../rowKey';

/** An `onRead` refusal, kept apart from the errors that only leave a resource out. */
class ReadRefused {
	constructor(readonly error: unknown) {}
}

/** A copy of the row without these fields (a row with none of them is returned as is). */
function withoutFields(row: any, fields: string[]): any {
	if (!row || typeof row !== 'object' || !fields.some(field => field in row)) return row;
	const copy = { ...row };
	for (const field of fields) delete copy[field];
	return copy;
}

/** Shortest query searched. */
const MIN_QUERY_LENGTH = 2;
/** Resources searched at the same time. */
const SEARCH_CONCURRENCY = 4;
/** Results per resource. */
const RESULTS_PER_RESOURCE = 5;

/**
 * Global search endpoint: searches every resource that defines
 * globallySearchableAttributes and groups the results per resource.
 */
export class SearchController {
	constructor(private panel: Panel) {}

	/**
	 * Handle global search across all resources
	 */
	async handleGlobalSearch(req: KratosRequest, reply: KratosReply): Promise<void> {
		try {
			const { query } = req.body;

			if (!query || typeof query !== 'string' || query.trim().length === 0) {
				reply.json({});
				return;
			}

			const searchQuery = query.trim().slice(0, 200);
			if (searchQuery.length < MIN_QUERY_LENGTH) {
				reply.json({});
				return;
			}

			// Searchable resources first (cheap), then each one's access and query, a few at a time
			const candidates = [...this.panel.getResources()].filter(([, registered]) => {
				// `static globallySearchable = false` keeps a resource out of global search
				if (registered.resourceClass.globallySearchable === false) return false;
				const fields = registered.resourceClass.getGloballySearchableAttributes();
				return Array.isArray(fields) && fields.length > 0;
			});

			const results: Record<string, any> = {};
			for (let i = 0; i < candidates.length; i += SEARCH_CONCURRENCY) {
				const batch = candidates.slice(i, i + SEARCH_CONCURRENCY);
				const answers = await Promise.all(
					batch.map(([slug, registered]) => this.searchResource(slug, registered, searchQuery, req)),
				);
				batch.forEach(([slug], index) => {
					if (answers[index]) results[slug] = answers[index];
				});
			}

			reply.json(results);
		} catch (error: any) {
			handleError(reply, error);
		}
	}

	/**
	 * Search one resource the way its own list does: through `resource.list()`, so its
	 * `beforeList`/`afterList` hooks (where an app scopes rows) run, then the panel's
	 * `dataFilter`. Answers the table's columns only; the title and featured image are
	 * computed from the full rows, as the resource defines them, without the columns the
	 * user's table hides (a `recordTitleAttribute` naming one gives no title).
	 */
	private async searchResource(
		slug: string,
		registered: RegisteredResource,
		searchQuery: string,
		req: KratosRequest,
	): Promise<any | null> {
		const ResourceClass = registered.resourceClass;
		try {
			const access = await checkOperationAccess(this.panel, registered, 'read', req.authUser);
			if (!access.allowed) return null;

			const resourceInstance = this.panel.createResourceInstance(registered);
			const fullTable = resourceInstance.getTableSchema();
			let tableSchema = fullTable;
			// The columns this user sees (a plugin may hide some)
			if (this.panel.hooks.tableSchemaFilter) {
				tableSchema = await this.panel.hooks.tableSchemaFilter({ ...tableSchema }, slug, req.authUser);
			}
			const tableColumnNames = (tableSchema.columns ?? []).map((col: any) => col.name);
			// Columns of the table this user may not see: never in a title or featured image
			const hiddenColumns = ((fullTable.columns ?? []) as any[])
				.map(col => col?.name)
				.filter((name): name is string => typeof name === 'string' && !tableColumnNames.includes(name));
			// Only fields the user's table shows may be searched, and no masked ones
			const { masking } = this.panel;
			const shown = ResourceClass.getGloballySearchableAttributes().filter(field =>
				tableColumnNames.includes(field),
			);
			const { searchFields = shown, searchModes } = masking.search(registered, shown, searchModesOf(tableSchema));
			if (searchFields.length === 0) return null;

			const listed = await resourceInstance.list({
				search: searchQuery,
				searchFields,
				// The columns' own modes (an `exact` column stays exact here)
				...(searchModes ? { searchModes } : {}),
				page: 1,
				perPage: RESULTS_PER_RESOURCE,
				skipCount: true,
			});
			let visible = listed.data ?? [];
			if (this.panel.hooks.dataFilter && visible.length > 0) {
				visible = await this.panel.hooks.dataFilter(visible, slug, 'list', req.authUser);
			}
			// The rows were read for this user and are about to be sent (metering, audit); a
			// refusal answers the whole search with its error (a 429 stays a 429)
			try {
				await resourceInstance.runOnRead('search', visible);
			} catch (error) {
				throw new ReadRefused(error);
			}
			if (visible.length === 0) return null;

			// Full rows for the title and featured image (one query)
			const primaryKey = primaryKeyOf(registered.adapter);
			const idOf = (r: any) => String(storedKeyOf(r, primaryKey) ?? '');
			const fullRows = await registered.adapter.findByIds(visible.map(idOf).filter(Boolean));
			// (from here on the answer is built: masked fields hold their mask)
			const fullById = new Map(masking.rows(registered, fullRows).map((r: any) => [idOf(r), r]));
			visible = masking.rows(registered, visible);
			const formSchema = resourceInstance.getFormSchema();

			const transformedResults = await Promise.all(
				visible.map(async (record: any) => {
					const full = withoutFields(
						await this.panel.media.transformFieldsToUrls(
							fullById.get(idOf(record)) ?? record,
							formSchema,
							'form',
						),
						hiddenColumns,
					);
					const title = ResourceClass.computeRecordTitle?.(full);
					const featuredImage = ResourceClass.getRecordFeaturedImage?.(full);
					const [transformedRecord] = TableValidator.filterColumns(tableSchema, [
						await this.panel.media.transformFieldsToUrls(record, tableSchema, 'table'),
					]);
					return {
						_id: storedKeyOf(record, primaryKey),
						title: title || storedKeyOf(record, primaryKey),
						featuredImage,
						record: transformedRecord,
					};
				}),
			);

			return {
				label: ResourceClass.getLabel(),
				pluralLabel: ResourceClass.getPluralLabel(),
				icon: ResourceClass.getIcon(),
				results: transformedResults,
			};
		} catch (error: any) {
			// A refusal keeps its status: an onRead refusal, or a list hook's refusal other than
			// "not for you" (403/404: the resource is left out, as without read access)
			if (error instanceof ReadRefused) throw error.error;
			if (isHttpError(error) && error.status !== 403 && error.status !== 404) throw error;
			// Log and continue with the other resources
			getLogger().error(`Error searching resource ${slug}`, { error });
			return null;
		}
	}
}
