import type { KratosMiddleware, KratosRequest, KratosReply } from '../http/types';
import { ResourceClass } from '../BaseResource.js';
import { DataAdapter } from '../adapters/database/DataAdapter';
import { ResourceHooks } from '../resource/types';
import { Widget } from '../widgets/Widget';
import type { AuthUser } from '../auth/types';
import type { EntityManager } from '@mikro-orm/core';
import type { ActionDownload } from './actionDownload';

/**
 * Action execution response
 */
export interface ActionResponse {
	redirect?: string;
	/** `false` answers 400 with `message`; leaving it out (or returning nothing) is a success */
	success?: boolean;
	message?: string;
	data?: any;
	/**
	 * The sidebar's badges to ask for again after the action: `true` for all, or the slugs of
	 * the resources and pages whose badge it changed (`['refunds', 'payouts']`)
	 */
	refreshBadges?: boolean | string[];
	/**
	 * A file for the browser to save (at most 10 MB, sent inline as base64). The file name
	 * is sanitized; a content type outside the allowlist (csv, json, txt, pdf, zip, png) is
	 * sent as `application/octet-stream`. The admin client always saves it as a download.
	 */
	download?: ActionDownload;
}

/**
 * Action handler function type
 * Used for both row actions and bulk actions
 *
 * Receives data = { records?: any[], formData?: any }
 * For single actions: records will be an array with one item
 * For bulk actions: records will be an array with multiple items
 * Use getRequestContext() from the package to get request context inside the handler
 * Return refreshBadges: true (or slugs) to trigger navigation badge refresh when the action finishes.
 */
export type ActionHandler = (data: ActionHandlerData) => Promise<ActionResponse | void>;

/** What an action handler receives. */
export interface ActionHandlerData {
	/** The target records, loaded whole (one for a row action, none for a header action) */
	records?: any[];
	/** The action form's values, validated against the action's form */
	formData?: any;
	/** The signed-in user running the action */
	user?: AuthUser;
	/** The framework-neutral request (native request at `request.raw`) */
	request?: KratosRequest;
	/** The request's entity manager; undefined without an ORM */
	em?: EntityManager;
}

/**
 * Adapter class constructor type
 * Allows passing adapter class instead of instance.
 * Receives the MikroORM instance, the entity to operate on, and the searchable fields.
 */
export type AdapterClass = new (orm: any, entity: any, searchableFields?: string[]) => DataAdapter;

/**
 * Panel configuration options
 */
export interface PanelConfig {
	/** Unique identifier for the panel */
	id: string;
	/** Base path for all routes (e.g., '/api/admin') */
	basePath: string;
	/** Adapter class to use for all resources */
	adapterClass?: AdapterClass;
	/** Default searchable fields for all resources */
	defaultSearchableFields?: string[];
	/** Registered resource classes */
	resources: ResourceClass[];
	/** Framework-neutral middleware to apply to all routes */
	middleware: KratosMiddleware[];
}

/**
 * Registered resource instance with adapter
 */
export interface RegisteredResource {
	/** The resource class */
	resourceClass: ResourceClass;
	/** The data adapter instance for this resource */
	adapter: DataAdapter;
	/** Action handlers for this resource */
	actions: Record<string, ActionHandler>;
	/** Hook handlers for this resource */
	hooks?: ResourceHooks;
	/** Widget instances for this resource */
	widgets?: Map<string, Widget>;
}

/**
 * Route handler context passed to route handlers
 */
export interface RouteContext {
	/** The registered resource */
	resource: RegisteredResource;
	/** Framework-neutral request */
	req: KratosRequest;
	/** Framework-neutral reply */
	reply: KratosReply;
}

/**
 * Panel route definition
 */
export interface PanelRoute {
	method: 'get' | 'post' | 'put' | 'patch' | 'delete';
	path: string;
	handler: (context: RouteContext) => Promise<void>;
}

/**
 * Schema response for form endpoint
 */
export interface FormSchemaResponse {
	resource: string;
	schema: any;
}

/**
 * Schema response for table endpoint
 */
export interface TableSchemaResponse {
	resource: string;
	schema: any;
}

/**
 * Navigation badge result: value and optional color for the sidebar badge.
 * color can be a semantic name (e.g. 'blue', 'green', 'red', 'yellow', 'gray') or a CSS color.
 */
export interface NavigationBadge {
	value: string | number;
	color?: 'blue' | 'green' | 'red' | 'yellow' | 'gray' | string;
}

/**
 * Action execution request body
 */
export interface ActionRequest {
	action: string;
	data: {
		recordIds: string[]; // IDs to populate on backend
		formData?: any;
	};
	isBulk?: boolean;
}

/**
 * Resource metadata for frontend consumption
 */
export interface ResourceMetadata {
	slug: string;
	label: string;
	pluralLabel: string;
	icon?: string;
	navigationGroup?: string;
	navigationSort?: number;
	/** Extra words the admin's search finds the entry by */
	navigationKeywords?: string[];
	hasForm: boolean;
	hasTable: boolean;
	hasActions: boolean;
	hasRelations: boolean;
	hidden?: boolean;
	excluded?: boolean;
}

/**
 * Page metadata for frontend consumption
 */
export interface PageMetadata {
	slug: string;
	label: string;
	icon?: string;
	navigationGroup?: string;
	navigationSort?: number;
	/** Extra words the admin's search finds the entry by */
	navigationKeywords?: string[];
	hidden?: boolean;
	excluded?: boolean;
}

/**
 * Panel metadata for frontend consumption.
 * Custom component entries carry the registered type names only; the matching
 * React components are bundled into the app's admin client from plugin client
 * manifests.
 */
export interface PanelMetadata {
	id: string;
	title?: string;
	/** Lucide icon name for in-app branding (header, login screen) */
	icon?: string;
	/** Favicon URL — used for the browser tab and as a logo image in the UI when set */
	favicon?: string;
	basePath: string;
	resources: ResourceMetadata[];
	pages: PageMetadata[];
	globalSearchAvailable: boolean;
	/** The groups of this user's navigation that start closed (absent when none does) */
	navigation?: { collapsedGroups?: string[]; badgesEvery?: number };
	customBlocks?: string[];
	customFields?: string[];
	customColumns?: string[];
	customWidgets?: string[];
}

/** How the groups of the navigation start, see `panel.navigation()`. */
export interface NavigationOptions {
	/** Every group is closed until the user opens it (default `false`) */
	collapsed?: boolean;
	/** Single groups, by the name in `navigationGroup`; wins over `collapsed` */
	groups?: Record<string, { collapsed?: boolean }>;
	/**
	 * How often an open, visible page asks for the badges again (`'5m'`, or a number of seconds; at
	 * least 30 seconds). Unset: after a change, and when the window comes to the front. These
	 * requests do not keep a session alive.
	 */
	badgesEvery?: string | number;
}
