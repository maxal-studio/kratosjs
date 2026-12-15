import { handleError } from '../../http/errors';
import type { KratosRequest, KratosReply } from '../../http/types';
import type { Panel } from '../../Panel';
import { TableValidator } from '../../validators/TableValidator';
import { checkOperationAccess } from '../access';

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

			const searchQuery = query.trim();
			const results: Record<string, any> = {};

			// Iterate through all registered resources
			for (const [slug, registered] of this.panel.getResources()) {
				const ResourceClass = registered.resourceClass;

				// Only resources this user may list, as on the resource's own list route
				const access = await checkOperationAccess(this.panel, registered, 'read', req.authUser);
				if (!access.allowed) continue;

				const resourceInstance = this.panel.createResourceInstance(registered);

				// Filter resources that have globallySearchableAttributes defined
				const globallySearchableFields = ResourceClass.getGloballySearchableAttributes();
				if (!globallySearchableFields || globallySearchableFields.length === 0) {
					continue;
				}

				// Get table schema to filter fields
				const tableSchema = resourceInstance.getTableSchema();
				const tableColumnNames = tableSchema.columns ? tableSchema.columns.map((col: any) => col.name) : [];

				// Filter searchable fields to only include those in table schema
				const searchableFields = globallySearchableFields.filter(field => tableColumnNames.includes(field));

				// Skip if no valid searchable fields after filtering
				if (searchableFields.length === 0) {
					continue;
				}

				try {
					// Call adapter's globalSearch with query, searchable fields, and limit (5)
					const rows = await registered.adapter.globalSearch(searchQuery, searchableFields, 5);
					if (rows.length === 0) {
						continue;
					}

					// Answer with the table's columns only (never the whole row: password hashes,
					// tokens), filtered like the list route. The title and featured image are
					// computed from the full row, as the resource defines them.
					const columns = TableValidator.filterColumns(tableSchema, rows);
					let visible = columns;
					if (this.panel.hooks.dataFilter) {
						visible = await this.panel.hooks.dataFilter(columns, slug, 'list', req.authUser);
					}
					if (visible.length === 0) {
						continue;
					}
					const idOf = (r: any) => String(r?.id ?? r?._id ?? '');
					const fullRow = (record: any) => {
						const i = columns.indexOf(record);
						return i >= 0 ? rows[i] : (rows.find(r => idOf(r) === idOf(record)) ?? record);
					};

					// Get form schema for media transformation
					const formSchema = resourceInstance.getFormSchema();

					const transformedResults = await Promise.all(
						visible.map(async (record: any) => {
							const full = await this.panel.media.transformFieldsToUrls(
								fullRow(record),
								formSchema,
								'form',
							);
							const title = ResourceClass.computeRecordTitle?.(full);
							const featuredImage = ResourceClass.getRecordFeaturedImage?.(full);
							const transformedRecord = await this.panel.media.transformFieldsToUrls(
								record,
								formSchema,
								'form',
							);

							return {
								_id: record._id ?? record.id,
								title: title || record._id || record.id,
								featuredImage: featuredImage,
								record: transformedRecord,
							};
						}),
					);

					// Group results by resource slug
					results[slug] = {
						label: ResourceClass.getLabel(),
						pluralLabel: ResourceClass.getPluralLabel(),
						icon: ResourceClass.getIcon(),
						results: transformedResults,
					};
				} catch (error: any) {
					// Log error but continue with other resources
					console.error(`Error searching resource ${slug}:`, error);
				}
			}

			reply.json(results);
		} catch (error: any) {
			handleError(reply, error);
		}
	}
}
