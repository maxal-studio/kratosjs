import { sendError } from '../../http/errors';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../http/HttpError';
import type { KratosRequest, KratosReply } from '../../http/types';
import type { Panel } from '../../Panel';
import { ActionRequest, ActionResponse } from '../types';
import type { Action } from '../../tablebuilder/table/actions/Action';
import { applyColumnFormatters, applyFieldFormatters } from '../../utils/dataFormatters';
import {
	getFileUploadFields,
	detectDeletedMediaFiles,
	collectMediaFilesFromRecords,
	handleError,
} from '../../utils/panelHelpers';
import { checkOperationAccess } from '../access';
import { getPanelResource } from './utils';
import {
	applyUserFormSchema,
	authorizeRecordIds,
	fieldsHiddenFrom,
	filterRecordFor,
	recordColumns,
	withoutFields,
} from '../recordAccess';
import { SchemaValidator } from '../../validators/SchemaValidator';
import { ROW_KEY, rowKeysFor } from '../rowKey';
import {
	listedFields,
	listSearch,
	needsSearchAnswer,
	sanitizeListQuery,
	searchGiven,
	withOwnRules,
} from '../listQuery';
import { t } from '../../i18n/serverT';
import { getRequestContext } from '../../RequestContextStorage';
import { getLogger } from '../../http/logger';
import {
	actionsAllowedFor,
	actionsNamed,
	inlineActionHandler,
	actionStatesFor,
	conditionalRecordActions,
	hasConditionalRecordActions,
	ROW_ACTIONS_KEY,
} from '../actionState';
import { serializeActionDownload } from '../actionDownload';
import { refreshBadges } from '../badgeRefresh';
import { ROW_LINKS_KEY, rowLinksFor } from '../cellLinks';
import { actionBuilderFor, optionsContextOf } from '../perRequestOptions';
import { resolveFormOptions } from '../../formbuilder/perRequestOptions';

/** Whether a query flag is set (`?view=1`). */
const isAsked = (value: unknown): boolean => value === '1' || value === 'true';

/**
 * CRUD + custom action endpoints for resources:
 * create, findById, list, update, bulk-delete, and POST /:resource/actions.
 */
export class CrudController {
	constructor(private panel: Panel) {}

	/**
	 * Create a new record
	 */
	async handleCreate(req: KratosRequest, reply: KratosReply): Promise<void> {
		const registered = getPanelResource(req);

		try {
			// Create resource instance
			const resourceInstance = this.panel.createResourceInstance(registered);
			// Check operation access (combines resource flags and plugin permissions)
			const accessCheck = await checkOperationAccess(this.panel, registered, 'create', req.authUser);
			if (!accessCheck.allowed) {
				sendError(reply, new ForbiddenError(accessCheck.message));
				return;
			}

			const data = { ...req.body };
			const formBuilder = this.panel.resourceForm(registered);

			// Validate against the form this user sees (fields a plugin hides or locks cannot be set)
			await applyUserFormSchema(this.panel, registered, resourceInstance, req.authUser);

			// A mask is never saved over a value
			await this.panel.masking.guardWrite(registered, data, {
				user: req.authUser,
				instance: resourceInstance,
				form: resourceInstance.getFormSchema(),
			});

			// Transform media fields to DB format
			await this.panel.transformMediaFieldsForStorage(data, resourceInstance.getFormSchema(), {
				user: req.authUser,
			});

			// Save record
			const { data: created, message } = await resourceInstance.create(data);

			// The answer shows only what this user may read
			const visible = this.panel.masking.row(
				registered,
				await filterRecordFor(this.panel, registered, created, 'findById', req.authUser),
			);

			// Field formatters and media URLs apply to the record (not to the result wrapper)
			const formattedRecord = visible
				? await applyFieldFormatters(visible, formBuilder, this.panel.masking.rowNamesOf(registered))
				: null;
			const shown = formattedRecord
				? await this.panel.media.transformFieldsToUrls(
						formattedRecord,
						resourceInstance.getFormSchema(),
						'form',
					)
				: null;

			// One envelope for single-record answers: { data: record, message, metadata }; the
			// title is computed from the stored row, the record leaves with the form's fields only
			const recordTitle = shown ? registered.resourceClass.computeRecordTitle?.(shown) : undefined;
			const record = resourceInstance.formFields(shown);
			this.panel.invalidateNavigationBadges(registered.resourceClass.getSlug());
			refreshBadges(reply, [registered.resourceClass.getSlug()]);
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
	 * Find a record by ID
	 */
	async handleFindById(req: KratosRequest, reply: KratosReply): Promise<void> {
		const registered = getPanelResource(req);

		try {
			// Create resource instance
			const resourceInstance = this.panel.createResourceInstance(registered);
			// Check operation access (combines resource flags and plugin permissions)
			const accessCheck = await checkOperationAccess(this.panel, registered, 'read', req.authUser);
			if (!accessCheck.allowed) {
				sendError(reply, new ForbiddenError(accessCheck.message));
				return;
			}

			// Get authenticated user
			const authUser = req.authUser;
			// `?view=1`: what the record's page shows. Without it, the form's fields (to edit them)
			const shown = isAsked(req.query?.view) ? this.panel.recordPageOf(registered) : 'form';
			const view = shown === 'view' ? this.panel.resourceView(registered) : undefined;
			await applyUserFormSchema(this.panel, registered, resourceInstance, authUser, view);
			// The columns read the relations a list loads
			const { populate } = shown === 'columns' ? resourceInstance.getTableSchema() : {};
			let result = await resourceInstance.findById(req.params.id, { populate });

			if (!result) {
				sendError(reply, new NotFoundError(t('core:record.not_found')));
				return;
			}

			// Apply data filtering hook if registered
			if (this.panel.hooks.dataFilter) {
				const filtered = await this.panel.hooks.dataFilter(
					[result],
					registered.resourceClass.getSlug(),
					'findById',
					authUser,
				);
				if (filtered.length === 0) {
					sendError(reply, new ForbiddenError(t('core:record.access_denied_view')));
					return;
				}
				result = filtered[0];
			}

			// The record was read for this user and is about to be sent (metering, audit)
			await resourceInstance.runOnRead('view', [result]);

			// `?actions=1` (the record view): the visible/disabled state of the row actions
			// that have conditions (asked for, since it builds the table)
			const wantsActions = isAsked(req.query?.actions);
			const tableBuilder = wantsActions ? this.panel.resourceTable(registered) : undefined;
			const [actionStates] =
				tableBuilder && hasConditionalRecordActions(tableBuilder)
					? ((await actionStatesFor(
							conditionalRecordActions(
								tableBuilder,
								await this.visibleTable(registered, resourceInstance, authUser),
							),
							[result],
							authUser,
						)) ?? [])
					: [];

			const columns =
				shown === 'columns'
					? recordColumns(await this.visibleTable(registered, resourceInstance, authUser))
					: undefined;
			const links = columns && (await rowLinksFor(this.panel, registered, columns, [result], authUser));

			// From here on the answer is built: masked fields hold their mask
			result = this.panel.masking.row(registered, result);

			// Apply the formatters of the fields, or of the columns
			const maskedNames = this.panel.masking.rowNamesOf(registered);
			if (columns) {
				const table = this.panel.resourceTable(registered);
				[result] = await applyColumnFormatters([result], table, registered.adapter, maskedNames);
			} else {
				result = await applyFieldFormatters(result, view ?? this.panel.resourceForm(registered), maskedNames);
			}

			// Transform media fields to URLs for the frontend
			const transformedResult = await (columns
				? this.panel.media.transformFieldsToUrls(result, resourceInstance.getTableSchema(), 'table')
				: this.panel.media.transformFieldsToUrls(result, resourceInstance.getFormSchema(), 'form'));

			// The record's title, from the row without what this user sees nowhere
			const unseen = await fieldsHiddenFrom(this.panel, registered, authUser);
			const recordTitle = registered.resourceClass.computeRecordTitle?.(withoutFields(transformedResult, unseen));

			// Wrap response in data/metadata structure: only the fields (or columns) this user sees leave
			const data = columns
				? resourceInstance.tableColumns([transformedResult], columns)[0]
				: resourceInstance.formFields(transformedResult);
			reply.json({
				data: links ? { ...data, [ROW_LINKS_KEY]: links[0] } : data,
				metadata: {
					...(recordTitle ? { recordTitle } : {}),
					...(actionStates ? { actions: actionStates } : {}),
				},
			});
		} catch (error: any) {
			handleError(reply, error);
		}
	}

	/**
	 * List records with filtering, sorting, and pagination
	 */
	async handleList(req: KratosRequest, reply: KratosReply): Promise<void> {
		const registered = getPanelResource(req);

		try {
			const resourceInstance = this.panel.createResourceInstance(registered);
			// Check operation access (combines resource flags and plugin permissions)
			const accessCheck = await checkOperationAccess(this.panel, registered, 'read', req.authUser);
			if (!accessCheck.allowed) {
				sendError(reply, new ForbiddenError(accessCheck.message));
				return;
			}

			const tableSchema = resourceInstance.getTableSchema();

			// The table this user sees (filters and sorts are checked against it)
			let filteredTableSchema = tableSchema;
			if (this.panel.hooks.tableSchemaFilter) {
				filteredTableSchema = await this.panel.hooks.tableSchemaFilter(
					{ ...tableSchema },
					registered.resourceClass.getSlug(),
					req.authUser,
				);
			}

			const params = this.buildListParams(req, tableSchema, filteredTableSchema);

			// A table that requires a search reads nothing until one is given
			if ((tableSchema.requireSearch || filteredTableSchema?.requireSearch) && !searchGiven(params)) {
				reply.json(needsSearchAnswer(params.perPage));
				return;
			}

			// Get authenticated user
			const authUser = req.authUser;
			let result = await resourceInstance.list(params);

			// Apply data filtering hook if registered
			if (this.panel.hooks.dataFilter && result.data && result.data.length > 0) {
				const filteredData = await this.panel.hooks.dataFilter(
					result.data,
					registered.resourceClass.getSlug(),
					'list',
					authUser,
				);
				// The total stays the stored count; when the hook removed rows the answer says it
				// is approximate (a dataFilter cannot be pushed into the query: ctx.scope can)
				result = {
					...result,
					data: filteredData,
					...(filteredData.length < result.data.length ? { totalIsApproximate: true } : {}),
				};
			}

			// The rows were read for this user and are about to be sent (metering, audit)
			await resourceInstance.runOnRead('list', result.data ?? []);

			// Per-row visible/disabled state of the actions that have conditions, from the
			// stored rows (before formatters)
			const tableBuilder = this.panel.resourceTable(registered);
			const actionStates = await actionStatesFor(
				conditionalRecordActions(tableBuilder, filteredTableSchema),
				result.data ?? [],
				authUser,
			);
			const links = await rowLinksFor(this.panel, registered, filteredTableSchema, result.data ?? [], authUser);

			// The stored keys, when the rows' `id` will not hold them (a formatted `id`)
			const rowKeys = rowKeysFor(result.data ?? [], tableBuilder, registered.adapter);

			// From here on the answer is built: masked fields hold their mask
			result.data = this.panel.masking.rows(registered, result.data ?? []);

			// Apply column formatters if any columns have formatters
			if (result.data && result.data.length > 0) {
				result.data = await applyColumnFormatters(
					result.data,
					tableBuilder,
					registered.adapter,
					this.panel.masking.rowNamesOf(registered),
				);
			}

			// Transform media fields to URLs for the frontend
			if (result.data && result.data.length > 0) {
				result.data = await Promise.all(
					result.data.map((row: any) => this.panel.media.transformFieldsToUrls(row, tableSchema, 'table')),
				);
			}

			// Only the table's columns leave (hooks, dataFilter and formatters saw the rows as loaded)
			result.data = resourceInstance.tableColumns(result.data ?? [], filteredTableSchema);
			if (actionStates || rowKeys || links) {
				result.data = result.data.map((row: any, index: number) => ({
					...row,
					...(rowKeys ? { [ROW_KEY]: rowKeys[index] } : {}),
					...(actionStates ? { [ROW_ACTIONS_KEY]: actionStates[index] } : {}),
					...(links ? { [ROW_LINKS_KEY]: links[index] } : {}),
				}));
			}

			// Widgets have their own request (POST /:resource/widgets): paging, sorting and
			// refreshing the table do not recompute them
			reply.json(result);
		} catch (error: any) {
			handleError(reply, error);
		}
	}

	/**
	 * Compute the table's widgets for the list query in the body (filters, search, query
	 * builders, tab): `POST /:resource/widgets` answers `{ widgets: { [name]: data } }`.
	 * Widgets read the query through `getRequestContext().listParams` (after the
	 * resource's `beforeList` hooks, as on the list). Only the widgets the user sees after
	 * `tableSchemaFilter` run; `body.names` narrows them further. A widget that throws
	 * answers `null`.
	 */
	async handleWidgets(req: KratosRequest, reply: KratosReply): Promise<void> {
		const registered = getPanelResource(req);

		try {
			const accessCheck = await checkOperationAccess(this.panel, registered, 'read', req.authUser);
			if (!accessCheck.allowed) {
				sendError(reply, new ForbiddenError(accessCheck.message));
				return;
			}

			const resourceWidgets = this.panel.buildResourceWidgets(registered);
			if (resourceWidgets.size === 0) {
				reply.json({ widgets: {} });
				return;
			}

			const resourceInstance = this.panel.createResourceInstance(registered);
			const tableSchema = resourceInstance.getTableSchema();
			let visibleSchema: any = {
				...tableSchema,
				widgets: Array.from(resourceWidgets.values()).map(widget => widget.toJSON()),
			};
			if (this.panel.hooks.tableSchemaFilter) {
				visibleSchema = await this.panel.hooks.tableSchemaFilter(
					visibleSchema,
					registered.resourceClass.getSlug(),
					req.authUser,
				);
			}

			const requested = Array.isArray(req.body?.names)
				? new Set((req.body.names as unknown[]).filter((n): n is string => typeof n === 'string'))
				: undefined;
			const names = ((visibleSchema.widgets ?? []) as any[])
				.map(w => w?.name)
				.filter((name): name is string => typeof name === 'string' && resourceWidgets.has(name))
				.filter(name => !requested || requested.has(name));

			const widgets: Record<string, any> = {};
			const colors: Record<string, string> = {};
			if (names.length > 0) {
				// The list query the widgets filter by, as the list would run it
				await resourceInstance.prepareList(this.buildListParams(req, tableSchema, visibleSchema));
				const results = await Promise.all(
					names.map(name =>
						resourceWidgets
							.get(name)!
							.execute(this.panel.getEm(), registered.resourceClass.entity)
							.catch((error: any) => {
								getLogger().error(`Error executing widget "${name}"`, { error });
								return null;
							}),
					),
				);
				names.forEach((name, index) => {
					widgets[name] = results[index];
					const color = resourceWidgets.get(name)!.resolveColor(results[index], { name, user: req.authUser });
					if (color !== undefined) colors[name] = color;
				});
			}

			// The colour of each widget for its data (color(fn) is resolved here)
			reply.json({ widgets, ...(Object.keys(colors).length > 0 ? { colors } : {}) });
		} catch (error: any) {
			handleError(reply, error);
		}
	}

	/** The table this user sees: the resource's table after the panel's `tableSchemaFilter`. */
	private async visibleTable(registered: any, resourceInstance: any, user: any): Promise<any> {
		const schema = resourceInstance.getTableSchema();
		if (!this.panel.hooks.tableSchemaFilter) return schema;
		return this.panel.hooks.tableSchemaFilter({ ...schema }, registered.resourceClass.getSlug(), user);
	}

	/**
	 * Build list query params from the request body, merging the table schema's
	 * always-applied queryBuilder rules at the end (highest priority).
	 * Shared by list and export.
	 */
	private buildListParams(
		req: KratosRequest,
		tableSchema: any,
		visibleSchema: any = tableSchema,
	): Record<string, any> {
		const registered = getPanelResource(req);
		this.panel.masking.assertGrouping(registered, tableSchema.grouping);
		// Only the filters, sorts and tabs the table offers this user (see sanitizeListQuery),
		// none of them on a masked field
		const query = sanitizeListQuery(this.panel.masking.table(registered, visibleSchema), req.body);
		this.panel.masking.assertFilters(registered, query.filters);
		const finalQueryBuilders = withOwnRules(query.queryBuilders, tableSchema);

		return {
			page: query.page,
			perPage: query.perPage,
			search: query.search,
			// A column a plugin hides from this user is not searched, nor a masked one; and how
			// each column matches (searchable({ mode }))
			...listSearch(this.panel, registered, tableSchema, visibleSchema),
			sort: query.sort,
			sortDirection: query.sortDirection,
			filters: query.filters,
			queryBuilders: Object.keys(finalQueryBuilders).length > 0 ? finalQueryBuilders : undefined,
			populate: tableSchema.populate,
			// Only what the answer keeps (Resource.tableColumns: columns, extraFields, key)
			// and what the formatters read (needs())
			select: listedFields(tableSchema, this.panel.resourceTable(registered)),
			// No count query for tables that page without totals
			...(tableSchema.simplePagination ? { skipCount: true } : {}),
			grouping: tableSchema.grouping,
		};
	}

	/**
	 * Export records as a downloadable file in the requested format.
	 *
	 * Reuses the list pipeline (filters, formatters, media URLs, data hook) so the
	 * export matches the on-screen filtered view. When `recordIds` is provided in
	 * the body, only those records are exported (bulk "export selected"). File
	 * serialization is delegated to an exporter registered by a plugin.
	 */
	/** Throw 403 `fresh_auth_required` unless every action's `requireFreshAuth()` is met. */
	private async assertActionsFresh(req: KratosRequest, actions: Action[]): Promise<void> {
		const auth = this.panel.getAuthService();
		if (!auth) return;
		for (const action of actions) {
			const fresh = action.getFreshAuth();
			if (fresh) await auth.assertFreshAuth(req, fresh);
		}
	}

	async handleExport(req: KratosRequest, reply: KratosReply): Promise<void> {
		const registered = getPanelResource(req);
		const MAX_EXPORT_ROWS = 10000;

		try {
			const accessCheck = await checkOperationAccess(this.panel, registered, 'read', req.authUser);
			if (!accessCheck.allowed) {
				sendError(reply, new ForbiddenError(accessCheck.message));
				return;
			}

			// A table that opted out (`exportable(false)`) is never exported, whichever exporter
			// is asked: the exporters need not check it themselves
			if (!this.panel.resourceTable(registered).isExportable()) {
				sendError(reply, new ForbiddenError(t('core:export.disabled'), { code: 'export_disabled' }));
				return;
			}

			const format = (req.body.format as string) || 'csv';
			const exporter = this.panel.getExporter(format);
			if (!exporter) {
				sendError(reply, new BadRequestError(t('core:export.no_exporter', { format })));
				return;
			}

			const resourceInstance = this.panel.createResourceInstance(registered);
			const tableSchema = resourceInstance.getTableSchema();
			const authUser = req.authUser;

			// The action the export runs as: one of this table's header or bulk actions that
			// exports to this format (`exportsTo(format)`), else 'export'. Any other name is
			// refused: a client could otherwise name an action it holds (e.g. 'edit') to pass
			// the per-action check of the export. When the table has export actions for the
			// format, the name is required: a plain 'export' would skip their visible/disabled
			// conditions and their requireFreshAuth() (the admin client always sends it).
			const exportActions = [...(tableSchema.headerActions ?? []), ...(tableSchema.bulkActions ?? [])].filter(
				(a: any) => a?.export === format,
			);
			let actionName = 'export';
			if (typeof req.body.action === 'string' && req.body.action !== '') {
				if (!exportActions.some((a: any) => a.name === req.body.action)) {
					sendError(reply, new ForbiddenError(t('core:export.no_permission')));
					return;
				}
				actionName = req.body.action;
			} else if (exportActions.length > 0) {
				sendError(
					reply,
					new BadRequestError(t('core:export.action_required', { format }), {
						code: 'export_action_required',
					}),
				);
				return;
			}

			// Authorize the export action itself (plugins may gate it independently of read access)
			if (this.panel.hooks.actionAccessCheck) {
				const allowed = await this.panel.hooks.actionAccessCheck(
					actionName,
					registered.resourceClass.getSlug(),
					req.authUser,
				);
				if (!allowed) {
					sendError(reply, new ForbiddenError(t('core:export.no_permission')));
					return;
				}
			}

			// An export action that asks for fresh authentication asks for it here too
			await this.assertActionsFresh(req, actionsNamed(this.panel.resourceTable(registered), actionName));

			// The columns this user sees (a plugin may hide some): the only ones exported
			const visibleSchema = this.panel.hooks.tableSchemaFilter
				? await this.panel.hooks.tableSchemaFilter(
						{ ...tableSchema },
						registered.resourceClass.getSlug(),
						authUser,
					)
				: tableSchema;

			// Fetch rows: selected ids, or all rows matching the current query (capped).
			let rows: any[];
			const recordIds = req.body.recordIds;
			const selected = Array.isArray(recordIds) && recordIds.length > 0;
			if (selected) {
				// Each id must be one the resource would show (its find hooks run, as for the
				// record view: an app may scope records there); only the table's columns leave
				// (one query without find hooks)
				const ids = [...new Set(recordIds.slice(0, MAX_EXPORT_ROWS).map(id => String(id)))];
				const { records: visible, fullRecords } = await resourceInstance.findManyById(ids);
				const allowedIds = ids.filter(id => visible.has(id));
				rows = fullRecords
					? allowedIds.map(id => fullRecords.get(id))
					: allowedIds.length > 0
						? await registered.adapter.findByIds(allowedIds)
						: [];
			} else {
				const listParams = this.buildListParams(req, tableSchema, visibleSchema);
				const params = { ...listParams, page: 1, perPage: MAX_EXPORT_ROWS };
				// A table that requires a search exports nothing without one
				if ((tableSchema.requireSearch || visibleSchema?.requireSearch) && !searchGiven(listParams)) {
					rows = [];
				} else {
					const result = await resourceInstance.list(params);
					rows = result.data || [];
				}
			}

			// A named export action's visible/disabled conditions hold (for each selected
			// record, or without a record), as on the action endpoint
			if (
				actionName !== 'export' &&
				!(await actionsAllowedFor(
					actionsNamed(this.panel.resourceTable(registered), actionName),
					selected ? rows : [],
					authUser,
				))
			) {
				sendError(reply, new ForbiddenError(t('core:action.not_available')));
				return;
			}

			// Apply the same post-processing the list endpoint uses. Selected rows the hook
			// removes refuse the export (as for an action): the user asked for those rows
			if (this.panel.hooks.dataFilter && rows.length > 0) {
				const kept = await this.panel.hooks.dataFilter(
					rows,
					registered.resourceClass.getSlug(),
					'export',
					authUser,
					{
						format,
					},
				);
				if (selected && kept.length < rows.length) {
					sendError(reply, new ForbiddenError(t('core:export.no_permission')));
					return;
				}
				rows = kept;
			}
			// The rows were read for this user and are about to be exported (metering, audit)
			await resourceInstance.runOnRead('export', rows);
			if (rows.length > 0) {
				const tableBuilder = this.panel.resourceTable(registered);
				rows = this.panel.masking.rows(registered, rows);
				rows = await applyColumnFormatters(
					rows,
					tableBuilder,
					registered.adapter,
					this.panel.masking.rowNamesOf(registered),
				);
				rows = await Promise.all(
					rows.map((row: any) => this.panel.media.transformFieldsToUrls(row, tableSchema, 'table')),
				);
			}

			// Only the visible columns leave (formatters above may read other fields)
			rows = resourceInstance.tableColumns(rows, visibleSchema);

			const { content, contentType, filename } = exporter(rows, visibleSchema.columns, {
				resourceSlug: registered.resourceClass.getSlug(),
				resourceLabel: registered.resourceClass.label,
			});

			reply
				.header('Content-Type', contentType)
				.header('Content-Disposition', `attachment; filename="${filename}"`)
				.send(content);
		} catch (error: any) {
			handleError(reply, error);
		}
	}

	/**
	 * Update a record
	 */
	async handleUpdate(req: KratosRequest, reply: KratosReply): Promise<void> {
		const registered = getPanelResource(req);

		try {
			const resourceInstance = this.panel.createResourceInstance(registered);
			// Check operation access (combines resource flags and plugin permissions)
			const accessCheck = await checkOperationAccess(this.panel, registered, 'update', req.authUser);
			if (!accessCheck.allowed) {
				sendError(reply, new ForbiddenError(accessCheck.message));
				return;
			}

			const formattedData = { ...req.body };
			const formBuilder = this.panel.resourceForm(registered);

			// Validate against the form this user sees (fields a plugin hides or locks cannot be set)
			await applyUserFormSchema(this.panel, registered, resourceInstance, req.authUser);
			const formSchema = resourceInstance.getFormSchema();
			const fileUploadFields = getFileUploadFields(formSchema.components || []);

			// The record must be one the user can open (find hooks) and may update (dataFilter)
			const existingRecord = await resourceInstance.findById(req.params.id);

			if (!existingRecord) {
				sendError(reply, new NotFoundError(t('core:record.not_found')));
				return;
			}
			if (!(await filterRecordFor(this.panel, registered, existingRecord, 'update', req.authUser))) {
				sendError(reply, new ForbiddenError(t('core:record.access_denied_update')));
				return;
			}

			// An unchanged mask is dropped, and a mask is never saved over a value
			await this.panel.masking.guardWrite(registered, formattedData, {
				user: req.authUser,
				instance: resourceInstance,
				form: formSchema,
				operation: 'edit',
				stored: [existingRecord],
				shownRows: async () => [
					await filterRecordFor(this.panel, registered, existingRecord, 'findById', req.authUser),
				],
			});

			// Detect deleted media files and transform media fields
			const filesToDelete = detectDeletedMediaFiles(formattedData, existingRecord, fileUploadFields);
			await this.panel.media.transformFieldsForUpdate(
				formattedData,
				existingRecord,
				formSchema,
				fileUploadFields,
				{ signer: this.panel.getMediaSigner(), user: req.authUser },
			);

			// Perform update (validation and hooks may still reject it)
			const { data: updated, message } = await resourceInstance.update(req.params.id, formattedData);

			// Only now remove the replaced/removed files (fires media delete lifecycle hooks):
			// a rejected update must not lose the record's current files.
			await this.panel.deleteMediaFiles(filesToDelete, {
				user: req.authUser,
				resourceSlug: registered.resourceClass.getSlug(),
			});

			// The answer shows only what this user may read
			const visible = this.panel.masking.row(
				registered,
				await filterRecordFor(this.panel, registered, updated, 'findById', req.authUser),
			);

			// Field formatters and media URLs apply to the record (not to the result wrapper)
			const formattedRecord = visible
				? await applyFieldFormatters(visible, formBuilder, this.panel.masking.rowNamesOf(registered))
				: null;
			const shown = formattedRecord
				? await this.panel.media.transformFieldsToUrls(formattedRecord, formSchema, 'form')
				: null;

			// One envelope for single-record answers: { data: record, message, metadata }; the
			// title is computed from the stored row, the record leaves with the form's fields only
			const recordTitle = shown ? registered.resourceClass.computeRecordTitle?.(shown) : undefined;
			const record = resourceInstance.formFields(shown);
			this.panel.invalidateNavigationBadges(registered.resourceClass.getSlug());
			refreshBadges(reply, [registered.resourceClass.getSlug()]);
			reply.json({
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
	 * Delete records
	 */
	async handleDelete(req: KratosRequest, reply: KratosReply): Promise<void> {
		const registered = getPanelResource(req);

		try {
			// Check operation access (combines resource flags and plugin permissions)
			const accessCheck = await checkOperationAccess(this.panel, registered, 'delete', req.authUser);
			if (!accessCheck.allowed) {
				sendError(reply, new ForbiddenError(accessCheck.message));
				return;
			}

			const { ids } = req.body;

			if (!ids || !Array.isArray(ids) || ids.length === 0) {
				sendError(reply, new BadRequestError(t('core:request.ids_required')));
				return;
			}

			const resourceInstance = this.panel.createResourceInstance(registered);
			const fileUploadFields = getFileUploadFields(resourceInstance.getFormSchema().components || []);

			// Only records the user can open (find hooks) and may delete (dataFilter) are
			// deleted; an id the user cannot open is skipped, one it may not delete refuses all
			const authorized = await authorizeRecordIds(
				this.panel,
				registered,
				resourceInstance,
				ids,
				'delete',
				req.authUser,
			);
			if (authorized.denied) {
				sendError(reply, new ForbiddenError(t('core:record.access_denied_delete')));
				return;
			}
			if (authorized.ids.length === 0) {
				sendError(reply, new NotFoundError(t('core:record.not_found')));
				return;
			}

			// The whole rows (for their media files): already loaded unless find hooks ran
			const recordsToDelete = authorized.rows ?? (await registered.adapter.findByIds(authorized.ids));

			const filesToDelete = collectMediaFilesFromRecords(recordsToDelete, fileUploadFields);

			// Delete the records (a beforeDelete hook may still refuse)
			const result = await resourceInstance.delete(authorized.ids);
			// A deleted user's sessions, tokens and identities go too (ids can be reused)
			await this.panel.getAuthService()?.forgetEntityUsers(registered.resourceClass.entity, authorized.ids);

			// Only then remove their media files (fires media delete lifecycle hooks)
			await this.panel.deleteMediaFiles(filesToDelete, {
				user: req.authUser,
				resourceSlug: registered.resourceClass.getSlug(),
			});
			this.panel.invalidateNavigationBadges(registered.resourceClass.getSlug());
			refreshBadges(reply, [registered.resourceClass.getSlug()]);
			reply.json({
				...result,
				metadata: { refreshBadges: true },
			});
		} catch (error: any) {
			handleError(reply, error);
		}
	}

	/**
	 * Execute a custom action
	 */
	async handleAction(req: KratosRequest, reply: KratosReply): Promise<void> {
		const registered = getPanelResource(req);

		try {
			const { action, data } = req.body as ActionRequest;

			if (!action) {
				sendError(reply, new BadRequestError(t('core:action.name_required')));
				return;
			}

			if (!data) {
				sendError(reply, new BadRequestError(t('core:action.data_required')));
				return;
			}

			// The handler: the resource's static actions() entry, else the inline `.action()`
			// handler of the table's action of that name (static wins when both exist)
			const table = this.panel.resourceTable(registered);
			const sameName = actionsNamed(table, action);
			const handler = registered.actions[action] ?? inlineActionHandler(sameName);

			if (!handler) {
				sendError(reply, new NotFoundError(t('core:action.handler_not_found', { action })));
				return;
			}

			const slug = registered.resourceClass.getSlug();
			const resourceInstance = this.panel.createResourceInstance(registered);

			// A user who cannot read the resource cannot run its actions
			const readAccess = await checkOperationAccess(this.panel, registered, 'read', req.authUser);
			if (!readAccess.allowed) {
				sendError(reply, new ForbiddenError(readAccess.message));
				return;
			}

			// The action must be one the table offers this user (row, bulk or header
			// action, after the panel's tableSchemaFilter): a handler alone is not enough
			let offered: any = resourceInstance.getTableSchema();
			if (this.panel.hooks.tableSchemaFilter) {
				offered = await this.panel.hooks.tableSchemaFilter({ ...offered }, slug, req.authUser);
			}
			const definition = [
				...(offered?.actions ?? []),
				...(offered?.bulkActions ?? []),
				...(offered?.headerActions ?? []),
			].find((a: any) => a?.name === action);
			if (!definition) {
				sendError(reply, new ForbiddenError(t('core:action.no_permission')));
				return;
			}

			// Authorize action execution (plugins gate this; UI hiding is not enough)
			if (this.panel.hooks.actionAccessCheck) {
				const allowed = await this.panel.hooks.actionAccessCheck(action, slug, req.authUser);
				if (!allowed) {
					sendError(reply, new ForbiddenError(t('core:action.no_permission')));
					return;
				}
			}

			// The action's builder (its form's options), and every action of that name: the
			// request names no kind, so a row and a bulk action of one name must all allow it
			const builder = actionBuilderFor(table, definition);

			// An action that asks for fresh authentication (every kind of that name)
			await this.assertActionsFresh(req, sameName);

			// An action that declares .writes() changes records: it needs canEdit too
			if (definition.writes === true || sameName.some(a => a.isWriting())) {
				const editAccess = await checkOperationAccess(this.panel, registered, 'update', req.authUser);
				if (!editAccess.allowed) {
					sendError(reply, new ForbiddenError(editAccess.message));
					return;
				}
			}

			// Selects with per-request options are checked against this request's options
			const actionForm = await resolveFormOptions(
				builder?.getFormBuilder(),
				definition.form,
				optionsContextOf(req),
			);
			// The target records: ids the user can open (find hooks) and may run this action on
			// (dataFilter 'action', with the action's name), loaded whole for the handler.
			// Header actions have none.
			const recordIds = Array.isArray(data.recordIds) ? data.recordIds : [];
			let records: any[] = [];
			if (recordIds.length > 0) {
				const authorized = await authorizeRecordIds(
					this.panel,
					registered,
					resourceInstance,
					recordIds,
					'action',
					req.authUser,
					{ action },
				);
				if (authorized.denied) {
					sendError(reply, new ForbiddenError(t('core:action.no_permission_bulk')));
					return;
				}
				records =
					authorized.rows ??
					(authorized.ids.length > 0 ? await registered.adapter.findByIds(authorized.ids) : []);
				if (records.length === 0) {
					sendError(reply, new NotFoundError(t('core:action.no_valid_records')));
					return;
				}
			}

			// A row or bulk action acts on records: without any it is refused (its conditions
			// would otherwise be evaluated without a record). Only a header action of that name
			// runs on none.
			if (records.length === 0 && !sameName.some(a => table.getHeaderActions().includes(a))) {
				sendError(reply, new BadRequestError(t('core:action.records_required'), { code: 'records_required' }));
				return;
			}

			// The action's form data is validated against its form like any record form:
			// required fields, rules, types, and only the form's own fields reach the handler.
			// An unchanged mask of a prefilled form is dropped first (no rule fits it), and any
			// other mask is refused.
			const sentData = { ...(data.formData ?? {}) };
			await this.panel.masking.guardWrite(registered, sentData, {
				user: req.authUser,
				instance: resourceInstance,
				form: actionForm && Array.isArray(actionForm.components) ? actionForm : undefined,
				stored: records,
				shownRows: async () => {
					// As they open them (find hooks, then dataFilter), and as their list shows them
					const opened = await resourceInstance.findManyById(recordIds.map(String));
					const shown = (operation: 'findById' | 'list') =>
						[...opened.records.values()].map(record =>
							filterRecordFor(this.panel, registered, record, operation, req.authUser),
						);
					return Promise.all([...shown('findById'), ...shown('list')]);
				},
			});
			const formData =
				actionForm && Array.isArray(actionForm.components)
					? SchemaValidator.validateCreate(actionForm, sentData)
					: sentData;

			// visible/disabled conditions hold for every target record (a header action:
			// without a record), not only in the UI
			if (!(await actionsAllowedFor(sameName, records, req.authUser))) {
				sendError(reply, new ForbiddenError(t('core:action.not_available')));
				return;
			}

			// Always pass { records, formData } - records will be an array with one item for single actions
			const handlerData = {
				records,
				formData,
				user: req.authUser,
				request: req,
				get em() {
					return getRequestContext()?.em;
				},
			};

			// Execute the action handler through the hook pipeline (beforeAction/afterAction/onError).
			// Handler can still use getRequestContext() if needed.
			// A handler that returns nothing succeeded
			const result = ((await resourceInstance.runAction(action, handler, handlerData)) ?? {
				success: true,
			}) as ActionResponse;

			if (result.success !== false) {
				// A file to save: checked (size, name, type) before anything is answered
				const download = result.download ? serializeActionDownload(result.download) : undefined;
				// The action may have changed this resource's records (or, when it asks for a
				// badge refresh, any): drop the cached badges that may be stale
				const named = Array.isArray(result.refreshBadges);
				const changed = named ? [slug, ...(result.refreshBadges as string[])] : [slug];
				if (result.refreshBadges && !named) this.panel.invalidateNavigationBadges();
				else changed.forEach(name => this.panel.invalidateNavigationBadges(name));
				if (named) {
					// (a user is not told of a resource or page they do not see)
					const { resources, pages } = await this.panel.getMetadata(req.authUser);
					const seen = new Set([...resources, ...pages].map(entry => entry.slug));
					refreshBadges(
						reply,
						changed.filter(name => seen.has(name)),
						true,
					);
				} else if (result.refreshBadges) refreshBadges(reply, ['*']);
				reply.status(200).json({
					...(result.redirect ? { redirect: result.redirect } : {}),
					message: result.message || t('core:action.completed'),
					data: result.data,
					...(download ? { download } : {}),
					...(result.refreshBadges ? { refreshBadges: true } : {}),
				});
			} else {
				sendError(reply, new BadRequestError(result.message || t('core:action.failed')));
			}
		} catch (error: any) {
			handleError(reply, error);
		}
	}
}
