import { FormBuilder } from './formbuilder';
import { TableBuilder } from './tablebuilder';
import type { Panel } from './Panel';
import type { DataAdapter } from './adapters/database/DataAdapter';
import type { ActionHandler, NavigationBadge } from './panel/types';
import type { RelationConfig, SerializedRelation, ResourceHooks, ResourceHandlers } from './resource/types';
import type { MaskedFields } from './resource/mask';
import type { Widget } from './widgets/Widget';
import type { RequestContext } from './RequestContext';
import { getRequestContext } from './RequestContextStorage';
import { getLogger } from './http/logger';

/**
 * Base Resource class for creating resources
 * Extend this class to define your resources with form, table, and actions
 *
 * @example
 * ```typescript
 * export class UserResource extends BaseResource {
 *     static slug = 'users';
 *     static entity = User; // MikroORM EntitySchema or entity class
 *
 *     static form() {
 *         return FormBuilder.make().schema([
 *             TextInput.make('name').required(),
 *         ]);
 *     }
 *
 *     static table() {
 *         return TableBuilder.make().columns([
 *             TextColumn.make('name'),
 *         ]);
 *     }
 *
 *     static actions() {
 *         return {
 *             archive: async ({ records }) => {
 *                 const em = this.getPanel().getEm();
 *                 await em.nativeUpdate(this.entity, { id: records![0].id }, { archived: true });
 *                 return { success: true, message: 'Archived!' };
 *             },
 *         };
 *     }
 * }
 * ```
 */
export abstract class BaseResource {
	/**
	 * URL slug for the resource (e.g., 'users', 'posts')
	 * Used in API routes: /api/admin/{slug}
	 */
	static slug: string;

	/**
	 * The MikroORM entity (EntitySchema instance or entity class)
	 * Used by the adapter to perform CRUD operations
	 */
	static entity: any;

	/**
	 * Display label for the resource (singular)
	 * Defaults to capitalized slug if not set
	 */
	static label?: string;

	/**
	 * Display label for the resource (plural)
	 * Defaults to label + 's' if not set
	 */
	static pluralLabel?: string;

	/**
	 * Icon for the resource (Lucide icon name)
	 */
	static icon?: string;

	/**
	 * Navigation group for organizing resources in the sidebar
	 */
	static navigationGroup?: string;

	/**
	 * Sort order within the navigation group
	 */
	static navigationSort?: number;

	/**
	 * Extra words the search at the top of the admin finds this entry by, besides its label
	 * and group: what people may call it. A getter is read for each request, so `t()` works.
	 */
	static navigationKeywords?: string[];

	/**
	 * The panel instance this resource belongs to
	 * Set automatically when resource is registered with a panel
	 */
	protected static _panel: Panel;

	/**
	 * Record title attribute - determines how to display a record's title
	 * Can be a field name (string) or a function that receives the record and returns a string (with HTML support)
	 * Used in Edit and View modals to display titles like "Editing [title]" or "View [title]"
	 */
	static recordTitleAttribute?: string | ((record: any) => string);

	/**
	 * Fields whose value never leaves the server: every answer of the panel (lists, records,
	 * titles, search, exports, relations) carries a mask instead, and a user with permission may
	 * look at one value for a short time, which `onReveal` hooks record. A mask belongs to the
	 * entity: other resources on it, and records related to it, are masked too (`email: false`
	 * opts a resource out).
	 *
	 * ```ts
	 * static maskedFields = { email: mask.email({ reveal: true }), iban: mask.last(4) };
	 * ```
	 */
	static maskedFields?: MaskedFields;

	/**
	 * Array of field names to search globally across all resources
	 * Used by the global search feature to determine which fields to search
	 */
	static globallySearchableAttributes?: string[];

	/**
	 * `false` keeps the resource out of global search, whatever its
	 * `globallySearchableAttributes` (Gamnoid #17: a lookup resource whose list requires an
	 * exact search must not be listed by a partial global search).
	 */
	static globallySearchable?: boolean;

	/**
	 * Field name for featured image in search results
	 * Used to display images in global search results
	 */
	static recordFeaturedImageAttribute?: string;

	/**
	 * Hide from navigation
	 */
	static hidden?: boolean;

	/**
	 * Exclude from route registration
	 * When true, the resource will not have routes registered in the React app
	 * This is different from hidden, which hides from navigation but still allows direct URL access
	 */
	static excluded?: boolean;

	/**
	 * Whether records can be created for this resource
	 * Defaults to true if not specified
	 * Set to false to disable create functionality
	 */
	static canCreate?: boolean;

	/**
	 * Whether records can be edited for this resource
	 * Defaults to true if not specified
	 * Set to false to disable edit functionality
	 */
	static canEdit?: boolean;

	/**
	 * Whether records can be deleted for this resource
	 * Defaults to true if not specified
	 * Set to false to disable delete functionality
	 */
	static canDelete?: boolean;

	/**
	 * A read-only resource (Gamnoid #24): list, view, export and actions only. Create, edit,
	 * delete and bulk delete are refused (and reported off, so the admin hides their
	 * controls) whatever `canCreate`/`canEdit`/`canDelete` or a plugin's capabilitiesFilter
	 * say. Actions still run (their handlers do their own writes).
	 */
	static readOnly?: boolean;

	/**
	 * The app's own writes (Gamnoid #25): `{ create?, update?, delete? }` replace the adapter's
	 * write for those operations, inside `em.transactional()`, with validation and the hooks
	 * still around them. See {@link ResourceHandlers}.
	 */
	static handlers?: ResourceHandlers;

	/**
	 * Whether records can be viewed for this resource
	 * Defaults to true if not specified
	 * Set to false to disable view functionality
	 */
	static canView?: boolean;

	/**
	 * Who may use this resource at all. When defined and it answers false, the resource is
	 * out of the user's navigation, its schemas answer 403 and every operation is refused,
	 * whatever `canView`/`canEdit` or a plugin's capabilitiesFilter say. Leave it out to keep
	 * today's behaviour (everyone signed in, filtered by plugins).
	 */
	static authorize?: (user: any, panel: Panel) => boolean | Promise<boolean>;

	/**
	 * Serve this resource from its own data instead of a MikroORM entity (the jobs pages).
	 * When defined, `entity` may be left out. @internal for now: the adapter contract may change.
	 */
	static dataAdapter?: (panel: Panel) => DataAdapter;

	/**
	 * Define the form schema for create/edit operations
	 * Override this method in your resource class
	 */
	static form(): FormBuilder {
		return FormBuilder.make().schema([]);
	}

	/**
	 * What a record's page ("View") shows, when it is not what the form edits: fields and layout
	 * as in a form, read-only. Without it the page shows the form; without a form, the table's
	 * columns, with the rights, masks and formatters they have in the list.
	 */
	static view?(): FormBuilder;

	/**
	 * Define the table schema for listing operations
	 * Override this method in your resource class
	 */
	static table(): TableBuilder {
		return TableBuilder.make().columns([]);
	}

	/**
	 * Define action handlers for row and bulk actions
	 * Override this method to add custom action logic
	 *
	 * @returns Record of action name to handler function
	 */
	static actions(): Record<string, ActionHandler> {
		return {};
	}

	/**
	 * Define relations for this resource
	 * Override this method to add relations (hasMany, manyToMany)
	 *
	 * @returns Array of relation configurations
	 */
	static relations(): RelationConfig[] {
		return [];
	}

	/**
	 * Define widgets for this resource
	 * Override this method to add widgets (stats, charts)
	 *
	 * @returns Array of widget instances
	 */
	static widgets(): Widget[] {
		return [];
	}

	/**
	 * Define hooks for resource lifecycle events
	 * Override this method to add hook handlers
	 *
	 * @returns ResourceHooks configuration
	 */
	static hooks(): ResourceHooks {
		return {};
	}

	/**
	 * Get the panel instance this resource belongs to
	 */
	static getPanel(): Panel {
		return this._panel;
	}

	/**
	 * Set the panel instance (called by Panel.resources())
	 * @internal
	 */
	static setPanel(panel: Panel): void {
		this._panel = panel;
	}

	/**
	 * Get the current request context (user, query, body, headers, resolveMediaUrl, etc.).
	 * Available in form(), table(), widgets(), actions(), hooks, and any code running
	 * during a request. Returns undefined when called outside a request (e.g. at registration).
	 *
	 * Context is set automatically by the Panel for each request via AsyncLocalStorage,
	 * so concurrent requests are isolated.
	 */
	static getContext(): RequestContext | undefined {
		return getRequestContext();
	}

	/**
	 * Get the resource slug
	 */
	static getSlug(): string {
		return this.slug;
	}

	/**
	 * Get the MikroORM entity
	 */
	static getEntity(): any {
		return this.entity;
	}

	/**
	 * Get display label (singular): `label`, or else the slug capitalized and made singular
	 * by its English plural ending (`users` → `User`, `categories` → `Category`,
	 * `addresses` → `Address`, `staff` → `Staff`). Set `label` for anything else.
	 */
	static getLabel(): string {
		if (this.label) return this.label;
		const slug = this.slug;
		let singular = slug;
		if (/ies$/i.test(slug)) singular = slug.slice(0, -3) + 'y';
		else if (/(ss|x|z|ch|sh)es$/i.test(slug)) singular = slug.slice(0, -2);
		else if (/[^s]s$/i.test(slug)) singular = slug.slice(0, -1);
		return singular.charAt(0).toUpperCase() + singular.slice(1);
	}

	/**
	 * Get display label (plural)
	 */
	static getPluralLabel(): string {
		if (this.pluralLabel) return this.pluralLabel;
		if (this.label) return this.label + 's';
		// Capitalize first letter of slug
		return this.slug.charAt(0).toUpperCase() + this.slug.slice(1);
	}

	/**
	 * Get icon name
	 */
	static getIcon(): string | undefined {
		return this.icon;
	}

	/**
	 * Get navigation group
	 */
	static getNavigationGroup(): string | undefined {
		return this.navigationGroup;
	}

	/**
	 * Get navigation sort order
	 */
	static getNavigationSort(): number | undefined {
		return this.navigationSort;
	}

	/**
	 * Get the extra words the admin's search finds the navigation entry by
	 */
	static getNavigationKeywords(): string[] | undefined {
		return this.navigationKeywords;
	}

	/**
	 * Optional: return a badge for the resource in the navigation (e.g. count and color).
	 * Override in subclasses; used by GET /meta/badges.
	 * Can use this.getPanel().getEm().count(this.entity, {...}) for counts.
	 * Request context (e.g. user) is available via getRequestContext() from RequestContextStorage.
	 * Return { value, color? } where color is e.g. 'blue', 'green', 'red', 'yellow', 'gray' or a CSS color.
	 */
	static getNavigationBadge?(): Promise<NavigationBadge | null | undefined>;

	/**
	 * Optional: keep this resource's navigation badge for this many seconds (per user and
	 * locale) instead of computing it on every `/meta/badges` request. A create, update or
	 * delete of this resource through the panel drops it at once; a badge that counts
	 * other resources' records follows their changes within the TTL.
	 */
	static navigationBadgeTtl?: number;

	/**
	 * Get whether records can be created
	 * Defaults to true if not specified
	 */
	static getCanCreate(): boolean {
		return this.readOnly !== true && this.canCreate !== false; // Default to true if undefined
	}

	/** Whether the resource is read-only (`static readOnly = true`). */
	static isReadOnly(): boolean {
		return this.readOnly === true;
	}

	/**
	 * Get whether records can be edited
	 * Defaults to true if not specified
	 */
	static getCanEdit(): boolean {
		return this.readOnly !== true && this.canEdit !== false; // Default to true if undefined
	}

	/**
	 * Get whether records can be deleted
	 * Defaults to true if not specified
	 */
	static getCanDelete(): boolean {
		return this.readOnly !== true && this.canDelete !== false; // Default to true if undefined
	}

	/**
	 * Get whether records can be viewed
	 * Defaults to true if not specified
	 */
	static getCanView(): boolean {
		return this.canView !== false; // Default to true if undefined
	}

	/**
	 * Get searchable fields from table schema
	 * Only columns that have searchable: true will be included
	 * Note: Non-text columns (Toggle, Checkbox, Icon, Image, Video, Media) override
	 * searchable() to be a no-op, so they won't have searchable: true in their schema
	 */
	static getSearchableFields(): string[] {
		const table = this.table().toJSON();
		if (!table.columns) return [];

		const searchableFields: string[] = [];
		table.columns
			.filter((col: any) => col.searchable === true)
			.forEach((col: any) => {
				// If searchColumns is defined (via searchUsing), use those fields
				if (col.searchColumns && Array.isArray(col.searchColumns) && col.searchColumns.length > 0) {
					searchableFields.push(...col.searchColumns);
				} else {
					// Otherwise, use the column name itself
					searchableFields.push(col.name);
				}
			});

		// Remove duplicates
		return [...new Set(searchableFields)];
	}

	/**
	 * Check if resource has a form schema defined
	 */
	static hasForm(): boolean {
		const form = this.form().toJSON();
		return form.components && form.components.length > 0;
	}

	/**
	 * Check if resource has a table schema defined
	 */
	static hasTable(): boolean {
		const table = this.table().toJSON();
		return table.columns && table.columns.length > 0;
	}

	/**
	 * Check if resource has any actions defined
	 */
	static hasActions(): boolean {
		return Object.keys(this.actions()).length > 0;
	}

	/**
	 * Get serialized relations for API responses
	 * Converts RelationConfig to SerializedRelation with all metadata
	 */
	static getRelations(): SerializedRelation[] {
		const configs = this.relations();
		return configs.map(config => {
			return {
				name: config.name,
				type: 'hasMany',
				resourceSlug: config.resource.getSlug(),
				label: config.label || config.resource.getLabel(),
				pluralLabel: config.pluralLabel || config.resource.getPluralLabel(),
				icon: config.icon || config.resource.getIcon(),
				localKey: config.localKey,
				foreignKey: config.foreignKey,
				relatedKey: config.relatedKey || '_id',
				groupKey: config.group?.key,
				groupLabel: config.group?.label,
				groupIcon: config.group?.icon,
				...(config.readOnly ? { readOnly: true } : {}),
				...(config.headerActions === false ? { headerActions: false } : {}),
				...(config.tab !== undefined ? { tab: config.tab } : {}),
			};
		});
	}

	/**
	 * Check if resource has any relations defined
	 */
	static hasRelations(): boolean {
		return this.relations().length > 0;
	}

	/**
	 * Get the record title attribute configuration
	 */
	static getRecordTitleAttribute(): string | ((record: any) => string) | undefined {
		return this.recordTitleAttribute;
	}

	/**
	 * Compute the record title from a record
	 * @param record - The record data
	 * @returns The computed title string (may contain HTML)
	 */
	static computeRecordTitle(record: any): string | undefined {
		if (!this.recordTitleAttribute || !record) {
			return undefined;
		}

		if (typeof this.recordTitleAttribute === 'string') {
			// Field name - extract value from record
			return record[this.recordTitleAttribute] || undefined;
		} else if (typeof this.recordTitleAttribute === 'function') {
			// Function - execute with record
			try {
				return this.recordTitleAttribute(record);
			} catch (error) {
				getLogger().error('Error computing record title', { error });
				return undefined;
			}
		}

		return undefined;
	}

	/**
	 * Get globally searchable attributes
	 * @returns Array of field names to search globally
	 */
	static getGloballySearchableAttributes(): string[] {
		if (this.globallySearchable === false) return [];
		return this.globallySearchableAttributes || [];
	}

	/**
	 * Get the featured image from a record
	 * @param record - The record data
	 * @returns The featured image object or undefined
	 */
	static getRecordFeaturedImage(record: any): any {
		if (!this.recordFeaturedImageAttribute || !record) {
			return undefined;
		}

		return record[this.recordFeaturedImageAttribute] || undefined;
	}
}

/**
 * Type for a BaseResource class (not instance)
 */
export type ResourceClass = typeof BaseResource & {
	new (): BaseResource;
	slug: string;
	entity: any;
	label?: string;
	pluralLabel?: string;
	icon?: string;
	navigationGroup?: string;
	navigationSort?: number;
	hidden?: boolean;
	excluded?: boolean;
	recordTitleAttribute?: string | ((record: any) => string);
	getRecordTitleAttribute?: () => string | ((record: any) => string) | undefined;
	computeRecordTitle?: (record: any) => string | undefined;
	globallySearchableAttributes?: string[];
	recordFeaturedImageAttribute?: string;
	getGloballySearchableAttributes?: () => string[];
	getRecordFeaturedImage?: (record: any) => any;
	relations?: () => RelationConfig[];
	getRelations?: () => SerializedRelation[];
	hasRelations?: () => boolean;
	hooks?: () => ResourceHooks;
};
