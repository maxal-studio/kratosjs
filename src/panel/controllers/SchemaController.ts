import type { KratosRequest, KratosReply } from '../../http/types';
import type { Panel } from '../../Panel';
import type { RegisteredResource } from '../types';
import { checkOperationAccess, getFilteredCapabilities, isResourceAuthorized } from '../access';
import { sendError } from '../../http/errors';
import { ForbiddenError } from '../../http/HttpError';
import { t } from '../../i18n/serverT';
import { withFollowableLinks } from '../cellLinks';
import { enrichFormSchemaRelationships } from '../enrichFormSchema';
import type { SerializedForm } from '../../formbuilder/types';
import type { SerializedTable } from '../../tablebuilder/types';
import { recordColumns } from '../recordAccess';
import { emptyTable, visibleTable } from '../visibleTable';
import { getPanelResource } from './utils';
import { actionsNamed, applyHeaderActionStates, inlineActionHandler, withoutWritingActions } from '../actionState';
import { optionsContextOf, resolveActionForm, resolveTableOptions } from '../perRequestOptions';
import { resolveFormOptions } from '../../formbuilder/perRequestOptions';

/**
 * Serves the form and table schemas of a resource (GET /:resource/schema/*).
 */
export class SchemaController {
	constructor(private panel: Panel) {}

	/**
	 * Whether the server has something to run for an action: a handler in the resource's static
	 * `actions()`, or one given inline with `Action.action(fn)`. The admin only sends actions
	 * that have one.
	 */
	private handlerLookup(resource: RegisteredResource): (name: string) => boolean {
		const handlers = resource.resourceClass.actions();
		const table = this.panel.resourceTable(resource);
		return name => !!handlers[name] || !!inlineActionHandler(actionsNamed(table, name));
	}

	/** The answer the resource's list gives to a user who may not read it. */
	private async refuse(resource: RegisteredResource, req: KratosRequest, reply: KratosReply): Promise<void> {
		const { message } = await checkOperationAccess(this.panel, resource, 'read', req.authUser);
		sendError(reply, new ForbiddenError(message));
	}

	/**
	 * Get form schema for a resource
	 */
	async handleFormSchema(req: KratosRequest, reply: KratosReply): Promise<void> {
		const resource = getPanelResource(req);
		// A resource with its own authorize(): nothing about it for a user it refuses
		if (!(await isResourceAuthorized(this.panel, resource.resourceClass, req.authUser))) {
			sendError(reply, new ForbiddenError(t('core:access.resource_forbidden')));
			return;
		}
		// What the user may do (includes plugin permissions). The form is for who writes with it or
		// reads its records; nothing of it, nor its options, is for anyone else
		const capabilities = await getFilteredCapabilities(this.panel, resource, req.authUser);
		const { canView } = capabilities;
		if (!canView && !capabilities.canCreate && !capabilities.canEdit) return this.refuse(resource, req, reply);

		const resourceInstance = this.panel.createResourceInstance(resource);
		let schema = resourceInstance.getFormSchema();
		const hasHandler = this.handlerLookup(resource);

		// Get table schema to extract actions
		const tableSchema = resourceInstance.getTableSchema();

		// Enrich actions with hasHandler flag based on the handlers the server would run
		if (tableSchema.actions) {
			tableSchema.actions = tableSchema.actions.map(action => ({
				...action,
				hasHandler: hasHandler(action.name),
			}));

			// Add actions to form schema
			schema.actions = tableSchema.actions;
		}

		// Apply table schema filter hook if registered (to filter actions consistently)
		// (a user who may only create has no records to run them on)
		const userTable = canView ? await visibleTable(this.panel, resource, tableSchema, req.authUser) : emptyTable();
		if (tableSchema.actions) schema.actions = userTable.actions;

		// Apply form schema filter hook if registered
		if (this.panel.hooks.formSchemaFilter) {
			schema = await this.panel.hooks.formSchemaFilter(schema, resource.resourceClass.getSlug(), req.authUser);
		}

		// Resolve relationship resource slugs from entity metadata (e.g. post -> posts)
		schema = enrichFormSchemaRelationships(this.panel, resource.resourceClass, schema);

		// Actions that write are not offered to a user who cannot edit
		if (!capabilities.canEdit && schema.actions) schema = withoutWritingActions(schema);

		// Per-request options: the form's own selects and the row actions' forms
		const optionsContext = optionsContextOf(req);
		schema = (await resolveFormOptions(this.panel.resourceForm(resource), schema, optionsContext)) ?? schema;
		if (Array.isArray(schema.actions)) {
			const rowActions = this.panel.resourceTable(resource).getActions();
			schema = {
				...schema,
				actions: await Promise.all(
					schema.actions.map(action => resolveActionForm(rowActions, action, optionsContext)),
				),
			};
		}

		// Which fields are masked, and which of them this user may reveal
		schema = await this.panel.masking.describe(resource, schema, optionsContext);

		// What the record's page shows, when it is not this form
		const shown = canView ? this.panel.recordPageOf(resource) : undefined;
		if (shown === 'view') {
			schema = { ...schema, view: await this.viewSchema(resource, req) };
		} else if (shown === 'columns') {
			const linked = await withFollowableLinks(this.panel, recordColumns(userTable), req.authUser);
			const { columns } = await this.panel.masking.describe(resource, linked, optionsContext);
			schema = { ...schema, viewColumns: columns };
		}

		reply.json({
			resource: resource.resourceClass.getSlug(),
			schema,
			...capabilities,
		});
	}

	/** Whether a record's page has anything to show this user: columns, fields or relations. */
	private async hasRecordPage(
		resource: RegisteredResource,
		userTable: SerializedTable,
		req: KratosRequest,
	): Promise<boolean> {
		if (resource.resourceClass.relations().length > 0) return true;
		const shown = this.panel.recordPageOf(resource);
		if (shown === 'columns') return recordColumns(userTable).columns.length > 0;
		// (a form's fields are looked at only when the table is empty too: filtering it costs time)
		if (userTable.columns?.length) return true;
		const schema =
			shown === 'view' ? await this.viewSchema(resource, req) : this.panel.resourceForm(resource).toJSON();
		return schema.components.length > 0;
	}

	/** The resource's `view()` for this user: filtered, with options and masks, like its form. */
	private async viewSchema(resource: RegisteredResource, req: KratosRequest): Promise<SerializedForm> {
		const builder = this.panel.resourceView(resource)!;
		const optionsContext = optionsContextOf(req);
		let schema = builder.toJSON();
		if (this.panel.hooks.formSchemaFilter) {
			schema = await this.panel.hooks.formSchemaFilter(schema, resource.resourceClass.getSlug(), req.authUser);
		}
		schema = enrichFormSchemaRelationships(this.panel, resource.resourceClass, schema);
		schema = (await resolveFormOptions(builder, schema, optionsContext)) ?? schema;
		return this.panel.masking.describe(resource, schema, optionsContext);
	}

	/**
	 * Get table schema for a resource
	 */
	async handleTableSchema(req: KratosRequest, reply: KratosReply): Promise<void> {
		const resource = getPanelResource(req);
		// A resource with its own authorize(): nothing about it for a user it refuses
		if (!(await isResourceAuthorized(this.panel, resource.resourceClass, req.authUser))) {
			sendError(reply, new ForbiddenError(t('core:access.resource_forbidden')));
			return;
		}
		// What the user may do (includes plugin permissions). The table, with the options its filters
		// look up, is for who may read the list; a page to create on is all that is left without it
		const capabilities = await getFilteredCapabilities(this.panel, resource, req.authUser);
		if (!capabilities.canView) {
			if (!capabilities.canCreate) return this.refuse(resource, req, reply);
			reply.json({ resource: resource.resourceClass.getSlug(), schema: emptyTable(), ...capabilities });
			return;
		}
		const resourceInstance = this.panel.createResourceInstance(resource);

		let schema = resourceInstance.getTableSchema();
		const hasHandler = this.handlerLookup(resource);

		// Enrich actions with hasHandler flag based on the handlers the server would run
		if (schema.actions) {
			schema.actions = schema.actions.map(action => ({
				...action,
				hasHandler: hasHandler(action.name),
			}));
		}

		// Enrich bulk actions with hasHandler flag
		if (schema.bulkActions) {
			schema.bulkActions = schema.bulkActions.map(action => ({
				...action,
				hasHandler: hasHandler(action.name),
			}));
		}

		// Enrich header actions with hasHandler flag
		if (schema.headerActions) {
			schema.headerActions = schema.headerActions.map(action => ({
				...action,
				hasHandler: hasHandler(action.name),
			}));
		}

		// Add widget metadata to schema (built per request so t() labels localize).
		const resourceWidgets = this.panel.buildResourceWidgets(resource);
		if (resourceWidgets.size > 0) {
			schema.widgets = Array.from(resourceWidgets.values()).map(widget => widget.toJSON());
		}

		// Apply table schema filter hook if registered
		schema = await visibleTable(this.panel, resource, schema, req.authUser);

		// No "View" where a record's page would be empty
		if (capabilities.canView && !(await this.hasRecordPage(resource, schema, req))) capabilities.canView = false;

		// Actions that write are not offered to a user who cannot edit
		if (!capabilities.canEdit) schema = withoutWritingActions(schema);
		schema = await withFollowableLinks(this.panel, schema, req.authUser);

		// Header actions' visible/disabled conditions (without a record), then the
		// per-request options of the select filters and the actions' forms
		const table = this.panel.resourceTable(resource);
		schema = await applyHeaderActionStates(table, schema, req.authUser);
		schema = await resolveTableOptions(table, schema, optionsContextOf(req));

		// Which columns are masked, and which of them this user may reveal; none of them can be
		// sorted, searched or filtered
		schema = await this.panel.masking.describe(
			resource,
			this.panel.masking.table(resource, schema),
			optionsContextOf(req),
		);

		reply.json({
			resource: resource.resourceClass.getSlug(),
			schema,
			...capabilities,
		});
	}
}
