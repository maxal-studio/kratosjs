import type { KratosRequest, KratosReply } from '../../http/types';
import type { Panel } from '../../Panel';
import { ActionRequest } from '../types';
import { applyColumnFormatters, applyFieldFormatters } from '../../utils/dataFormatters';
import {
	getFileUploadFields,
	detectDeletedMediaFiles,
	collectMediaFilesFromRecords,
	handleError,
} from '../../utils/panelHelpers';
import { checkOperationAccess } from '../access';
import { TableValidator } from '../../validators/TableValidator';
import { getPanelResource } from './utils';
import { t } from '../../i18n/serverT';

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
				reply.status(403).json({
					message: accessCheck.message,
				});
				return;
			}

			const data = { ...req.body };

			// Apply field formatters if any fields have formatters
			const formBuilder = registered.resourceClass.form();
			const formattedData = data;
			// const formattedData = await applyFieldFormatters(data, formBuilder);

			// Transform media fields to DB format
			await this.panel.transformMediaFieldsForStorage(formattedData, resourceInstance.getFormSchema(), {
				user: req.authUser,
			});

			// Save record
			const { data: created, message } = await resourceInstance.create(formattedData);

			// Field formatters and media URLs apply to the record (not to the result wrapper)
			const formattedRecord = await applyFieldFormatters(created, formBuilder);
			const record = await this.panel.media.transformFieldsToUrls(
				formattedRecord,
				resourceInstance.getFormSchema(),
				'form',
			);

			// One envelope for single-record answers: { data: record, message, metadata }
			const recordTitle = registered.resourceClass.computeRecordTitle?.(record);
			reply.header('X-KratosJs-Refresh-Badges', 'true');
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
				reply.status(403).json({
					message: accessCheck.message,
				});
				return;
			}

			// Get authenticated user
			const authUser = req.authUser;
			let result = await resourceInstance.findById(req.params.id);

			if (!result) {
				reply.status(404).json({
					message: t('core:record.not_found'),
				});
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
					reply.status(403).json({
						message: t('core:record.access_denied_view'),
					});
					return;
				}
				result = filtered[0];
			}

			// Apply field formatters if any fields have formatters
			const formBuilder = registered.resourceClass.form();
			result = await applyFieldFormatters(result, formBuilder);

			// Transform media fields to URLs for the frontend
			const transformedResult = await this.panel.media.transformFieldsToUrls(
				result,
				resourceInstance.getFormSchema(),
				'form',
			);

			// Compute record title
			const recordTitle = registered.resourceClass.computeRecordTitle?.(transformedResult);

			// Wrap response in data/metadata structure
			reply.json({
				data: transformedResult,
				metadata: {
					...(recordTitle ? { recordTitle } : {}),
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
				reply.status(403).json({
					message: accessCheck.message,
				});
				return;
			}

			const tableSchema = resourceInstance.getTableSchema();

			// Build widgets per request so their t() labels resolve to the active locale.
			const resourceWidgets = this.panel.buildResourceWidgets(registered);

			// Create table schema with widgets for filtering (same as in handleTableSchema)
			const tableSchemaWithWidgets = { ...resourceInstance.getTableSchema() };
			if (resourceWidgets.size > 0) {
				tableSchemaWithWidgets.widgets = Array.from(resourceWidgets.values()).map(widget => widget.toJSON());
			}

			// Get filtered table schema (with widgets filtered by permissions)
			let filteredTableSchema = { ...tableSchemaWithWidgets };
			if (this.panel.hooks.tableSchemaFilter) {
				filteredTableSchema = await this.panel.hooks.tableSchemaFilter(
					filteredTableSchema,
					registered.resourceClass.getSlug(),
					req.authUser,
				);
			}

			const params = this.buildListParams(req, tableSchema);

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
				// Update result with filtered data and adjust pagination
				result = {
					...result,
					data: filteredData,
					pagination: {
						...result.pagination,
						total: filteredData.length < result.data.length ? filteredData.length : result.pagination.total,
					},
				};
			}

			// Apply column formatters if any columns have formatters
			if (result.data && result.data.length > 0) {
				const tableBuilder = registered.resourceClass.table();
				result.data = await applyColumnFormatters(result.data, tableBuilder);
			}

			// Transform media fields to URLs for the frontend
			if (result.data && result.data.length > 0) {
				result.data = await Promise.all(
					result.data.map((row: any) => this.panel.media.transformFieldsToUrls(row, tableSchema, 'table')),
				);
			}

			// Execute widgets if they exist and are allowed by permissions
			let widgetData: Record<string, any> | undefined = undefined;
			if (
				filteredTableSchema.widgets &&
				Array.isArray(filteredTableSchema.widgets) &&
				filteredTableSchema.widgets.length > 0
			) {
				const widgetPromises: Array<Promise<{ name: string; data: any }>> = [];

				for (const widgetSchema of filteredTableSchema.widgets) {
					if (widgetSchema.name) {
						const widget = resourceWidgets.get(widgetSchema.name);
						if (widget) {
							widgetPromises.push(
								widget
									.execute(this.panel.getEm(), registered.resourceClass.entity)
									.then(data => ({ name: widgetSchema.name, data }))
									.catch((error: any) => {
										console.error(`Error executing widget "${widgetSchema.name}":`, error);
										return { name: widgetSchema.name, data: null };
									}),
							);
						}
					}
				}

				// Execute all widgets in parallel
				const widgetResults = await Promise.all(widgetPromises);

				// Build widget data object
				widgetData = {};
				for (const widgetResult of widgetResults) {
					widgetData[widgetResult.name] = widgetResult.data;
				}
			}

			// Return result with widget data
			reply.json({
				...result,
				widgets: widgetData && Object.keys(widgetData).length > 0 ? widgetData : undefined,
			});
		} catch (error: any) {
			handleError(reply, error);
		}
	}

	/**
	 * Build list query params from the request body, merging the table schema's
	 * always-applied queryBuilder rules at the end (highest priority).
	 * Shared by list and export.
	 */
	private buildListParams(req: KratosRequest, tableSchema: any): Record<string, any> {
		const userQueryBuilders = req.body.queryBuilders || {};
		const finalQueryBuilders = { ...userQueryBuilders };

		if (
			tableSchema.queryBuilder &&
			Array.isArray(tableSchema.queryBuilder) &&
			tableSchema.queryBuilder.length > 0
		) {
			finalQueryBuilders.__alwaysApplied = tableSchema.queryBuilder;
		}

		return {
			page: req.body.page ? parseInt(req.body.page) : undefined,
			perPage: req.body.perPage ? parseInt(req.body.perPage) : undefined,
			search: req.body.search,
			sort: req.body.sort,
			sortDirection: req.body.sortDirection,
			filters: req.body.filters,
			queryBuilders: Object.keys(finalQueryBuilders).length > 0 ? finalQueryBuilders : undefined,
			populate: tableSchema.populate,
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
	async handleExport(req: KratosRequest, reply: KratosReply): Promise<void> {
		const registered = getPanelResource(req);
		const MAX_EXPORT_ROWS = 10000;

		try {
			const accessCheck = await checkOperationAccess(this.panel, registered, 'read', req.authUser);
			if (!accessCheck.allowed) {
				reply.status(403).json({ message: accessCheck.message });
				return;
			}

			const format = (req.body.format as string) || 'csv';
			const exporter = this.panel.getExporter(format);
			if (!exporter) {
				reply.status(400).json({ message: t('core:export.no_exporter', { format }) });
				return;
			}

			const resourceInstance = this.panel.createResourceInstance(registered);
			const tableSchema = resourceInstance.getTableSchema();
			const authUser = req.authUser;

			// The action the export runs as: one of this table's header or bulk actions that
			// exports to this format (`exportsTo(format)`), else 'export'. Any other name is
			// refused: a client could otherwise name an action it holds (e.g. 'edit') to pass
			// the per-action check of the export.
			let actionName = 'export';
			if (typeof req.body.action === 'string' && req.body.action !== '') {
				const exportActions = [...(tableSchema.headerActions ?? []), ...(tableSchema.bulkActions ?? [])].filter(
					(a: any) => a?.export === format,
				);
				if (!exportActions.some((a: any) => a.name === req.body.action)) {
					reply.status(403).json({ message: t('core:export.no_permission') });
					return;
				}
				actionName = req.body.action;
			}

			// Authorize the export action itself (plugins may gate it independently of read access)
			if (this.panel.hooks.actionAccessCheck) {
				const allowed = await this.panel.hooks.actionAccessCheck(
					actionName,
					registered.resourceClass.getSlug(),
					req.authUser,
				);
				if (!allowed) {
					reply.status(403).json({ message: t('core:export.no_permission') });
					return;
				}
			}

			// Fetch rows: selected ids, or all rows matching the current query (capped).
			let rows: any[];
			const recordIds = req.body.recordIds;
			if (Array.isArray(recordIds) && recordIds.length > 0) {
				// Each id must be one the resource would show (its find hooks run, as for the
				// record view: an app may scope records there); only the table's columns leave
				const ids = recordIds.slice(0, MAX_EXPORT_ROWS).map(id => String(id));
				const visible = await Promise.all(
					ids.map(async id => ((await resourceInstance.findById(id)) ? id : null)),
				);
				const allowedIds = visible.filter((id): id is string => id !== null);
				rows = allowedIds.length > 0 ? await registered.adapter.findByIds(allowedIds) : [];
				rows = TableValidator.filterColumns(tableSchema, rows);
			} else {
				const params = {
					...this.buildListParams(req, tableSchema),
					page: 1,
					perPage: MAX_EXPORT_ROWS,
				};
				const result = await resourceInstance.list(params);
				rows = result.data || [];
			}

			// Apply the same post-processing the list endpoint uses.
			if (this.panel.hooks.dataFilter && rows.length > 0) {
				rows = await this.panel.hooks.dataFilter(rows, registered.resourceClass.getSlug(), 'list', authUser);
			}
			if (rows.length > 0) {
				const tableBuilder = registered.resourceClass.table();
				rows = await applyColumnFormatters(rows, tableBuilder);
				rows = await Promise.all(
					rows.map((row: any) => this.panel.media.transformFieldsToUrls(row, tableSchema, 'table')),
				);
			}

			const { content, contentType, filename } = exporter(rows, tableSchema.columns, {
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
				reply.status(403).json({
					message: accessCheck.message,
				});
				return;
			}

			const data = { ...req.body };

			// Apply field formatters if any fields have formatters
			const formBuilder = registered.resourceClass.form();
			const formattedData = data;
			// const formattedData = await applyFieldFormatters(data, formBuilder);

			const formSchema = resourceInstance.getFormSchema();
			const fileUploadFields = getFileUploadFields(formSchema.components || []);

			const existingRecord = await resourceInstance.findById(req.params.id);

			if (!existingRecord) {
				reply.status(404).json({ message: t('core:record.not_found') });
				return;
			}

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

			// Field formatters and media URLs apply to the record (not to the result wrapper)
			const formattedRecord = await applyFieldFormatters(updated, formBuilder);
			const record = await this.panel.media.transformFieldsToUrls(formattedRecord, formSchema, 'form');

			// One envelope for single-record answers: { data: record, message, metadata }
			const recordTitle = registered.resourceClass.computeRecordTitle?.(record);
			reply.header('X-KratosJs-Refresh-Badges', 'true');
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
				reply.status(403).json({
					message: accessCheck.message,
				});
				return;
			}

			const { ids } = req.body;

			if (!ids || !Array.isArray(ids) || ids.length === 0) {
				reply.status(400).json({ message: t('core:request.ids_required') });
				return;
			}

			const resourceInstance = this.panel.createResourceInstance(registered);
			const fileUploadFields = getFileUploadFields(resourceInstance.getFormSchema().components || []);

			// Fetch all records before deleting to get their media files
			const recordsToDelete = await Promise.all(
				ids.map(async (id: string) => {
					try {
						return await resourceInstance.findById(id);
					} catch (err) {
						return null;
					}
				}),
			);

			// Collect and delete all media files from records (fires media delete lifecycle hooks)
			const filesToDelete = collectMediaFilesFromRecords(recordsToDelete, fileUploadFields);
			await this.panel.deleteMediaFiles(filesToDelete, {
				user: req.authUser,
				resourceSlug: registered.resourceClass.getSlug(),
			});

			// Delete the records
			const result = await resourceInstance.delete(ids);
			reply.header('X-KratosJs-Refresh-Badges', 'true');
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
				reply.status(400).json({
					message: t('core:action.name_required'),
				});
				return;
			}

			if (!data) {
				reply.status(400).json({
					message: t('core:action.data_required'),
				});
				return;
			}

			// Get the action handler
			const handler = registered.actions[action];

			if (!handler) {
				reply.status(404).json({
					message: t('core:action.handler_not_found', { action }),
				});
				return;
			}

			// Authorize action execution (plugins gate this; UI hiding is not enough)
			if (this.panel.hooks.actionAccessCheck) {
				const allowed = await this.panel.hooks.actionAccessCheck(
					action,
					registered.resourceClass.getSlug(),
					req.authUser,
				);
				if (!allowed) {
					reply.status(403).json({ message: t('core:action.no_permission') });
					return;
				}
			}

			// Populate full records from IDs for security.
			// Header actions operate on no specific records, so an empty list is allowed.
			const recordIds = Array.isArray(data.recordIds) ? data.recordIds : [];
			let records = recordIds.length > 0 ? await registered.adapter.findByIds(recordIds) : [];

			if (recordIds.length > 0 && records.length === 0) {
				reply.status(404).json({
					message: t('core:action.no_valid_records'),
				});
				return;
			}

			// Row-level authorization: filter the target records through the data hook.
			// If specific records were requested but none survive, the user cannot act on them.
			if (this.panel.hooks.dataFilter && records.length > 0) {
				records = await this.panel.hooks.dataFilter(
					records,
					registered.resourceClass.getSlug(),
					'update',
					req.authUser,
				);
				if (records.length === 0) {
					reply.status(403).json({ message: t('core:action.no_permission_bulk') });
					return;
				}
			}

			// Prepare data for handler
			// Always pass { records, formData } - records will be an array with one item for single actions
			const handlerData = {
				records,
				formData: data.formData || {},
			};

			// Execute the action handler through the hook pipeline (beforeAction/afterAction/onError).
			// Handler can still use getRequestContext() if needed.
			const resourceInstance = this.panel.createResourceInstance(registered);
			const result = await resourceInstance.runAction(action, handler, handlerData);

			if (result.success) {
				if (result.refreshBadges) {
					reply.header('X-KratosJs-Refresh-Badges', 'true');
				}
				reply.status(200).json({
					...(result.redirect ? { redirect: result.redirect } : {}),
					message: result.message || t('core:action.completed'),
					data: result.data,
					...(result.refreshBadges ? { refreshBadges: true } : {}),
				});
			} else {
				reply.status(400).json({
					message: result.message || t('core:action.failed'),
				});
			}
		} catch (error: any) {
			handleError(reply, error);
		}
	}
}
