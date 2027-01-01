import { BadRequestError, ForbiddenError, NotFoundError } from '../../http/HttpError';
import { actionStatesFor, conditionalRecordActions, ROW_ACTIONS_KEY } from '../actionState';
import { handleError, sendError } from '../../http/errors';
import type { KratosRequest, KratosReply } from '../../http/types';
import type { Panel } from '../../Panel';
import { SerializedRelation } from '../../resource/types';
import { applyColumnFormatters, applyFieldFormatters } from '../../utils/dataFormatters';
import { checkOperationAccess, getFilteredCapabilitiesBySlug } from '../access';
import { assertVisibleFilters, sentRows, visibleTable } from '../visibleTable';
import type { RegisteredResource } from '../types';
import { getPanelResource } from './utils';
import { applyUserFormSchema, filterRecordFor, recordTitleFor } from '../recordAccess';
import { ROW_KEY, rowKeysFor } from '../rowKey';
import {
	listedFields,
	listSearch,
	needsSearchAnswer,
	sanitizeListQuery,
	sortOf,
	searchGiven,
	withOwnRules,
} from '../listQuery';
import { refreshBadges } from '../badgeRefresh';
import { ROW_LINKS_KEY, rowLinksFor } from '../cellLinks';
import { relationKeyValue } from '../relationKey';
import { t } from '../../i18n/serverT';

/**
 * Relation endpoints: relation metadata, related-record listing and creation.
 */
export class RelationController {
	constructor(private panel: Panel) {}

	/**
	 * The checks the CRUD routes make, for a relation route: the user may view the parent
	 * resource and this parent record (dataFilter), and may run `operation` on the related
	 * resource. Returns the parent record, or answers 403/404 and returns null.
	 */
	private async authorize(
		req: KratosRequest,
		reply: KratosReply,
		parent: RegisteredResource,
		parentId: string,
		related: RegisteredResource,
		operation: 'read' | 'create',
	): Promise<Record<string, any> | null> {
		const parentAccess = await checkOperationAccess(this.panel, parent, 'read', req.authUser);
		if (!parentAccess.allowed) {
			sendError(reply, new ForbiddenError(parentAccess.message));
			return null;
		}
		const relatedAccess = await checkOperationAccess(this.panel, related, operation, req.authUser);
		if (!relatedAccess.allowed) {
			sendError(reply, new ForbiddenError(relatedAccess.message));
			return null;
		}

		const parentRecord = await this.panel.createResourceInstance(parent).findById(parentId);
		if (!parentRecord) {
			sendError(reply, new NotFoundError(t('core:record.not_found')));
			return null;
		}
		if (this.panel.hooks.dataFilter) {
			const visible = await this.panel.hooks.dataFilter(
				[parentRecord],
				parent.resourceClass.getSlug(),
				'findById',
				req.authUser,
			);
			if (visible.length === 0) {
				sendError(reply, new ForbiddenError(t('core:record.access_denied_view')));
				return null;
			}
		}
		return parentRecord;
	}

	/**
	 * Get relations metadata for a resource
	 */
	async handleRelations(req: KratosRequest, reply: KratosReply): Promise<void> {
		const registered = getPanelResource(req);

		try {
			let relations = registered.resourceClass.getRelations();

			// Filter relations based on user permissions
			if (this.panel.hooks.capabilitiesFilter) {
				const authUser = req.authUser;
				const filteredRelations = await Promise.all(
					relations.map(async relation => {
						// Get filtered capabilities for the related resource
						const capabilities = await getFilteredCapabilitiesBySlug(
							this.panel,
							relation.resourceSlug,
							authUser,
						);
						// Check if user has view access to the related resource
						return capabilities && capabilities.canView ? relation : null;
					}),
				);
				relations = filteredRelations.filter((r): r is SerializedRelation => r !== null);
			}

			// Build full absolute URL from request
			const baseUrl = `${req.protocol}://${req.host}${this.panel.getBasePath()}`;

			// Enhance relations with full API URLs
			const enhancedRelations = relations.map(relation => ({
				...relation,
				resourceApiUrl: `${baseUrl}/${relation.resourceSlug}`,
			}));

			reply.json({ relations: enhancedRelations });
		} catch (error: any) {
			handleError(reply, error);
		}
	}

	/**
	 * Get relation data for a specific record
	 */
	async handleRelationData(req: KratosRequest, reply: KratosReply): Promise<void> {
		const registered = getPanelResource(req);
		const { id, relationName } = req.params;

		try {
			// Find relation config
			const relations = registered.resourceClass.getRelations();
			const relation = relations.find(r => r.name === relationName);

			if (!relation) {
				sendError(reply, new NotFoundError(t('core:relation.not_found')));
				return;
			}

			// Get related resource
			const relatedResource = this.panel.getResource(relation.resourceSlug);
			if (!relatedResource) {
				sendError(reply, new NotFoundError(t('core:relation.related_not_found')));
				return;
			}
			const parentRecord = await this.authorize(req, reply, registered, id, relatedResource, 'read');
			if (!parentRecord) return;

			const relatedResourceInstance = this.panel.createResourceInstance(relatedResource);
			const tableSchema = relatedResourceInstance.getTableSchema();

			// Only the filters, sorts and tabs the related table offers this user
			const visibleSchema = await visibleTable(this.panel, relatedResource, tableSchema, req.authUser);
			// (none of them on a masked field)
			const { masking } = this.panel;
			masking.assertGrouping(relatedResource, tableSchema.grouping);
			const query = sanitizeListQuery(masking.table(relatedResource, visibleSchema), req.body);
			masking.assertFilters(relatedResource, query.filters);
			assertVisibleFilters(this.panel, relatedResource, tableSchema, visibleSchema, query.filters);

			// A related table that requires a search reads nothing until one is given
			if ((tableSchema.requireSearch || visibleSchema?.requireSearch) && !searchGiven(query)) {
				reply.json(needsSearchAnswer(query.perPage ?? 10));
				return;
			}

			const result = await relatedResourceInstance.listRelated({
				parentId: id,
				parentValue: await relationKeyValue(registered, parentRecord, id, relation),
				relation,
				page: query.page ?? 1,
				perPage: query.perPage ?? 10,
				search: query.search,
				// Not in a column hidden from this user, nor in a masked one
				...listSearch(this.panel, relatedResource, tableSchema, visibleSchema),
				...sortOf(query, tableSchema),
				filters: query.filters ?? {},
				queryBuilders: withOwnRules(query.queryBuilders, tableSchema),
				populate: tableSchema.populate,
				select: listedFields(tableSchema, this.panel.resourceTable(relatedResource)),
				...(tableSchema.simplePagination ? { skipCount: true } : {}),
				grouping: tableSchema.grouping,
			});

			// The same filter of rows and their fields as in the related resource's own list
			if (this.panel.hooks.dataFilter && result.data.length > 0) {
				const visible = await this.panel.hooks.dataFilter(
					result.data,
					relatedResource.resourceClass.getSlug(),
					'list',
					req.authUser,
				);
				// The total stays the stored count, marked approximate (as for the list)
				if (visible.length < result.data.length) result.totalIsApproximate = true;
				// (the hook may also keep every row and take fields out of them)
				result.data = visible;
			}

			// The related rows were read for this user and are about to be sent (metering, audit)
			await relatedResourceInstance.runOnRead('relation', result.data);

			// Per-row visible/disabled state of the related resource's conditional actions
			const actionStates = await actionStatesFor(
				conditionalRecordActions(this.panel.resourceTable(relatedResource), visibleSchema),
				result.data,
				req.authUser,
			);
			const links = await rowLinksFor(this.panel, relatedResource, visibleSchema, result.data, req.authUser);

			// The stored keys, when the rows' `id` will not hold them (a formatted `id`)
			const rowKeys = rowKeysFor(result.data, this.panel.resourceTable(relatedResource), relatedResource.adapter);

			// From here on the answer is built: masked fields hold their mask
			result.data = masking.rows(relatedResource, result.data);

			// Apply column formatters and media transform
			if (tableSchema && result.data.length > 0) {
				// Apply column formatters if any columns have formatters
				const tableBuilder = this.panel.resourceTable(relatedResource);
				result.data = await applyColumnFormatters(
					result.data,
					tableBuilder,
					relatedResource.adapter,
					masking.rowNamesOf(relatedResource),
				);

				// Transform media fields to URLs for the frontend
				result.data = await Promise.all(
					result.data.map((row: any) => this.panel.media.transformFieldsToUrls(row, tableSchema, 'table')),
				);
			}

			// Only the related table's columns leave
			result.data = sentRows(this.panel, relatedResource, relatedResourceInstance, result.data, visibleSchema);
			if (actionStates || rowKeys || links) {
				result.data = result.data.map((row: any, index: number) => ({
					...row,
					...(rowKeys ? { [ROW_KEY]: rowKeys[index] } : {}),
					...(actionStates ? { [ROW_ACTIONS_KEY]: actionStates[index] } : {}),
					...(links ? { [ROW_LINKS_KEY]: links[index] } : {}),
				}));
			}

			reply.json(result);
		} catch (error: any) {
			handleError(reply, error);
		}
	}

	/**
	 * Create a new relation (related record for hasMany)
	 */
	async handleCreateRelation(req: KratosRequest, reply: KratosReply): Promise<void> {
		const registered = getPanelResource(req);
		const { id, relationName } = req.params;
		const relationData = req.body;

		try {
			// Find relation config
			const relations = registered.resourceClass.getRelations();
			const relation = relations.find(r => r.name === relationName);

			if (!relation) {
				sendError(reply, new NotFoundError(t('core:relation.not_found')));
				return;
			}

			// Get related resource
			const relatedResource = this.panel.getResource(relation.resourceSlug);
			if (!relatedResource) {
				sendError(reply, new NotFoundError(t('core:relation.related_not_found')));
				return;
			}

			const parentRecord = await this.authorize(req, reply, registered, id, relatedResource, 'create');
			if (!parentRecord) return;
			if (relation.readOnly) {
				sendError(reply, new ForbiddenError(t('core:relation.read_only'), { code: 'relation_read_only' }));
				return;
			}
			const keyValue = await relationKeyValue(registered, parentRecord, id, relation);
			if (keyValue === null) {
				const message = t('core:relation.no_key', { field: relation.localKey });
				sendError(reply, new BadRequestError(message, { code: 'relation_no_key' }));
				return;
			}

			const formBuilder = this.panel.resourceForm(relatedResource);
			const resourceInstance = this.panel.createResourceInstance(relatedResource);

			// Validate against the related form this user sees (hidden or locked fields cannot be set)
			await applyUserFormSchema(this.panel, relatedResource, resourceInstance, req.authUser);

			// Transform media fields to DB format
			const relationValues = { ...relationData };
			await this.panel.masking.guardWrite(relatedResource, relationValues, {
				user: req.authUser,
				instance: resourceInstance,
				form: resourceInstance.getFormSchema(),
			});
			await this.panel.transformMediaFieldsForStorage(relationValues, resourceInstance.getFormSchema(), {
				user: req.authUser,
			});

			// The foreign key is set by the server after validation (it needs no field in the
			// form, and a client value for it is replaced): the parent's local key value, with
			// its own type (a numeric key stays a number; the URL id is always a string)
			const localKeyValue = keyValue ?? parentRecord[relation.localKey || 'id'];
			const { data: created, message } = await resourceInstance.create(relationValues, {
				assign: { [relation.foreignKey]: localKeyValue ?? id },
			});

			// Field formatters and media URLs apply to the record (not to the result wrapper)
			const visible = this.panel.masking.row(
				relatedResource,
				await filterRecordFor(this.panel, relatedResource, created, 'findById', req.authUser),
			);
			const formattedCreated = visible
				? await applyFieldFormatters(visible, formBuilder, this.panel.masking.rowNamesOf(relatedResource))
				: {};
			const shown = await this.panel.media.transformFieldsToUrls(
				formattedCreated,
				resourceInstance.getFormSchema(),
				'form',
			);

			// The title from the stored row; the record leaves with the form's fields only
			const recordTitle = await recordTitleFor(this.panel, relatedResource, shown, req.authUser);
			const record = resourceInstance.formFields(shown);

			// One envelope for single-record answers: { data: record, message, metadata }
			this.panel.invalidateNavigationBadges(relatedResource.resourceClass.getSlug());
			this.panel.invalidateNavigationBadges(registered.resourceClass.getSlug());
			refreshBadges(reply, [relatedResource.resourceClass.getSlug(), registered.resourceClass.getSlug()]);
			reply.status(201).json({
				data: record,
				message,
				metadata: {
					...(recordTitle ? { recordTitle } : {}),
					refreshBadges: true,
				},
			});
		} catch (error: any) {
			handleError(reply, error);
		}
	}

	/**
	 * Update a relation (not supported for hasMany - update the related record directly)
	 */
	async handleUpdateRelation(_req: KratosRequest, reply: KratosReply): Promise<void> {
		sendError(reply, new BadRequestError(t('core:relation.update_unsupported')));
	}
}
