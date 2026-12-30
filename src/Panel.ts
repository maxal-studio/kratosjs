import {
	compileAddressList,
	compileClientFilter,
	compileTrustProxy,
	trustsEveryAddress,
	type TrustProxy,
	type TrustProxyFn,
} from './http/clientIp';
import { MemoryRateLimitStore, withMemoryFallback, type RateLimitStore } from './http/rateLimit';
import {
	resolveDocumentSecurityHeaders,
	resolveSecurityHeaders,
	type SecurityHeaderSet,
	type SecurityHeadersOptions,
} from './http/securityHeaders';
import path from 'path';
import { MikroORM, EntityManager } from '@mikro-orm/core';
import type {
	CorsOptions,
	HttpMethod,
	KratosHandler,
	KratosMiddleware,
	KratosReply,
	KratosRequest,
	KratosRouteHandler,
	PublicMetadata,
	RouteDefinition,
	StaticMount,
} from './http/types';
import { KratosHttpAdapter } from './http/KratosHttpAdapter';
import { AdminSpaService, normalizePanelPath } from './http/adminSpa';
import { runtimeMode } from './http/mode';
import { buildPanelRouteTable } from './http/pipeline';
import { parseByteSize } from './http/request';
import { DEFAULT_BODY_LIMIT, DEFAULT_UPLOAD_BODY_LIMIT, assertPortableRoutePath } from './http/bodyLimits';
import { buildErrorResponse, type ErrorFormatter, type ErrorResponse } from './http/errorFormat';
import { sendError } from './http/errors';
import { NotFoundError, ServiceUnavailableError } from './http/HttpError';
import { getLogger as coreLogger, setLogger, silentLogger, type KratosLogger } from './http/logger';
import { withRequestLifecycle, type OnResponseHook, type ResponseInfo } from './http/lifecycle';
import { assertRouteSchema, validateRequestStep, type RouteSchema, type SchemaRequest } from './http/routeSchema';
import { assertRateLimit, routeRateLimitStep } from './http/routeRateLimit';
import { buildOpenApiDocument, type OpenApiOptions, type OpenApiRoute } from './http/openapi';
import { ViewService } from './views/ViewService';
import { composeRoute } from './views/pipeline';
import { markAnsweringError } from './views/staticPage';
import { scaffoldViewsClient, hasViewsClientEntry } from './scaffold/viewsClient';
import fs from 'fs';
import { adminRoute, optionalAuth, readAdminRouteMarker, requireAuth } from './http/routeMiddleware';
import type {
	AdminRouteConfig,
	BufferedRoute,
	KratosRouteFn,
	RouteOptions,
	ResolvedViewsConfig,
	ViewsConfig,
	ViewShareFn,
	ErrorViewHandler,
} from './views/types';
import { ResourceClass } from './BaseResource';
import { Resource } from './Resource';
import { ResourceHooks } from './resource/types';
import { AdapterClass, NavigationOptions, RegisteredResource, PanelMetadata } from './panel/types';
import { DataAdapter } from './adapters/database/DataAdapter';
import { MikroOrmAdapter } from './adapters/database/MikroOrmAdapter';
import type { AuthUser, AuthHooks, AuthChallengeProvider } from './auth/types';
import { assertFreshAuthOptions, requireFreshAuth, type ConfirmMethod } from './auth/freshAuth.js';
import { AuthService } from './auth/AuthService.js';
import { resolveAuthConfig, type AuthConfig } from './auth/shim.js';
import { AuthKeys } from './auth/keys.js';
import { FlowCsrf } from './auth/csrf.js';
import type { BoundUserSource } from './auth/users.js';
import { resolveGuard, type ResolvedGuard } from './auth/guards.js';
import { authStep, guardList } from './auth/middleware.js';
import { MemoryAuthStore } from './auth/store/memory.js';
import { oauthInternals } from './auth/signin/oauth/index.js';
import { scheduleAuthStorePrune, type AuthStorePruneSchedule } from './auth/store/prune.js';
import { registerAuthStore, AUTH_STORE_SCHEMA } from './auth/store/mikroOrm/register.js';
import type { MikroOrmAuthStore } from './auth/store/mikroOrm/MikroOrmAuthStore.js';
import type { AuthStore } from './auth/store/types.js';
import { resolveOAuthServer, type ResolvedOAuthServer } from './auth/oauthServer/options.js';
import { MemoryOAuthServerStore } from './auth/oauthServer/memoryStore.js';
import { OAUTH_SERVER_SCHEMA, registerOAuthServerStore } from './auth/oauthServer/mikroOrmStore.js';
import type { OAuthServerStore } from './auth/oauthServer/store.js';
import type { CredentialSpec } from './http/credentials.js';
import { MediaAdapter } from './adapters/media/MediaAdapter';
import { MediaSigner } from './adapters/media/signing';
import { Page } from './Page';
import { Widget } from './widgets/Widget';
import { getRequestContext } from './RequestContextStorage';
import { SerializedForm } from './formbuilder/types';
import { ValidationEngine } from './validation/ValidationEngine';
import { RuleDefinition } from './validation/types';
import { KratosI18n, createI18n } from './i18n/KratosI18n';
import { registerServerI18n } from './i18n/serverT';
import { resolveRequestLocale, LocaleSources } from './i18n/resolveRequestLocale';
import { coreResources } from './i18n/locales/core';
import type { I18nConfig, I18nResources, NamespaceResources, Direction } from './i18n/types';

/** The i18n config injected into the admin HTML and consumed by the client. */
export interface ClientI18nConfig {
	locales: string[];
	defaultLocale: string;
	fallbackLocale: string | string[];
	directions?: Record<string, Direction>;
	/** Client-facing catalogs (plugin + app namespaces, all locales). Framework `core` is excluded. */
	resources: I18nResources;
}
import { Plugin } from './plugins/Plugin';
import { mergeHooks, mergeMediaHooks } from './utils/panelHelpers';
import { MediaFileInfo } from './utils/mediaHelpers';
import { OrmManager, OrmOptions, DriverKind } from './panel/OrmManager';
import { MediaManager } from './panel/MediaManager';
import { PanelMasking } from './panel/masking';
import { uploadMedia as uploadMediaFile } from './panel/mediaUpload';
import type { UploadMediaOptions, UploadMediaResult } from './panel/mediaUpload';
import {
	PanelHooks,
	MetadataFilterHook,
	SchemaFilterHook,
	PageBlocksFilterHook,
	PageAccessCheckHook,
	DataFilterHook,
	CapabilitiesFilterHook,
	ActionAccessCheckHook,
	MediaAccessCheckHook,
	MediaHooks,
	MediaHookContext,
} from './panel/PanelHooks';
import { assertLinks } from './panel/cellLinks';
import { buildPanelMetadata, buildPanelBadges, type BadgeSelection } from './panel/metadata';
import { BadgeCache } from './panel/BadgeCache';
import { applyFormConfiguration, applyTableConfiguration } from './panel/applyGlobalConfiguration';
import type { FormBuilder } from './formbuilder';
import type { TableBuilder } from './tablebuilder';
import { Exporter } from './panel/export';
import { JobManager, type JobsConfig } from './jobs/JobManager.js';
import type { Worker, WorkerOptions } from './jobs/Worker.js';
import { JOBS_SCHEMA, jobsSchema } from './jobs/register.js';
import { createJobsResources } from './jobs/admin/jobsAdmin.js';
import type { JobStore } from './jobs/store/JobStore.js';
import { SqlJobStore } from './jobs/store/sql/SqlJobStore.js';
import { MemoryJobStore } from './jobs/store/MemoryJobStore.js';

/** Default panel favicon path — served from bundled assets or app `assets/` via `useStatic`. */
export const DEFAULT_PANEL_FAVICON = '/assets/icon.png';

/**
 * Deep-merge i18n resources (`namespace -> locale -> catalog`) from `source` into
 * `target`. Later sources overwrite earlier keys, which is how core → plugins →
 * app precedence is enforced.
 */
function mergeResources(target: I18nResources, source: I18nResources): void {
	for (const [namespace, byLocale] of Object.entries(source)) {
		const ns = (target[namespace] ??= {});
		for (const [locale, catalog] of Object.entries(byLocale)) {
			ns[locale] = { ...(ns[locale] ?? {}), ...catalog };
		}
	}
}

/** Options of {@link Panel.http}. */
export interface PanelHttpOptions {
	/** JSON body limit of every route without its own (default '1mb'). */
	bodyLimit?: string;
	/** Body limit of the panel's media upload routes (default '50mb'). */
	uploadBodyLimit?: string;
	/** CORS policy (default `false`: no CORS headers). */
	cors?: CorsOptions;
	/**
	 * Proxies allowed to set `X-Forwarded-For`, so `req.ip` is the client's address
	 * behind a load balancer: `1` (one hop), `true`, `'loopback'`, `['10.0.0.0/8']`, …
	 * Default: unset (`req.ip` is the connecting address).
	 */
	trustProxy?: TrustProxy;
	/**
	 * Where rate-limit counts live (sign-in and two-factor attempts, route `rateLimit`).
	 * Default: in this process. Several instances must share one store, e.g. over Redis. When
	 * the store fails, the panel logs it and counts in this process until it answers.
	 */
	rateLimitStore?: RateLimitStore;
	/**
	 * Security headers on every response the panel serves (routes, the admin shell, static
	 * files, errors, 404s): nosniff, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`,
	 * `Cross-Origin-Opener-Policy: same-origin`, HSTS in production, and a
	 * Content-Security-Policy: `default-src 'none'; frame-ancestors 'none'` for API answers
	 * and files, the document policy for HTML (admin shell, views, `reply.html()`; change it
	 * with `adminCsp: base => …`). JSON answers are `Cache-Control: no-store`. Change any of
	 * them, or `false` to send none.
	 */
	securityHeaders?: SecurityHeadersOptions | false;
	/**
	 * Serve only these clients: addresses, CIDRs or keywords (`loopback`, `linklocal`,
	 * `uniquelocal`), e.g. `['10.0.0.0/8', '203.0.113.7']`. Every other client gets 403
	 * `ip_not_allowed` on every route the panel serves (API, `/auth/*`, views, static
	 * files, the admin client, 404s). Checked on the client address resolved with
	 * `trustProxy`: behind a proxy set a hop count or the proxies' CIDRs (`trustProxy: true`
	 * is refused, it lets any client pick its address). A VPN or the proxy's own allow-list
	 * is the stronger fence; this one is a second line. Default: every client.
	 */
	allowIps?: string | string[];
	/**
	 * Shape every error answer the framework sends (resource and auth routes, your routes'
	 * thrown errors, unknown paths, body too large, invalid JSON, …). Gets the status,
	 * message, code, details and headers; returns the body. Default:
	 * `{ message, code, details?, requestId? }`.
	 */
	formatError?: ErrorFormatter;
	/**
	 * The header an incoming request id is read from (`req.id`, echoed as `X-Request-Id`).
	 * Default: `x-request-id` when `trustProxy` is set, read only from a trusted proxy's
	 * connection (your proxy assigns ids); a named header is read from any client. Otherwise
	 * none (every request gets a random UUID). `false`: always generate.
	 */
	requestIdHeader?: string | false;
	/**
	 * Log one line per request (method, path, status, duration, request id, user id) to
	 * the panel's logger at `info` level. Default `false`.
	 */
	accessLog?: boolean;
	/** Interface to listen on (default: all). See also the timeouts below. */
	host?: string;
	/** Most time to receive a whole request, in ms (Node default 300000). */
	requestTimeout?: number;
	/** Most time to receive the request headers, in ms (Node default 60000). */
	headersTimeout?: number;
	/** Idle keep-alive time, in ms (Node default 5000); behind a load balancer, above its idle timeout. */
	keepAliveTimeout?: number;
}

/** Where `panel.use()` middleware runs. */
export type MiddlewareScope = 'all' | 'panel' | 'routes';

/** A resource's builders made during one request. */
interface ResourceBuilds {
	form?: FormBuilder;
	view?: FormBuilder;
	table?: TableBuilder;
	widgets?: Map<string, Widget>;
}

/** Stores in this process's memory are for tests and development only. */
function isMemoryStoreAllowed(): boolean {
	return ['development', 'test'].includes(process.env.NODE_ENV ?? '');
}

/**
 * Panel - Central orchestrator for KratosJs admin panels
 *
 * Manages multiple resources, auto-generates Express routes,
 * and provides a shared adapter configuration.
 *
 * The implementation is split into focused modules under src/panel/:
 * - OrmManager: MikroORM lifecycle (config, init, migrations, request context)
 * - MediaManager: media adapters and media-field transformations
 * - PanelHooks: permission/filter hooks registered by plugins
 * - metadata.ts: panel metadata + navigation badge building
 * - routes.ts + controllers/: Express router and HTTP request handlers
 *
 * @example
 * ```typescript
 * const panel = Panel.make('admin')
 *     .path('/api/admin')
 *     .orm({ driver: MySqlDriver, dbName: 'app', user: 'root' })
 *     .resources([UserResource, PostResource])
 *     .middleware([authMiddleware]);
 *
 * await panel.start(3000);
 * ```
 */
export class Panel {
	private _id: string;
	private _title?: string;
	private _icon?: string;
	private _favicon?: string;
	private _navigation: NavigationOptions | (() => NavigationOptions) = {};
	private _basePath: string = '/kratosjs/api';
	private _panelPath: string = '/';
	private _adapterClass?: AdapterClass;
	private _defaultSearchableFields: string[] = [];
	private _resources: Map<string, RegisteredResource> = new Map();
	/** Navigation badges of classes with `navigationBadgeTtl` @internal */
	readonly badgeCache = new BadgeCache();
	/** Per request: each resource's form, table and widgets, built once (see resourceForm) */
	private _requestBuilds = new WeakMap<object, Map<RegisteredResource, ResourceBuilds>>();
	private _pages: Map<string, typeof Page> = new Map();
	private _middleware: KratosMiddleware[] = [];
	private _resourceHooks: Map<ResourceClass, ResourceHooks> = new Map();
	private _mediaHooks: MediaHooks = {};
	/** The auth runtime from auth() (5.0 guards) */
	private _auth?: AuthService;
	/** User sources that read through the ORM (named when start() finds no ORM). */
	private _authOrmSources: string[] = [];
	/** Keys derived from auth({ secret }): sessions, tokens, CSRF, media URLs, deriveKey() */
	private _authKeys?: AuthKeys;
	/** auth(false): no sign-in on purpose */
	private _authDisabled = false;
	/** The MikroORM auth store registered by auth() (unless the app passes its own store) */
	private _ownAuthStore?: MikroOrmAuthStore;
	/** CSRF tokens of a panel without auth() (a key of this process) */
	private _anonymousCsrf?: FlowCsrf;
	/** Prunes the auth store while the panel runs */
	private _authPrune?: AuthStorePruneSchedule;
	private _oauthServerPrune?: AuthStorePruneSchedule;
	private _ownOAuthServerStore?: OAuthServerStore;
	/** Background jobs (`jobs()`), their worker in this process and the redis outbox relay. */
	private _jobs?: JobManager;
	private _jobWorker?: Worker;
	private _jobRelay?: { stop(): Promise<void> };
	private _permissionsProviders = new Set<string>();
	/** The one run of every plugin's `register()`: later calls get its outcome, a failure included. */
	private _pluginsRegistered?: Promise<void>;
	private _jobsPrepared = false;
	private _rateLimitStore: RateLimitStore = new MemoryRateLimitStore();
	private _mediaSigner?: MediaSigner;
	private _privateFileSigner?: MediaSigner;
	private _httpAdapter?: KratosHttpAdapter;
	/** Routes registered via route() / registerRoute(), buffered until start() */
	private _routes: BufferedRoute[] = [];
	private _notFoundRoute?: BufferedRoute;
	/** The composed `notFound()` route (built on first use). */
	private _notFoundHandler?: KratosHandler;
	/** The error page for view routes (`errorView()`). */
	private _errorView?: string | ErrorViewHandler;
	/** Static mounts registered via useStatic(), buffered until start() */
	private _staticMounts: StaticMount[] = [];
	/** The final route table, built during start() */
	private _routeTable?: RouteDefinition[];
	/** HTTP behavior options passed to the adapter's init() */
	private _httpOptions: PanelHttpOptions = {};
	private _logger?: KratosLogger;
	private _scopedMiddleware: { middleware: KratosMiddleware; scope: MiddlewareScope; after?: 'auth' }[] = [];
	private _responseHooks: OnResponseHook[] = [];
	private _inFlight = 0;
	private _shuttingDown = false;
	private _drained?: () => void;
	private _openApi?: OpenApiOptions;
	private _trustProxyFn?: TrustProxyFn;
	/** Compiled `panel.http({ allowIps })` */
	private _allowIps?: (address: string) => boolean;
	/** The security headers resolved at start() (or on first use) */
	private _securityHeaderSet?: SecurityHeaderSet;
	/** `viewsOnly()`: no panel API, no admin client */
	private _viewsOnly = false;
	/** Whether to serve the admin SPA client (disable for headless / API-only usage) */
	private _serveAdminClient = true;
	/** Folder of the production admin bundle (`adminClient({ distDir })`) */
	private _adminClientDistDir?: string;
	private _adminSpa?: AdminSpaService;
	/** Whether start() runs the Vite dev server (admin client or views in development). */
	private _devServer = false;
	/** Views system config (optional; views are enabled by default) */
	private _viewsConfig?: ViewsConfig;
	/** Cached resolved views config (defaults applied), invalidated when views() is called */
	private _resolvedViewsConfig?: ResolvedViewsConfig;
	/** Views are enabled by default; `views(false)` turns them off. */
	private _viewsDisabled = false;
	/** True when views() was called explicitly (forces activation + dev scaffolding). */
	private _viewsExplicit = false;
	/** Functions contributing props shared across every view render */
	private _viewShare: ViewShareFn[] = [];
	/** Site-wide public metadata (object or per-request function) for SEO */
	private _publicMetadata?: PublicMetadata | ((req: KratosRequest) => PublicMetadata | Promise<PublicMetadata>);
	/** The Views service (created during start() when views are enabled) */
	private _viewService?: ViewService;
	private _plugins: Array<Plugin | (new () => Plugin)> = [];
	private _pluginInstances: Plugin[] = [];
	// Custom component type names registered by plugins (for metadata/introspection).
	// The actual React components are bundled by the app's admin client build.
	private _customBlocks: Set<string> = new Set();
	private _customFields: Set<string> = new Set();
	private _customColumns: Set<string> = new Set();
	private _customWidgets: Set<string> = new Set();
	private _exporters: Map<string, Exporter> = new Map();

	// i18n: config + accumulated catalogs (kept in separate buckets so app-level
	// translations always win over plugin-level ones regardless of timing).
	private _i18nConfig?: Omit<I18nConfig, 'resources'>;
	private _appTranslations: I18nResources = {};
	private _pluginTranslations: I18nResources = {};
	private _registeringPlugins = false;
	private _serverI18n?: KratosI18n;

	private readonly _ormManager = new OrmManager();
	private readonly _mediaManager = new MediaManager();
	private _masking?: PanelMasking;
	private readonly _hooks = new PanelHooks();

	/**
	 * Create a new Panel instance
	 * @param id - Unique identifier for the panel
	 */
	constructor(id: string) {
		this._id = id;
	}

	/**
	 * Static factory method
	 * @param id - Unique identifier for the panel
	 */
	static make(id: string): Panel {
		return new Panel(id);
	}

	// ============================================================================
	// Basic configuration
	// ============================================================================

	/**
	 * Set the panel title (displayed in the header)
	 * @param title - Panel title
	 */
	title(title: string): this {
		this._title = title;
		return this;
	}

	/**
	 * Get the panel title
	 */
	getTitle(): string | undefined {
		return this._title;
	}

	/**
	 * Set the panel icon shown in the admin header and login screen.
	 * Uses a Lucide icon name (same convention as resource icons, e.g. 'LayoutDashboard').
	 * When {@link favicon} is also set, the favicon image takes precedence in the UI.
	 * @param icon - Lucide icon name
	 */
	icon(icon: string): this {
		this._icon = icon;
		return this;
	}

	/**
	 * Get the panel icon (Lucide icon name)
	 */
	getIcon(): string | undefined {
		return this._icon;
	}

	/**
	 * Set the panel favicon
	 * @param favicon - Favicon URL or path (e.g., '/favicon.ico' or '/assets/favicon.svg')
	 */
	favicon(favicon: string): this {
		this._favicon = favicon;
		return this;
	}

	/**
	 * Get the panel favicon
	 */
	getFavicon(): string {
		return this._favicon ?? DEFAULT_PANEL_FAVICON;
	}

	/**
	 * How the groups of the sidebar start. A user opens and closes them as they like, and the
	 * browser remembers it; the group of the open page is always open. Calling it again
	 * replaces the earlier options.
	 *
	 * @example
	 * ```typescript
	 * panel.navigation({ collapsed: true, groups: { Shop: { collapsed: false } } });
	 * // Group names translated per request:
	 * panel.navigation(() => ({ groups: { [t('app:nav.logs')]: { collapsed: true } } }));
	 * ```
	 */
	navigation(options: NavigationOptions | (() => NavigationOptions)): this {
		this._navigation = options;
		return this;
	}

	/** The navigation options for the current request. @internal */
	resolveNavigation(): NavigationOptions {
		return typeof this._navigation === 'function' ? this._navigation() : this._navigation;
	}

	/**
	 * Set the base path for all routes
	 * @param basePath - Base URL path (e.g., '/api/admin')
	 */
	path(basePath: string): this {
		this._basePath = basePath.replace(/\/$/, ''); // Remove trailing slash
		return this;
	}

	/**
	 * Get the panel ID
	 */
	getId(): string {
		return this._id;
	}

	/**
	 * Get the base path
	 */
	getBasePath(): string {
		return this._basePath;
	}

	/**
	 * Set the admin UI mount path (where the panel SPA is served), independent of the
	 * API base path set by `.path()`. Default `/` serves the SPA at the domain root
	 * (whole-domain catch-all). A value like `/admin` scopes the SPA and its assets to
	 * that path, freeing `/` (and everything outside it) for your own routes.
	 *
	 * Note: a non-root path also requires the admin client's Vite `base` to match —
	 * `kratosAdminVite({ base: '/admin/' })` — so production asset URLs are emitted
	 * under the same path.
	 *
	 * @param uiPath - UI mount path, e.g. '/admin'
	 */
	panelPath(uiPath: string): this {
		this._panelPath = normalizePanelPath(uiPath);
		return this;
	}

	/**
	 * Get the admin UI mount path (normalized; '/' means root).
	 */
	getPanelPath(): string {
		return this._panelPath;
	}

	// ============================================================================
	// Internationalization (i18n)
	// ============================================================================

	/**
	 * Configure multilingual support for the panel and plugins.
	 *
	 * Sets the supported locales, the default active locale, and the fallback
	 * locale. Catalogs may be passed here via `resources` or registered separately
	 * with {@link registerTranslations}. The server `t()` resolves keys against the
	 * active request locale ({@link resolveLocale}).
	 *
	 * @example
	 * panel.i18n({ locales: ['en', 'sq'], defaultLocale: 'en', fallbackLocale: 'en' })
	 *   .registerTranslations('app', { en: enCatalog, sq: sqCatalog });
	 */
	i18n(config: I18nConfig): this {
		const { resources, ...rest } = config;
		this._i18nConfig = { ...this._i18nConfig, ...rest };
		if (resources) {
			for (const [namespace, byLocale] of Object.entries(resources)) {
				this.registerTranslations(namespace, byLocale);
			}
		}
		return this;
	}

	/**
	 * Register translation catalogs under a namespace.
	 *
	 * Called by the app (defaults to the `app` namespace) and by plugins (in their
	 * `register()`, namespaced by plugin name). App-level registrations always win
	 * over plugin-level ones, so a host app can override any plugin string and add
	 * locales a plugin didn't ship.
	 *
	 * @example panel.registerTranslations({ en: { 'users.label': 'Users' }, sq: {...} });
	 * @example panel.registerTranslations('2fa', { en: {...}, sq: {...} });
	 */
	registerTranslations(resources: NamespaceResources): this;
	registerTranslations(namespace: string, resources: NamespaceResources): this;
	registerTranslations(a: string | NamespaceResources, b?: NamespaceResources): this {
		const namespace = typeof a === 'string' ? a : 'app';
		const resources = (typeof a === 'string' ? b : a) ?? {};
		const bucket = this._registeringPlugins ? this._pluginTranslations : this._appTranslations;
		const ns = (bucket[namespace] ??= {});
		for (const [locale, catalog] of Object.entries(resources)) {
			ns[locale] = { ...(ns[locale] ?? {}), ...catalog };
		}
		return this;
	}

	/**
	 * Build the merged server i18n instance (core → plugins → app precedence) and
	 * register it for the global server `t()`. Called once during {@link start}
	 * after all plugins have registered.
	 */
	private buildServerI18n(): void {
		const merged: I18nResources = {};
		mergeResources(merged, { core: coreResources });
		mergeResources(merged, this._pluginTranslations);
		mergeResources(merged, this._appTranslations);

		// Locales: explicit config wins; otherwise discover from registered app/plugin
		// catalogs (core's own translations don't force extra locales on a panel).
		const declared = this._i18nConfig?.locales;
		const discovered = new Set<string>();
		for (const bucket of [this._pluginTranslations, this._appTranslations]) {
			for (const byLocale of Object.values(bucket)) {
				for (const locale of Object.keys(byLocale)) discovered.add(locale);
			}
		}
		const defaultLocale = this._i18nConfig?.defaultLocale ?? 'en';
		const localeSet = new Set<string>(declared ?? (discovered.size ? [...discovered] : ['en']));
		localeSet.add(defaultLocale);
		const locales = [...localeSet];

		this._serverI18n = createI18n({
			locales,
			defaultLocale,
			fallbackLocale: this._i18nConfig?.fallbackLocale ?? defaultLocale,
			directions: this._i18nConfig?.directions,
			resources: merged,
		});
		registerServerI18n(this._serverI18n, defaultLocale);
	}

	/** The merged server i18n instance (available after {@link start}). */
	getServerI18n(): KratosI18n | undefined {
		return this._serverI18n;
	}

	/** The locales this panel supports. */
	getLocales(): string[] {
		return this._serverI18n?.getLocales() ?? this._i18nConfig?.locales ?? ['en'];
	}

	/** The panel's default locale. */
	getDefaultLocale(): string {
		return this._serverI18n?.getDefaultLocale() ?? this._i18nConfig?.defaultLocale ?? 'en';
	}

	/** Resolve the active locale for a request from its query/headers. */
	resolveLocale(sources: LocaleSources): string {
		return resolveRequestLocale(sources, this.getLocales(), this.getDefaultLocale());
	}

	/**
	 * Build the client-facing i18n config injected into the admin HTML.
	 *
	 * The admin client auto-configures its locales, default/fallback locale, and
	 * every app/plugin catalog from this — so translations are authored once on the
	 * server. Only the plugin + app namespaces are exposed (app-wins precedence);
	 * the framework's backend `core` namespace is omitted so it can't clobber the
	 * React package's own bundled `core` chrome.
	 */
	getClientI18nConfig(): ClientI18nConfig {
		const resources: I18nResources = {};
		mergeResources(resources, this._pluginTranslations);
		mergeResources(resources, this._appTranslations);
		const defaultLocale = this.getDefaultLocale();
		return {
			locales: this.getLocales(),
			defaultLocale,
			fallbackLocale: this._i18nConfig?.fallbackLocale ?? defaultLocale,
			...(this._i18nConfig?.directions ? { directions: this._i18nConfig.directions } : {}),
			resources,
		};
	}

	/**
	 * Set default searchable fields for all resources
	 * @param fields - Array of field names
	 */
	searchableFields(fields: string[]): this {
		this._defaultSearchableFields = fields;
		return this;
	}

	/** The default searchable fields (`searchableFields()`). @internal */
	getDefaultSearchableFields(): string[] {
		return this._defaultSearchableFields ?? [];
	}

	/**
	 * Set the middleware of the panel's own API routes (replaces earlier calls). Middleware
	 * receives framework-neutral (req, reply, next) and runs on every adapter — respond via
	 * `reply` (without calling next()) to short-circuit. Prefer {@link use}, which adds one
	 * and can also cover your `panel.route()` routes.
	 * @param middleware - Array of KratosMiddleware functions
	 */
	middleware(middleware: KratosMiddleware[]): this {
		this._middleware = middleware;
		return this;
	}

	/**
	 * Get the panel-level middleware (used when composing routes)
	 */
	getMiddleware(): KratosMiddleware[] {
		return [...this._middleware, ...this.scopedMiddleware('panel')];
	}

	/** Run the `after: 'auth'` middleware of `panel.route()` routes, then the rest. */
	private afterAuthUseStep(): KratosMiddleware {
		return async (req, reply, next) => {
			const list = this.getAfterAuthMiddleware('routes');
			const run = async (index: number): Promise<void> => {
				if (reply.sent) return;
				if (index === list.length) return next();
				await list[index](req, reply, () => run(index + 1));
			};
			await run(0);
		};
	}

	/** `panel.use(mw, { after: 'auth' })` middleware of a scope's routes. @internal */
	getAfterAuthMiddleware(target: 'panel' | 'routes'): KratosMiddleware[] {
		return this.scopedMiddleware(target, 'auth');
	}

	/**
	 * Add middleware that runs on every request of a scope, after the ORM and locale
	 * context are set up (so `getEm()` and `t()` work) and before auth:
	 * - `'all'` (default): the panel's API and your `panel.route()` routes (plugins' too);
	 * - `'panel'`: the panel's own API only (resources, auth, media, …);
	 * - `'routes'`: `panel.route()` routes only.
	 *
	 * Respond through `reply` without calling `next()` to stop the request.
	 *
	 * `after: 'auth'` runs it after the auth step instead, in the full request context, so it
	 * sees `req.auth` (the user, and the session with its `confirmations`) and can guard by
	 * session state. It does not run when auth refused the request (401); on a route without
	 * auth `req.auth` is unset. On `panel.route()` routes it runs right after the route's auth
	 * (and the CSRF check of a form route), before its `freshAuth`, per-user limits, schema
	 * validation and own middleware.
	 *
	 * @example
	 * ```typescript
	 * panel.use(async (req, reply, next) => {
	 *   if (maintenance) return reply.status(503).json({ message: 'Back soon', code: 'maintenance' });
	 *   await next();
	 * });
	 * ```
	 */
	use(middleware: KratosMiddleware, options: { scope?: MiddlewareScope; after?: 'auth' } = {}): this {
		const scope = options.scope ?? 'all';
		if (scope !== 'all' && scope !== 'panel' && scope !== 'routes') {
			throw new Error(`[kratosjs] panel.use(): scope must be 'all', 'panel' or 'routes'`);
		}
		if (options.after !== undefined && options.after !== 'auth') {
			throw new Error(`[kratosjs] panel.use(): after must be 'auth' (or left out)`);
		}
		this._scopedMiddleware.push({ middleware, scope, ...(options.after ? { after: options.after } : {}) });
		return this;
	}

	/** `panel.use()` middleware for `panel.route()` routes. @internal */
	getRouteMiddleware(): KratosMiddleware[] {
		return this.scopedMiddleware('routes');
	}

	private scopedMiddleware(target: 'panel' | 'routes', after?: 'auth'): KratosMiddleware[] {
		return this._scopedMiddleware
			.filter(entry => (entry.scope === 'all' || entry.scope === target) && entry.after === after)
			.map(entry => entry.middleware);
	}

	/**
	 * Describe your `panel.route()` routes as an OpenAPI document, served at `path`
	 * (default `/openapi.json`). Routes with a `schema` or `openapi` option are listed
	 * (change with `include`); params, query, body and responses come from their schemas.
	 *
	 * @example
	 * ```typescript
	 * panel.openapi({ info: { title: 'Shop API', version: '1.0.0' } });
	 * panel.route('get', '/v1/orders/:id', {
	 *   auth: 'required',
	 *   schema: { params: z.object({ id: z.uuid() }), response: { 200: Order } },
	 *   openapi: { operationId: 'getOrder', tags: ['orders'] },
	 * }, handler);
	 * ```
	 */
	openapi(options: OpenApiOptions): this {
		if (!options?.info?.title || !options.info.version) {
			throw new Error('[kratosjs] panel.openapi(): info.title and info.version are required');
		}
		this._openApi = options;
		return this;
	}

	/**
	 * The OpenAPI document of the routes registered so far (plugins' routes are added at
	 * `start()`), e.g. to write it to a file in a build script.
	 */
	openApiDocument(options: OpenApiOptions | undefined = this._openApi): Record<string, any> {
		if (!options) throw new Error('[kratosjs] openApiDocument(): call panel.openapi({ info }) or pass options');
		const routes: OpenApiRoute[] = this._routes.map(route => ({
			method: route.method,
			path: route.admin ? `${this._basePath}${route.path}` : route.path,
			options: route.options,
			auth: route.admin
				? route.admin.auth
				: (route.options?.auth ??
					(route.options?.guard !== undefined ||
					route.options?.abilities !== undefined ||
					route.options?.freshAuth !== undefined
						? 'required'
						: undefined)),
			guards: this.openApiGuards(route.options?.guard),
		}));
		return buildOpenApiDocument(routes, options);
	}

	/** The guards a route accepts, for its OpenAPI security (the panel guard by default). */
	private openApiGuards(guard: string | string[] | undefined): OpenApiRoute['guards'] {
		const auth = this._auth;
		if (!auth) return undefined;
		const names = guardList(guard) ?? [auth.getPanelGuard()];
		return names.flatMap((name): NonNullable<OpenApiRoute['guards']> => {
			const resolved = auth.getGuard(name);
			if (!resolved) return [];
			return resolved.kind === 'session'
				? [{ name, kind: 'session' as const, cookie: resolved.cookieName }]
				: [{ name, kind: 'token' as const }];
		});
	}

	/**
	 * Run a function after every response of the panel's API and your routes: metrics,
	 * audit lines, … It gets the request, the reply (`statusCode`, `getHeader()`) and
	 * `{ statusCode, durationMs, error? }`. The response is already sent; an error thrown
	 * here is logged.
	 */
	onResponse(hook: OnResponseHook): this {
		this._responseHooks.push(hook);
		return this;
	}

	/**
	 * The logger core writes warnings and unexpected errors to, and the parent of every
	 * `req.log`. Default: the console. `false` silences it.
	 *
	 * @example
	 * ```typescript
	 * import pino from 'pino';
	 * const log = pino();
	 * panel.logger({
	 *   debug: (msg, fields) => log.debug(fields ?? {}, msg),
	 *   info: (msg, fields) => log.info(fields ?? {}, msg),
	 *   warn: (msg, fields) => log.warn(fields ?? {}, msg),
	 *   error: (msg, fields) => log.error(fields ?? {}, msg),
	 * });
	 * ```
	 */
	logger(logger: KratosLogger | false): this {
		this._logger = logger === false ? silentLogger : logger;
		setLogger(this._logger);
		return this;
	}

	/** The panel's logger (`panel.logger()`, else the console). */
	getLogger(): KratosLogger {
		return this._logger ?? coreLogger();
	}

	/** The header a trusted incoming request id is read from, if any. @internal */
	getRequestIdHeader(): string | undefined {
		const header = this._httpOptions.requestIdHeader;
		if (header === false) return undefined;
		if (typeof header === 'string') return header.toLowerCase();
		const trust = this._httpOptions.trustProxy;
		return trust !== undefined && trust !== false && trust !== 0 ? 'x-request-id' : undefined;
	}

	/**
	 * Whether the request id header is read only from a trusted proxy: true for the
	 * default (`trustProxy` set), false when the app named `requestIdHeader`. @internal
	 */
	requestIdFromTrustedProxyOnly(): boolean {
		return typeof this._httpOptions.requestIdHeader !== 'string';
	}

	/**
	 * Count a request in flight; while the panel is stopping, answer 503 instead and
	 * return undefined. @internal
	 */
	trackRequest(reply: KratosReply): (() => void) | undefined {
		if (this._shuttingDown) {
			reply.header('Connection', 'close');
			sendError(reply, new ServiceUnavailableError('The server is shutting down', { retryAfter: 5 }));
			return undefined;
		}
		this._inFlight += 1;
		let released = false;
		return () => {
			if (released) return;
			released = true;
			this._inFlight -= 1;
			if (this._inFlight === 0) this._drained?.();
		};
	}

	/** Requests being handled now. */
	getInFlightRequests(): number {
		return this._inFlight;
	}

	/** Run the `onResponse` hooks and write the access log line. @internal */
	async finishRequest(req: KratosRequest, reply: KratosReply, info: ResponseInfo): Promise<void> {
		for (const hook of this._responseHooks) {
			try {
				await hook(req, reply, info);
			} catch (error) {
				this.getLogger().error('onResponse hook failed', { error, requestId: req.id });
			}
		}
		if (this._httpOptions.accessLog) {
			this.getLogger().info('request', {
				method: req.method,
				path: req.path,
				status: info.statusCode,
				durationMs: info.durationMs,
				requestId: req.id,
				...(req.authUser?.id !== undefined ? { userId: req.authUser.id } : {}),
			});
		}
	}

	// ============================================================================
	// Database / ORM
	// ============================================================================

	/**
	 * Set the database adapter class to use for all resources
	 * Defaults to MikroOrmAdapter if not specified
	 * @param adapterClass - Database adapter class constructor
	 */
	databaseAdapter(adapterClass: AdapterClass): this {
		this._adapterClass = adapterClass;
		return this;
	}

	/**
	 * Get the database adapter class
	 */
	getDatabaseAdapter(): AdapterClass | undefined {
		return this._adapterClass;
	}

	/**
	 * Configure the MikroORM connection for the panel.
	 * Accepts either a MikroORM options object (the panel will call MikroORM.init() during start(),
	 * merging in all entities registered by resources and plugins) or an already-initialized
	 * MikroORM instance.
	 *
	 * @param config - MikroORM options object or MikroORM instance
	 * @param options - Panel-level ORM behavior:
	 *   - migrate: run pending migrations on start (default: true when migrations are configured)
	 *   - updateSchema: sync the database schema on start (useful in development / for MongoDB indexes)
	 *
	 * @example
	 * ```typescript
	 * import { MySqlDriver } from '@mikro-orm/mysql';
	 *
	 * panel.orm({
	 *     driver: MySqlDriver,
	 *     dbName: 'app',
	 *     user: 'root',
	 *     password: '',
	 * });
	 * ```
	 */
	orm(config: Record<string, any> | MikroORM, options?: OrmOptions): this {
		this._ormManager.configure(config, options);
		return this;
	}

	/**
	 * Get the MikroORM instance (available after start())
	 */
	getOrm(): MikroORM {
		return this._ormManager.getOrm();
	}

	/**
	 * Get the context-aware EntityManager (available after start()).
	 * Inside a request this resolves to the request-scoped fork.
	 */
	getEm(): EntityManager {
		return this._ormManager.getEm();
	}

	/**
	 * Get the configured database driver kind ('mongo' or 'sql').
	 * Available as soon as panel.orm() has been called, so plugins can build
	 * driver-specific entities and pick matching migrations during register().
	 */
	getDriverKind(): DriverKind {
		return this._ormManager.getDriverKind();
	}

	/**
	 * Register MikroORM entities with the panel (for plugins).
	 * Entities registered here are merged into the ORM configuration during start(),
	 * so plugins can ship their own models without touching the host app config.
	 *
	 * @param entities - Array of EntitySchema instances or entity classes
	 */
	registerEntities(entities: any[]): this {
		this._ormManager.registerEntities(entities);
		return this;
	}

	/**
	 * Register MikroORM migration classes with the panel (for plugins).
	 * Registered migrations are merged into the ORM's migrationsList and executed
	 * (in registration order) during start(), before any adapter is created.
	 * This allows plugins to create/modify database tables directly.
	 *
	 * @param migrations - Array of Migration classes (from @mikro-orm/migrations)
	 */
	registerMigrations(migrations: Array<new (...args: any[]) => any>): this {
		this._ormManager.registerMigrations(migrations);
		return this;
	}

	/**
	 * Pipeline step that creates a request-scoped MikroORM context (forked EntityManager).
	 * Applied automatically to panel routes and plugin-registered routes.
	 */
	ormContextStep(): KratosMiddleware {
		return this._ormManager.contextStep();
	}

	// ============================================================================
	// HTTP adapter
	// ============================================================================

	/**
	 * Set the HTTP adapter instance to run the server on.
	 * Required — install an adapter package (e.g. @maxal_studio/kratosjs-express)
	 * and pass an instance: `panel.httpAdapter(new ExpressAdapter())`.
	 */
	httpAdapter(adapter: KratosHttpAdapter): this {
		this._httpAdapter = adapter;
		return this;
	}

	/**
	 * Get the HTTP adapter instance
	 */
	getHttpAdapter(): KratosHttpAdapter | undefined {
		return this._httpAdapter;
	}

	/**
	 * Configure HTTP behavior passed to the adapter. Honoured by every official adapter.
	 *
	 * - `bodyLimit` — JSON body limit of every route without its own (default '1mb').
	 *   Raise it per route with `panel.route(method, path, { bodyLimit: '10mb' }, handler)`.
	 * - `uploadBodyLimit` — limit of the panel's media upload routes (default '50mb';
	 *   files travel as base64 JSON, about 4/3 of the file size).
	 * - `cors` — CORS policy (default `false`: no CORS headers; the admin client, Views
	 *   and the Vite dev server are same-origin). Give an allow-list for cross-origin
	 *   clients: `{ origin: ['https://app.example.com'], credentials: true }`.
	 */
	http(options: PanelHttpOptions): this {
		for (const key of ['bodyLimit', 'uploadBodyLimit'] as const) {
			if (options[key] !== undefined) parseByteSize(options[key]!); // fail fast on a typo
		}
		const next = { ...this._httpOptions, ...options };
		if (next.allowIps !== undefined && trustsEveryAddress(next.trustProxy)) {
			throw new Error(
				'[kratosjs] panel.http({ allowIps }) with trustProxy: true (or a /0 range) would let any client pass by sending ' +
					'X-Forwarded-For. Set trustProxy to the number of proxies in front of the app (e.g. 1) or ' +
					"their addresses (e.g. ['10.0.0.0/8']).",
			);
		}
		this._httpOptions = next;
		if (options.rateLimitStore) {
			// An outage of the shared store must not fail every sign-in: count in this process until it answers
			this._rateLimitStore = withMemoryFallback(options.rateLimitStore, (error, operation) =>
				this.getLogger().error('Rate-limit store failed; counting in this process until it answers', {
					error,
					operation,
				}),
			);
		}
		if ('trustProxy' in options) {
			this._trustProxyFn = options.trustProxy === undefined ? undefined : compileTrustProxy(options.trustProxy); // fails fast
		}
		if ('allowIps' in options) {
			this._allowIps =
				options.allowIps === undefined ? undefined : compileAddressList(options.allowIps, 'allowIps'); // fails fast
		}
		if ('securityHeaders' in options) this._securityHeaderSet = undefined;
		return this;
	}

	/**
	 * Whether `panel.http({ allowIps })` lets this (resolved) client address in; true when
	 * no allow-list is set. @internal
	 */
	isClientIpAllowed(ip: string | undefined): boolean {
		return !this._allowIps || (ip !== undefined && this._allowIps(ip));
	}

	/**
	 * The security headers the panel sends: `api` on every response, `document` on HTML
	 * documents and `admin` on the admin shell on top (`panel.http({ securityHeaders })`). Resolved at start(), when
	 * NODE_ENV and the media adapters are known. @internal
	 */
	getSecurityHeaderSet(): SecurityHeaderSet {
		if (!this._securityHeaderSet) {
			const option = this._httpOptions.securityHeaders;
			const imgOrigins = this.media.getAdapters().flatMap(adapter => adapter.getContentOrigins());
			this._securityHeaderSet = {
				api: resolveSecurityHeaders(option),
				// Relaxed for Vite exactly while its dev server serves the pages (set by start())
				document: resolveDocumentSecurityHeaders(option, { imgOrigins, development: this._devServer }),
				admin: resolveDocumentSecurityHeaders(option, {
					imgOrigins,
					adminClient: true,
					development: this._devServer,
				}),
			};
		}
		return this._securityHeaderSet;
	}

	/**
	 * The compiled `panel.http({ trustProxy })` setting, or undefined when unset (then
	 * `req.ip` is whatever the adapter reports for the connection). @internal
	 */
	getTrustProxyFn(): TrustProxyFn | undefined {
		return this._trustProxyFn;
	}

	/**
	 * Origins allowed to send cookie-authenticated writes besides this site: the CORS
	 * allow-list (`panel.http({ cors: { origin: [...], credentials: true } })`). @internal
	 */
	getTrustedOrigins(): string[] | '*' {
		const cors = this._httpOptions.cors;
		if (!cors || !cors.credentials) return [];
		if (cors.origin === true) return '*';
		if (typeof cors.origin === 'string') return [cors.origin];
		return Array.isArray(cors.origin) ? cors.origin : [];
	}

	/**
	 * A 32-byte key for `purpose`, derived from the app secret (`panel.auth({ secret })`):
	 * `HMAC-SHA256(secret, "kratosjs:key:<purpose>")`, byte-identical to 4.x for the same
	 * secret. For plugins that encrypt or sign their own data (the 2FA plugin's secrets at rest)
	 * without handling the secret itself. Changing the secret changes every derived key: keep
	 * the old one as a previous secret (`secret: [current, previous]`) and read with
	 * {@link deriveKeys}.
	 */
	deriveKey(purpose: string): Buffer {
		return this.deriveKeys(purpose)[0];
	}

	/** {@link deriveKey} for the current secret, then each previous secret (to read old data). */
	deriveKeys(purpose: string): Buffer[] {
		if (!purpose) throw new Error('[kratosjs] deriveKey() needs a purpose.');
		if (!this._authKeys) {
			throw new Error('[kratosjs] deriveKey() needs panel.auth({ secret }) to derive from.');
		}
		return this._authKeys.keys(purpose);
	}

	/**
	 * The answer for an error, shaped by `panel.http({ formatError })`: status, headers and
	 * body. Adapters and plugins use it so every error looks the same.
	 */
	errorResponse(error: unknown, req?: KratosRequest): ErrorResponse {
		return buildErrorResponse(error, {
			formatter: this._httpOptions.formatError,
			req,
			log: info =>
				this.getLogger().error('Unhandled error', {
					error: info.error,
					...(req ? { method: req.method, path: req.path } : {}),
					...(info.requestId ? { requestId: info.requestId } : {}),
				}),
		});
	}

	/** The rate-limit store (`panel.http({ rateLimitStore })`). */
	getRateLimitStore(): RateLimitStore {
		return this._rateLimitStore;
	}

	/** The upload routes' body limit (`panel.http({ uploadBodyLimit })`). @internal */
	getUploadBodyLimit(): string {
		return this._httpOptions.uploadBodyLimit ?? DEFAULT_UPLOAD_BODY_LIMIT;
	}

	/**
	 * Configure the admin SPA client. `false` disables serving it (headless / API-only
	 * deployments and tests); `true` re-enables it. With options, `distDir` is the folder of
	 * the production bundle, absolute or relative to `process.cwd()` (default
	 * `dist/admin-client`, else `dist/admin`), as built by `kratosjs build-admin --out-dir`.
	 *
	 * @example panel.adminClient({ distDir: path.join(__dirname, '../dist/admin-client') })
	 */
	adminClient(options: boolean | { enabled?: boolean; distDir?: string }): this {
		if (typeof options === 'boolean') {
			this._serveAdminClient = options;
			return this;
		}
		this._serveAdminClient = options.enabled ?? true;
		if (options.distDir !== undefined) this._adminClientDistDir = options.distDir;
		return this;
	}

	/** Throw a descriptive error when no HTTP adapter was configured. */
	private requireHttpAdapter(): KratosHttpAdapter {
		if (!this._httpAdapter) {
			throw new Error(
				'[kratosjs] No HTTP adapter configured.\n' +
					'Install one:  npm install @maxal_studio/kratosjs-express\n' +
					'Then configure it:\n' +
					"  import { ExpressAdapter } from '@maxal_studio/kratosjs-express';\n" +
					'  panel.httpAdapter(new ExpressAdapter());',
			);
		}
		return this._httpAdapter;
	}

	/**
	 * Serve bundled branding assets when the app has not mounted its own `/assets` directory.
	 */
	private mountDefaultAssetsIfNeeded(): void {
		// The bundled branding is the admin client's; a views-only site has none
		if (this._viewsOnly || this._staticMounts.some(mount => mount.urlPath === '/assets')) {
			return;
		}

		const assetsDir = path.join(__dirname, '..', 'assets');
		this.useStatic('/assets', assetsDir);
	}

	/**
	 * Get the framework-native server instance (escape hatch).
	 * With the express adapter this is the Express app — use it to register raw
	 * framework routes/middleware that need more than the neutral API.
	 * @example const app = panel.getServer<Express>();
	 */
	getServer<T = unknown>(): T {
		return this.requireHttpAdapter().getNative<T>();
	}

	/**
	 * @deprecated Use {@link getServer} instead.
	 */
	getApp(): any {
		return this.getServer();
	}

	/**
	 * Answer requests that match nothing — no route, static file or admin SPA path — with
	 * your own handler, e.g. a 404 page rendered as a view. It runs like a `panel.route()`
	 * handler (request context, view-capable reply) with the status preset to `404`
	 * (`reply.view()` defaults to 404 too). Paths under the API base path keep the JSON
	 * 404 API clients expect.
	 *
	 * @example
	 * ```typescript
	 * panel.notFound((req, reply) => reply.view('errors/NotFound', { path: req.path }));
	 * ```
	 */
	notFound(...handlers: [...KratosMiddleware[], KratosRouteFn]): this {
		const fns = handlers.filter(h => typeof h === 'function') as KratosRouteFn[];
		if (fns.length === 0) throw new Error('[kratosjs] notFound() needs a handler function');
		this._notFoundRoute = { method: 'GET', path: '/*', handlers: fns, source: 'app' };
		this._notFoundHandler = undefined;
		return this;
	}

	/**
	 * The error page for errors thrown by `panel.route()` routes when the request wants a
	 * page (a browser navigation, or a client-router visit). Pass a view component — it
	 * gets the props `{ status, message, code? }` — or a handler
	 * `(req, reply, { status, message, code, error }) => reply.view(...)`. The answer keeps
	 * the error's status. A thrown `404` (`NotFoundError`) renders {@link notFound} first
	 * when it is set.
	 *
	 * `message` follows the API's rule: an `HttpError`'s (or `ValidationError`'s) own
	 * message, otherwise `'Internal server error'` (the raw message only with
	 * `NODE_ENV=development`). Without an error view a browser gets a plain HTML error
	 * page; API routes (`adminRoute`) and requests that don't ask for HTML keep the JSON
	 * error.
	 *
	 * @example
	 * ```typescript
	 * panel.errorView('errors/Error');
	 * panel.route('get', '/posts/:slug', async (req, reply) => {
	 *   const post = await findPost(req.params.slug);
	 *   if (!post) throw new NotFoundError('No such post'); // → panel.notFound(), else errors/Error with 404
	 *   return reply.view('blog/Show', { post });
	 * });
	 * ```
	 */
	errorView(view: string | ErrorViewHandler | false): this {
		this._errorView = view === false ? undefined : view;
		return this;
	}

	/** The configured error view (see {@link errorView}). */
	getErrorView(): string | ErrorViewHandler | undefined {
		return this._errorView;
	}

	/**
	 * Answer with the {@link notFound} handler; false (nothing sent) when none is set.
	 * Used for unmatched paths and for a `404` thrown by a view route. @internal
	 */
	async renderNotFound(req: KratosRequest, reply: KratosReply): Promise<boolean> {
		if (!this._notFoundRoute) return false;
		this._notFoundHandler ??= composeRoute(this, this._notFoundRoute, { defaultStatus: 404, notFound: true });
		await this._notFoundHandler(req, reply);
		// A static page does not answer a client-router write (see ViewService): the caller does
		return reply.sent;
	}

	/** The adapter's last-resort handler (see {@link notFound}). @internal */
	private buildNotFoundHandler(): KratosHandler {
		const apiNotFound: KratosHandler = async (req, reply) => {
			sendError(reply, new NotFoundError(`Cannot ${req.method} ${req.path}`), req);
		};
		if (!this._notFoundRoute) return withRequestLifecycle(this, apiNotFound);
		const basePath = this._basePath;
		return withRequestLifecycle(this, async (req, reply) => {
			const underApi = req.path === basePath || req.path.startsWith(`${basePath}/`);
			markAnsweringError(req);
			if (underApi || !(await this.renderNotFound(req, reply))) await apiNotFound(req, reply);
		});
	}

	/**
	 * Register a route. This is the single route primitive for public views, custom
	 * API endpoints, and admin routes.
	 *
	 * By default the route is **bare and public**: the path is top-level (NOT
	 * base-path-prefixed) and there is no forced auth. Every handler receives a
	 * view-capable reply, so it may call `reply.view(component, props)` to render a
	 * React page, or `reply.json()` / `reply.html()`. All but the last handler act as
	 * middleware (they receive `next`).
	 *
	 * **Custom routes are public**: no auth runs unless you ask for it. Pass
	 * `{ auth: 'required' }` (401 without a valid token) or `{ auth: 'optional' }` as a
	 * route option, or use the middleware below.
	 *
	 * Opt into cross-cutting concerns with exported middleware:
	 * - `adminRoute(panel)` — make it an admin/API route (prefix basePath + require auth)
	 * - `requireAuth(panel)` / `optionalAuth(panel)` — auth without prefixing
	 * - `viewAuth(panel)` — HTML-aware auth for protected pages
	 * - `csrfProtection(panel)` — CSRF check on non-GET
	 *
	 * Routes are buffered and registered during start(), BEFORE the panel's own routes.
	 *
	 * @example
	 * ```typescript
	 * import { adminRoute, viewAuth } from '@maxal_studio/kratosjs';
	 *
	 * // Public SSR page
	 * panel.route('get', '/posts/:slug', (req, reply) => reply.view('blog/Show', { slug: req.params.slug }));
	 * // Protected page (redirects to login when signed out)
	 * panel.route('get', '/account', viewAuth(panel), (req, reply) => reply.view('Account'));
	 * // Admin API endpoint at `${basePath}/reindex`
	 * panel.route('post', '/reindex', adminRoute(panel), (req, reply) => reply.json({ ok: true }));
	 * ```
	 */
	route(method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, handler: KratosRouteFn): this;
	route<const S extends RouteSchema>(
		method: 'get' | 'post' | 'put' | 'patch' | 'delete',
		path: string,
		options: RouteOptions<S> & { schema: S },
		...handlers: [...KratosMiddleware[], KratosRouteFn<SchemaRequest<S>>]
	): this;
	route(
		method: 'get' | 'post' | 'put' | 'patch' | 'delete',
		path: string,
		options: RouteOptions,
		...handlers: [...KratosMiddleware[], KratosRouteFn]
	): this;
	route(
		method: 'get' | 'post' | 'put' | 'patch' | 'delete',
		path: string,
		...handlers: [...(KratosMiddleware | RouteOptions)[], KratosRouteFn]
	): this;
	// Variadic tuple: zero-or-more middleware then the terminal handler. Typing the LAST
	// element as KratosRouteFn lets TypeScript infer the handler's (req, reply) params
	// even when middleware is passed before it.
	route(
		method: 'get' | 'post' | 'put' | 'patch' | 'delete',
		path: string,
		...handlers: [...KratosMiddleware[], KratosRouteFn]
	): this;
	route(method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, ...handlers: any[]): this {
		if (handlers.length === 0) {
			throw new Error(`[kratosjs] route('${method}', '${path}') needs at least one handler`);
		}

		// An options object may sit anywhere before the handler:
		// route(method, path, { bodyLimit }, ...handlers) or route(method, path, adminRoute(panel), { … }, handler)
		let options: RouteOptions | undefined;
		handlers = handlers.filter(h => {
			if (h && typeof h === 'object' && !Array.isArray(h)) {
				options = { ...options, ...(h as RouteOptions) };
				return false;
			}
			return true;
		});
		if (options?.bodyLimit !== undefined) parseByteSize(options.bodyLimit); // fail fast on a typo
		assertPortableRoutePath(path);
		const where = `route('${method}', '${path}')`;
		if (options?.schema) assertRouteSchema(options.schema, where);
		const limits = options?.rateLimit === undefined ? [] : [options.rateLimit].flat();
		limits.forEach(rule => assertRateLimit(rule, where));
		if (options?.body !== undefined && options.body !== 'json' && options.body !== 'form') {
			throw new Error(`[kratosjs] route('${method}', '${path}'): body must be 'json' or 'form'`);
		}
		if (options?.auth !== undefined && options.auth !== 'required' && options.auth !== 'optional') {
			throw new Error(`[kratosjs] route('${method}', '${path}'): auth must be 'required' or 'optional'`);
		}
		if (options?.guard !== undefined) guardList(options.guard); // fail fast on a bad value
		if (
			options?.abilities !== undefined &&
			(!Array.isArray(options.abilities) || options.abilities.some(a => typeof a !== 'string' || a === ''))
		) {
			throw new Error(`[kratosjs] route('${method}', '${path}'): abilities must be a list of ability names`);
		}

		// Detect and strip the adminRoute() marker; it drives prefixing + auth.
		let admin: AdminRouteConfig | undefined;
		const realHandlers: KratosRouteFn[] = [];
		for (const h of handlers) {
			const marker = readAdminRouteMarker(h);
			if (marker) {
				admin = marker;
				continue;
			}
			realHandlers.push(h as KratosRouteFn);
		}
		if (realHandlers.length === 0) {
			throw new Error(`[kratosjs] route('${method}', '${path}') needs a handler function`);
		}
		// Before the handler: IP limits, auth, user limits, then validation
		const counter = (index: number) => `${method.toUpperCase()} ${path}${limits.length > 1 ? `#${index}` : ''}`;
		const beforeAuth = limits
			.map((rule, index) => ({ rule, index }))
			.filter(({ rule }) => (rule.by ?? 'ip') === 'ip')
			.map(({ rule, index }) => routeRateLimitStep(rule, counter(index)));
		const afterAuth: KratosMiddleware[] = limits
			.map((rule, index) => ({ rule, index }))
			.filter(({ rule }) => (rule.by ?? 'ip') !== 'ip')
			.map(({ rule, index }) => routeRateLimitStep(rule, counter(index)));
		if (options?.freshAuth !== undefined) {
			assertFreshAuthOptions(options.freshAuth);
			afterAuth.unshift(requireFreshAuth(this, options.freshAuth));
		}
		if (options?.schema && (options.schema.params || options.schema.query || options.schema.body)) {
			afterAuth.push(validateRequestStep(options.schema));
		}
		// `guard`, `abilities` or `freshAuth` alone mean a signed-in user is required
		const authMode =
			options?.auth ??
			(options?.guard !== undefined || options?.abilities !== undefined || options?.freshAuth !== undefined
				? 'required'
				: undefined);
		const authOptions = {
			...(options?.guard !== undefined ? { guard: options.guard } : {}),
			...(options?.abilities !== undefined ? { abilities: options.abilities } : {}),
		};
		let routeAuth: KratosMiddleware[] = [];
		if (authMode) {
			if (admin) {
				admin = { ...admin, ...authOptions, auth: authMode, failClosed: authMode === 'required' };
			} else {
				routeAuth = [
					authMode === 'required' ? requireAuth(this, authOptions) : optionalAuth(this, authOptions),
				];
			}
		}
		// panel.use(mw, { after: 'auth' }) right after the route's auth (read at request time, so
		// a use() call after this route still counts)
		realHandlers.unshift(...([...beforeAuth, ...routeAuth, this.afterAuthUseStep(), ...afterAuth] as any[]));

		this._routes.push({
			method: method.toUpperCase() as HttpMethod,
			path: path.startsWith('/') ? path : `/${path}`,
			handlers: realHandlers,
			admin,
			source: this._registeringPlugins ? 'plugin' : 'app',
			...(options ? { options } : {}),
		});
		return this;
	}

	/**
	 * @deprecated Use {@link route} with the `adminRoute(panel)` middleware instead:
	 * `panel.route(method, path, adminRoute(panel), ...handlers)`. Kept for backward
	 * compatibility — registers a base-path-prefixed, auth-required admin route.
	 */
	registerRoute(
		method: 'get' | 'post' | 'put' | 'patch' | 'delete',
		path: string,
		...handlers: KratosRouteHandler[]
	): this {
		if (handlers.length === 0) {
			throw new Error(`[kratosjs] registerRoute('${method}', '${path}') needs at least one handler`);
		}
		// Cast through the implementation signature: a spread array can't satisfy the
		// "last element is the handler" tuple overload, but at runtime it is exactly that.
		(this.route as (m: typeof method, p: string, ...h: unknown[]) => this)(
			method,
			path,
			adminRoute(this),
			...handlers,
		);
		return this;
	}

	/**
	 * Serve static files from a directory. Buffered and mounted during start().
	 * @param path - URL path to serve files from
	 * @param directory - Directory path to serve files from
	 * @param options - `untrusted`: the folder holds user uploads (nosniff, sandbox CSP);
	 * `immutable`: every file is named by its content hash (served with a year-long
	 * immutable `Cache-Control`)
	 */
	useStatic(path: string, directory: string, options: { untrusted?: boolean; immutable?: boolean } = {}): this {
		this._staticMounts.push({
			urlPath: path,
			directory,
			...(options.untrusted ? { untrusted: true } : {}),
			...(options.immutable ? { immutable: true } : {}),
		});
		return this;
	}

	// ============================================================================
	// Views (SSR public pages)
	// ============================================================================

	/**
	 * Configure (or disable) the Views system —  React-only SSR layer
	 * for building public, SEO-ready pages that live OUTSIDE the admin panel. Register
	 * pages with {@link route} + `reply.view(...)`.
	 *
	 * **Views are enabled by default** — you do NOT need to call this to use
	 * `reply.view(...)`. The SSR machinery activates automatically when the app has the
	 * views client present (the `views.html` + `src/views/*` files in development, or a
	 * `dist/views` build in production). Call this only to:
	 * - pass config: `panel.views({ loginPath: '/login' })`, or
	 * - force activation (auto-scaffolding the client in dev): `panel.views()`, or
	 * - disable entirely: `panel.views(false)`.
	 *
	 * @example
	 * ```typescript
	 * // No views() call needed — just register a route that renders a view:
	 * panel.route('get', '/', (req, reply) => reply.view('Home', { title: 'Welcome' }));
	 * ```
	 */
	views(config: ViewsConfig | false = {}): this {
		if (config === false) {
			this._viewsDisabled = true;
			return this;
		}
		this._viewsDisabled = false;
		this._viewsExplicit = true;
		this._viewsConfig = { ...this._viewsConfig, ...config };
		this._resolvedViewsConfig = undefined; // recompute on next access
		return this;
	}

	/** True unless views were disabled via `views(false)`. */
	isViewsEnabled(): boolean {
		return !this._viewsDisabled;
	}

	/**
	 * Whether to boot the views machinery during start(): only when enabled AND the
	 * app actually has the client present (so API-only apps neither crash in prod nor
	 * get scaffolded noise in dev) — or when `views()` was called explicitly.
	 */
	private shouldActivateViews(mode: 'development' | 'production'): boolean {
		if (!this.isViewsEnabled()) {
			return false;
		}
		const cwd = process.cwd();
		if (mode === 'production') {
			const cfg = this.getResolvedViewsConfig();
			const serverDir = path.join(cwd, 'dist', 'views', 'server');
			const built =
				fs.existsSync(path.join(cwd, 'dist', 'views', 'client', cfg.template)) &&
				(fs.existsSync(path.join(serverDir, 'entry-server.mjs')) ||
					fs.existsSync(path.join(serverDir, 'entry-server.js')));
			// Explicit views() with no build → still activate so initProd throws a clear
			// "run build:views" error; default (implicit) with no build → stay dormant.
			return built || this._viewsExplicit;
		}
		return hasViewsClientEntry(cwd) || this._viewsExplicit;
	}

	/**
	 * Register a function contributing props merged into EVERY view render (like
	 * Shared data). Core already shares `{ auth, locale, csrf }`.
	 */
	viewShare(fn: ViewShareFn): this {
		this._viewShare.push(fn);
		return this;
	}

	/** The functions registered via {@link viewShare} (used by ViewService). */
	getViewShareFns(): ViewShareFn[] {
		return this._viewShare;
	}

	/**
	 * Set site-wide **public metadata** for SEO on public pages. The common SEO fields
	 * (`title`, `description`, `keywords`) are first-class ({@link PublicMetadata}); extra
	 * fields are allowed. Pass an object, or a function of the request for per-locale /
	 * per-tenant values. **`title` defaults to the panel title (`.title(...)`)** when omitted.
	 *
	 * Once set, the resolved object is auto-populated on `req.publicMetadata` for every
	 * `panel.route()` handler (no middleware needed), is resolvable anywhere via
	 * {@link resolvePublicMetadata}, and is exposed to view components as the
	 * `publicMetadata` shared prop.
	 *
	 * @example
	 * ```typescript
	 * panel.publicMetadata({ description: 'We make things', keywords: 'acme, widgets' });
	 * // title falls back to panel.title(); or set it explicitly / per-request:
	 * panel.publicMetadata(req => ({ title: req.query.tenant === 'x' ? 'X' : 'Acme' }));
	 * ```
	 */
	publicMetadata(data: PublicMetadata | ((req: KratosRequest) => PublicMetadata | Promise<PublicMetadata>)): this {
		this._publicMetadata = data;
		return this;
	}

	/** The raw public-metadata config (undefined when not set). */
	getPublicMetadata():
		| PublicMetadata
		| ((req: KratosRequest) => PublicMetadata | Promise<PublicMetadata>)
		| undefined {
		return this._publicMetadata;
	}

	/**
	 * Resolve the configured public metadata for a request. `title` defaults to the panel
	 * title when the config omits it. Empty object when nothing is configured.
	 */
	async resolvePublicMetadata(req: KratosRequest): Promise<PublicMetadata> {
		const config = this._publicMetadata;
		if (!config) return {};
		const base = typeof config === 'function' ? await config(req) : config;
		const title = base.title ?? this.getTitle();
		return title !== undefined ? { ...base, title } : base;
	}

	/** The resolved Views config (defaults applied). Safe to call even before views() is enabled. */
	getResolvedViewsConfig(): ResolvedViewsConfig {
		if (!this._resolvedViewsConfig) {
			this._resolvedViewsConfig = this.resolveViewsConfig();
		}
		return this._resolvedViewsConfig;
	}

	private resolveViewsConfig(): ResolvedViewsConfig {
		const c = this._viewsConfig ?? {};
		const panelPrefix = this._panelPath === '/' ? '' : this._panelPath;
		return {
			template: c.template ?? 'views.html',
			assetsBase: c.assetsBase ?? '/views/',
			loginPath: c.loginPath ?? `${panelPrefix}/login`,
			csrf: c.csrf ?? true,
			...(c.guard !== undefined ? { guard: Array.isArray(c.guard) ? [...c.guard] : [c.guard] } : {}),
			version: c.version,
			htmlLang: c.htmlLang,
		};
	}

	/** The session guards views use (`views({ guard })`, default the panel guard). @internal */
	getViewGuards(): string[] {
		const configured = this.getResolvedViewsConfig().guard;
		if (configured) return configured;
		return this._auth ? [this._auth.getPanelGuard()] : [];
	}

	/** Why {@link getViewService} has no service, for its error. */
	private inactiveViewsReason(): string {
		if (!this.isViewsEnabled()) return 'they were turned off with panel.views(false).';
		if (!this._routeTable) return 'the view service starts with panel.start().';
		if (process.env.NODE_ENV === 'production') {
			return (
				`NODE_ENV=production and there is no views build at ${path.join(process.cwd(), 'dist', 'views')}. ` +
				'Run "npm run build:views" before starting.'
			);
		}
		return 'the app has no views client (views.html, src/views/entry-server.tsx). Call panel.views() to scaffold it.';
	}

	/** The Views service (available after start() when views are enabled). */
	getViewService(): ViewService {
		if (!this._viewService) {
			throw new Error(`[kratosjs] Views are not active: ${this.inactiveViewsReason()}`);
		}
		return this._viewService;
	}

	/**
	 * Get all registered routes (exact — read from the core route table).
	 */
	getRegisteredRoutes(): Array<{ method: string; path: string }> {
		const table = this._routeTable ?? this.getRouteTable();
		return table.map(route => ({ method: route.method, path: route.path }));
	}

	// ============================================================================
	// Custom components
	// ============================================================================

	/**
	 * Register a custom block component type name (e.g., 'live-sessions').
	 * The matching React component is provided by the plugin's client manifest
	 * and bundled by the app's admin client build.
	 */
	registerCustomBlock(name: string): this {
		this._customBlocks.add(name);
		return this;
	}

	/**
	 * Register a custom field component type name (e.g., 'star-rating').
	 */
	registerCustomField(name: string): this {
		this._customFields.add(name);
		return this;
	}

	/**
	 * Register a custom column component type name (e.g., 'star-rating').
	 */
	registerCustomColumn(name: string): this {
		this._customColumns.add(name);
		return this;
	}

	/**
	 * Register a custom widget component type name (e.g., 'card').
	 */
	registerCustomWidget(name: string): this {
		this._customWidgets.add(name);
		return this;
	}

	/**
	 * Register a custom validation rule into the shared validation engine.
	 *
	 * The rule becomes available to both the backend `SchemaValidator` and (when
	 * the plugin also ships it in its client manifest) the React `useValidation`
	 * hook — the same `RuleDefinition` object can be authored once and referenced
	 * from both entries.
	 *
	 * @example
	 * panel.registerValidationRule('phone', {
	 *   validate: ({ value }) => /^\+?[0-9 ]{7,}$/.test(String(value)),
	 *   message: ({ label, field }) => `${label || field} must be a phone number`,
	 * });
	 */
	registerValidationRule(name: string, definition: Omit<RuleDefinition, 'name'>): this {
		ValidationEngine.register({ ...definition, name });
		return this;
	}

	/**
	 * Register an exporter for a given format (e.g. 'csv'), used by the core
	 * `POST /:resource/export` endpoint. Registered by export plugins.
	 */
	registerExporter(format: string, exporter: Exporter): this {
		this._exporters.set(format, exporter);
		return this;
	}

	/**
	 * Get the exporter registered for a format, if any.
	 */
	getExporter(format: string): Exporter | undefined {
		return this._exporters.get(format);
	}

	/**
	 * Get the registered custom component type names.
	 * Used when building panel metadata.
	 */
	getCustomComponents(): {
		blocks: Set<string>;
		fields: Set<string>;
		columns: Set<string>;
		widgets: Set<string>;
	} {
		return {
			blocks: this._customBlocks,
			fields: this._customFields,
			columns: this._customColumns,
			widgets: this._customWidgets,
		};
	}

	// ============================================================================
	// Lifecycle
	// ============================================================================

	/**
	 * Register plugins with the panel.
	 * Plugins are registered during start() after all configuration is complete
	 * but before routes are mounted, giving them access to all panel features.
	 * Accepts plugin classes (instantiated with no arguments) or pre-configured
	 * plugin instances (for plugins that take options).
	 *
	 * @example
	 * ```typescript
	 * panel.plugins([
	 *     LoggingPlugin,                                  // class
	 *     new DashboardPlugin({ widgetResources: [...] }) // configured instance
	 * ]);
	 * ```
	 */
	plugins(plugins: Array<Plugin | (new () => Plugin)>): this {
		this._plugins = plugins;
		return this;
	}

	/**
	 * Run every plugin's `register()` once (start() and work() both need it). When one failed, every
	 * later call fails with the same error: the panel never runs without that plugin and those after
	 * it. They can't register a second time (resources, routes and hooks of the first run are in
	 * place), so a panel that failed here has to be built anew.
	 */
	private registerPlugins(): Promise<void> {
		this._pluginsRegistered ??= this.runPluginRegistration();
		return this._pluginsRegistered;
	}

	private async runPluginRegistration(): Promise<void> {
		// Plugins can register resources, entities, migrations, and routes at this point.
		// The flag routes plugin `registerTranslations` calls into the plugin bucket
		// so app-level translations always win over them.
		this._registeringPlugins = true;
		for (const pluginOrClass of this._plugins) {
			const plugin = typeof pluginOrClass === 'function' ? new pluginOrClass() : pluginOrClass;
			try {
				this._pluginInstances.push(plugin);
				const result = plugin.register(this);
				// Handle async registration
				if (result instanceof Promise) {
					await result;
				}
			} catch (error) {
				// Fail closed: a plugin that didn't register (permissions, two-factor, …) must
				// not leave the panel running without it
				this._registeringPlugins = false;
				const name = plugin.getName?.() ?? 'unknown';
				const failure = new Error(
					`[kratosjs] Plugin "${name}" failed to register: ${(error as Error)?.message ?? error}`,
				);
				(failure as { cause?: unknown }).cause = error;
				throw failure;
			}
		}
		this._registeringPlugins = false;
	}

	/**
	 * Start the HTTP server
	 * @param port - Port number to listen on
	 * @param callback - Optional callback function called when server starts
	 */
	async start(port: number, callback?: () => void): Promise<void> {
		const adapter = this.requireHttpAdapter();
		this._shuttingDown = false;

		// 1. Register all plugins (after all configuration is complete, before ORM init)
		await this.registerPlugins();
		this.prepareJobs();

		// The OpenAPI document, built once on first request (every route is known by then)
		const openApi = this._openApi;
		if (openApi && openApi.path !== false) {
			let document: Record<string, any> | undefined;
			this.route('get', openApi.path ?? '/openapi.json', (_req, reply) => {
				document ??= this.openApiDocument(openApi);
				reply.header('Cache-Control', 'no-cache');
				reply.json(document);
			});
		}

		// Without auth() the panel's whole API is open: fine while developing, refused in
		// production unless the app says so with panel.auth(false)
		if (!this._auth && !this._authDisabled && !this._viewsOnly && process.env.NODE_ENV === 'production') {
			throw new Error(
				'[kratosjs] NODE_ENV=production and panel.auth() is not configured: the admin API would be open to anyone. ' +
					'Configure panel.auth({ secret, users }), or call panel.auth(false) if the panel has no sign-in on purpose.',
			);
		}
		// MemoryAuthStore keeps sessions in this process: tests and development only
		const authStore = this._auth?.getStore();
		if (authStore instanceof MemoryAuthStore && !isMemoryStoreAllowed()) {
			throw new Error(
				'[kratosjs] auth({ store: new MemoryAuthStore() }) is for tests and development (NODE_ENV=development or test): ' +
					'every restart would sign everyone out. Leave `store` out to keep sessions in the database.',
			);
		}

		if (this._auth) this.checkOAuthServer(this._auth);

		// OAuth without redirectUri builds the callback URL from the request's Host header:
		// behind a proxy that rewrites it, or with a forged Host, the provider gets the wrong one
		if (this._auth && process.env.NODE_ENV === 'production') {
			for (const method of this._auth.getMethods()) {
				const internals = oauthInternals(method);
				if (internals && !internals.redirectUri) {
					this.getLogger().warn(
						`[kratosjs] NODE_ENV=production and the OAuth method "${internals.name}" has no redirectUri: ` +
							'its callback URL is built from the Host header of each request. Set redirectUri to the ' +
							'callback URL registered at the provider (https://<your host><basePath>/auth/oauth/' +
							`${internals.name}/callback).`,
					);
				}
			}
		}

		// Build the merged server i18n instance (core → plugins → app) now that all
		// plugin catalogs are registered, and wire it to the global server `t()`.
		this.buildServerI18n();

		// 2. Initialize the ORM with all entities (resources + plugins), run migrations,
		// create adapters, and run plugin boot hooks (seeding)
		await this.initializeOrm();
		// After the plugins' boot(): they may register the onReveal hook a masked field needs
		this.masking.assertConfiguration();
		for (const registered of this._resources.values()) assertLinks(this, registered);
		await this.bootJobs();

		// Expired sessions, tokens and codes leave the auth store at start and every 24 hours
		if (authStore && !this._authPrune) this._authPrune = scheduleAuthStorePrune(authStore);
		const grants = this._auth?.oauthServer?.store;
		if (grants && !this._oauthServerPrune) {
			this._oauthServerPrune = scheduleAuthStorePrune({
				prune: async now => {
					await grants.prune(now);
					return { sessions: 0, tokens: 0, codes: 0 };
				},
			});
		}

		// 3. Drive the HTTP adapter: init → static mounts → routes → admin SPA → listen.
		// The route table is built now, after all configuration (including plugins).
		this.mountDefaultAssetsIfNeeded();

		// Views: enabled by default, but the machinery only boots when the app actually
		// has the client present (or views() was called explicitly) — so API-only apps
		// neither crash in prod nor get scaffolded noise in dev.
		const viewsMode = runtimeMode();
		if (this.shouldActivateViews(viewsMode)) {
			const viewsConfig = this.getResolvedViewsConfig();
			this._viewService = new ViewService(this, viewsConfig, { mode: viewsMode });
			if (viewsMode === 'production') {
				// Load the build now: a missing or broken build fails start() before the
				// adapter binds anything, not the first request
				await this._viewService.initProd();
				const assetsMount = `${viewsConfig.assetsBase.replace(/\/+$/, '')}/assets`;
				// Vite names every built asset by its content hash
				this.useStatic(assetsMount, path.join(process.cwd(), 'dist', 'views', 'client', 'assets'), {
					immutable: true,
				});
			} else {
				scaffoldViewsClient(process.cwd());
			}
		} else if (viewsMode === 'production' && this.isViewsEnabled() && hasViewsClientEntry(process.cwd())) {
			// The app has views but no build: every reply.view() would fail per request
			this.getLogger().warn(
				`NODE_ENV=production and this app has views (views.html, src/views/entry-server.tsx) ` +
					`but no views build at ${path.join(process.cwd(), 'dist', 'views')}: every reply.view() ` +
					'will fail. Run "npm run build:views" before starting, call panel.views() to make a missing ' +
					'build fail start(), or panel.views(false) if the app renders no views.',
			);
		}

		const cors = this._httpOptions.cors ?? false;
		if (cors && cors.origin === true && cors.credentials && process.env.NODE_ENV === 'production') {
			this.getLogger().warn(
				'panel.http({ cors: { origin: true, credentials: true } }) lets ANY website make ' +
					"authenticated requests with your users' cookies. Use an allow-list: " +
					"cors: { origin: ['https://app.example.com'], credentials: true }.",
			);
		}

		this.assertMediaBucketsExist();
		this.configureLocalPrivateFiles();
		const allowIps = this._httpOptions.allowIps; // http() refused it with trustProxy: true
		// The admin SPA is served when enabled; in development an ACTIVATED Views system
		// also needs the shared Vite dev server, so create it (with the SPA fallback off)
		// even when the admin client is disabled.
		const viewsNeedDevServer = this._viewService !== undefined && viewsMode === 'development';
		// viewsOnly(): never the admin client (no shell, no catch-all), only the views dev server
		const serveAdminClient = this._serveAdminClient && !this._viewsOnly;
		// The document CSP lets Vite's scripts, websocket and worker through exactly when its
		// dev server serves the pages: the same rule (runtimeMode) the admin SPA and views use
		this._devServer = (serveAdminClient && viewsMode === 'development') || viewsNeedDevServer;
		this._securityHeaderSet = undefined; // NODE_ENV and the media adapters as they are now
		const securityHeaders = this.getSecurityHeaderSet();
		this._routeTable = this.getRouteTable();

		await adapter.init({
			panel: this,
			basePath: this._basePath,
			panelPath: this._panelPath,
			bodyLimit: this._httpOptions.bodyLimit ?? DEFAULT_BODY_LIMIT,
			cors: this._httpOptions.cors ?? false,
			securityHeaders: securityHeaders.api,
			...(allowIps !== undefined ? { clientAllowed: compileClientFilter(allowIps, this._trustProxyFn) } : {}),
			trustProxy: this._httpOptions.trustProxy,
			notFound: this.buildNotFoundHandler(),
			customNotFound: this._notFoundRoute !== undefined,
			server: {
				host: this._httpOptions.host,
				requestTimeout: this._httpOptions.requestTimeout,
				headersTimeout: this._httpOptions.headersTimeout,
				keepAliveTimeout: this._httpOptions.keepAliveTimeout,
			},
		});

		for (const mount of this._staticMounts) {
			adapter.useStatic(mount);
		}
		for (const route of this._routeTable) {
			adapter.registerRoute(route);
		}

		if (serveAdminClient || viewsNeedDevServer) {
			this._adminSpa = new AdminSpaService(this, {
				mode: viewsMode,
				spaEnabled: serveAdminClient,
				distDir: this._adminClientDistDir,
				documentHeaders: securityHeaders.admin,
			});
			await adapter.serveAdminSpa(this._adminSpa);
			if (viewsNeedDevServer) {
				this._viewService!.bindDevServer(await this._adminSpa.createDevServer());
			}
		}

		await adapter.listen(port, callback);

		// jobs({ runInProcess }): this process also runs jobs (small apps, development)
		const inProcess = this._jobs?.config.runInProcess;
		if (inProcess && this._jobs?.driverName() !== 'sync') {
			await this.startJobWorker(typeof inProcess === 'object' ? inProcess : {});
		}
	}

	/**
	 * Stop the server gracefully: new requests get a 503 (`Connection: close`, and
	 * `/readyz` reports `shutting_down`), requests already running finish (up to
	 * `timeoutMs`, default 10 s), then the HTTP server and the Vite dev server close.
	 * `closeDatabase: true` also closes the ORM's connections.
	 */
	async stop(options: { timeoutMs?: number; closeDatabase?: boolean } = {}): Promise<void> {
		this._shuttingDown = true;
		if (this._inFlight > 0) {
			const timeoutMs = options.timeoutMs ?? 10_000;
			await new Promise<void>(resolve => {
				const timer = setTimeout(() => {
					this.getLogger().warn(`stop(): ${this._inFlight} request(s) still running after ${timeoutMs} ms`);
					resolve();
				}, timeoutMs);
				this._drained = () => {
					clearTimeout(timer);
					resolve();
				};
			});
			this._drained = undefined;
		}
		await this._viewService?.close();
		await this._adminSpa?.close();
		await this._httpAdapter?.close();
		// Running jobs finish (or go back to the queue) before the database closes
		await this.stopJobs();
		// A prune that is running finishes before the database closes
		await this._authPrune?.stop();
		this._authPrune = undefined;
		await this._oauthServerPrune?.stop();
		this._oauthServerPrune = undefined;
		if (options.closeDatabase && this._ormManager.isInitialized()) {
			await this._ormManager.getOrm().close();
		}
	}

	/**
	 * Stop gracefully on `SIGTERM` and `SIGINT` (see {@link stop}), close the database,
	 * then exit: what a container platform expects. Call it before `start()`.
	 */
	enableShutdownHooks(options: { signals?: NodeJS.Signals[]; timeoutMs?: number } = {}): this {
		const signals = options.signals ?? ['SIGTERM', 'SIGINT'];
		let stopping = false;
		const onSignal = (signal: NodeJS.Signals) => {
			if (stopping) return;
			stopping = true;
			this.getLogger().info(`${signal} received: stopping`);
			this.stop({ timeoutMs: options.timeoutMs, closeDatabase: true }).then(
				() => process.exit(0),
				error => {
					this.getLogger().error('stop() failed', { error });
					process.exit(1);
				},
			);
		};
		for (const signal of signals) process.once(signal, onSignal);
		return this;
	}

	// ============================================================================
	// Background jobs
	// ============================================================================

	/**
	 * Background jobs: jobs defined with `defineJob()`, schedules, and the driver that stores
	 * them (`'database'`, the default: the app's SQL database; `{ driver: 'redis', url }`;
	 * `'sync'`: run at dispatch, for development and tests). Web processes dispatch; workers
	 * run jobs (`panel.work()` in a process of its own, or `runInProcess: true`).
	 * Any number of web and worker processes share one store.
	 */
	jobs(config: JobsConfig = {}): this {
		if (this._jobs) throw new Error('[kratosjs] panel.jobs() is configured already: add jobs with getJobs().add()');
		this._jobs = new JobManager(
			{
				getOrm: () => (this._ormManager.isInitialized() ? this._ormManager.getOrm() : undefined),
				getLogger: () => this.getLogger(),
				panel: this,
			},
			config,
		);
		return this;
	}

	/** The panel's jobs (`panel.jobs()` first): dispatch, list, cancel, retry, events, `fake()`. */
	getJobs(): JobManager {
		if (!this._jobs) {
			throw new Error('[kratosjs] Background jobs are not configured: call panel.jobs({ jobs: [...] }) first.');
		}
		return this._jobs;
	}

	/** Whether `panel.jobs()` was called. */
	hasJobs(): boolean {
		return this._jobs !== undefined;
	}

	/**
	 * A plugin that decides who may use each resource (role permissions) says so here, in its
	 * `register()`. Core's closed-by-default pages (the jobs pages) then let it decide.
	 */
	permissionsProvider(name: string): this {
		this._permissionsProviders.add(name);
		return this;
	}

	/** Whether a permissions plugin decides resource access (declared, or the official one). */
	hasPermissionsProvider(): boolean {
		return (
			this._permissionsProviders.size > 0 ||
			this._pluginInstances.some(plugin => plugin.getName?.() === 'permissions')
		);
	}

	/** After plugins registered: the jobs tables and the jobs pages. */
	private prepareJobs(): void {
		const jobs = this._jobs;
		if (!jobs || this._jobsPrepared) return;
		const driver = jobs.driverName();
		if (driver === 'database') this._ormManager.registerSchema(jobsSchema('database'));
		// Redis on a SQL app: the outbox keeps jobs dispatched inside a transaction until it commits
		if (driver === 'redis' && this._ormManager.isConfigured() && this._ormManager.getDriverKind?.() !== 'mongo') {
			this._ormManager.registerSchema(jobsSchema('redis'));
		}
		const admin = jobs.config.admin;
		if (admin !== false) {
			for (const resource of createJobsResources(jobs, admin ?? {}, () => this.hasPermissionsProvider())) {
				this._registerResource(resource);
			}
		}
		this._jobsPrepared = true;
		if (driver === 'sync' && process.env.NODE_ENV === 'production') {
			this.getLogger().warn(
				"[kratosjs] jobs({ driver: 'sync' }) in production: jobs run inside the request that dispatches them, " +
					'with no retries. Use the database or redis driver and a worker.',
			);
		}
	}

	/** After the ORM is up: the store, the clock, and (redis) the outbox relay. */
	private async bootJobs(): Promise<void> {
		const jobs = this._jobs;
		if (!jobs || jobs.isBooted()) return;
		const driver = jobs.driverName();
		let store: JobStore;
		if (driver === 'database') {
			store = new SqlJobStore(() => this._ormManager.getOrm());
		} else if (driver === 'sync') {
			store = new MemoryJobStore();
		} else {
			const { createRedisJobStore } = await import('./jobs/store/redis/index.js');
			store = await createRedisJobStore(jobs.redisConfig()!, this.getLogger());
		}
		await jobs.boot(store);
		if (
			driver === 'redis' &&
			this._ormManager.isInitialized() &&
			this._ormManager.getSchemaContributions().includes(JOBS_SCHEMA)
		) {
			const { startOutboxRelay } = await import('./jobs/store/redis/outbox.js');
			this._jobRelay = startOutboxRelay(jobs, () => this._ormManager.getOrm());
		}
	}

	private async startJobWorker(options: WorkerOptions): Promise<Worker> {
		const { Worker } = await import('./jobs/Worker.js');
		const worker = new Worker(this.getJobs(), options);
		await worker.start();
		this._jobWorker = worker;
		return worker;
	}

	private async stopJobs(): Promise<void> {
		await this._jobWorker?.stop();
		this._jobWorker = undefined;
		await this._jobRelay?.stop();
		this._jobRelay = undefined;
		if (this._jobs?.isBooted()) await this._jobs.store().close();
	}

	/**
	 * Run this panel as a worker: plugins register, the ORM starts (migrations, as `start()`),
	 * then jobs are claimed and run until `SIGTERM`/`SIGINT` (or `worker.stop()`). No HTTP
	 * server. Run as many worker processes as you like, on as many machines.
	 *
	 * ```ts
	 * // worker.ts
	 * import { panel } from './panel.js';
	 * await panel.work({ concurrency: 10, queues: ['default', 'mail'] });
	 * ```
	 */
	async work(options: WorkerOptions & { shutdownHooks?: boolean } = {}): Promise<Worker> {
		const jobs = this.getJobs();
		if (jobs.driverName() === 'sync') {
			throw new Error(
				"[kratosjs] panel.work(): the 'sync' driver runs jobs at dispatch; there is nothing to work on.",
			);
		}
		await this.registerPlugins();
		this.prepareJobs();
		this.buildServerI18n();
		await this.initializeOrm();
		await this.bootJobs();
		const { shutdownHooks = true, ...workerOptions } = options;
		const worker = await this.startJobWorker(workerOptions);
		if (shutdownHooks) {
			let stopping = false;
			const onSignal = (signal: NodeJS.Signals) => {
				if (stopping) return;
				stopping = true;
				this.getLogger().info(`${signal} received: stopping the worker`);
				this.stopWorking().then(
					() => process.exit(0),
					error => {
						this.getLogger().error('Stopping the worker failed', { error });
						process.exit(1);
					},
				);
			};
			for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, onSignal);
		}
		return worker;
	}

	/** Stop a `work()` process: running jobs finish or go back to the queue, then the database closes. */
	async stopWorking(options: { closeDatabase?: boolean } = {}): Promise<void> {
		await this.stopJobs();
		if ((options.closeDatabase ?? true) && this._ormManager.isInitialized()) {
			await this._ormManager.getOrm().close();
		}
	}

	/**
	 * Health routes for load balancers and orchestrators:
	 * - `path` (default `/healthz`): 200 `{ status: 'ok' }` while the process serves requests;
	 * - `readyPath` (default `/readyz`): 200 when the database answers and every check
	 *   passes, 503 otherwise and while stopping. The answer names each check
	 *   (`{ status, checks: { database: 'ok', redis: 'error' } }`); failures are logged,
	 *   never sent.
	 *
	 * A check is a function that throws (or returns `false`) when its service is down;
	 * each gets `timeoutMs` (default 2000).
	 */
	health(
		options: {
			path?: string;
			readyPath?: string;
			checks?: Record<string, () => unknown>;
			timeoutMs?: number;
		} = {},
	): this {
		const timeoutMs = options.timeoutMs ?? 2000;
		const runCheck = async (name: string, check: () => unknown): Promise<'ok' | 'error'> => {
			let timer: NodeJS.Timeout | undefined;
			try {
				const result = await Promise.race([
					Promise.resolve().then(check),
					new Promise((_, reject) => {
						timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs);
					}),
				]);
				if (result === false) throw new Error('check returned false');
				return 'ok';
			} catch (error) {
				this.getLogger().warn(`Readiness check "${name}" failed`, { error });
				return 'error';
			} finally {
				clearTimeout(timer);
			}
		};

		this.route('get', options.path ?? '/healthz', (_req, reply) => {
			reply.header('Cache-Control', 'no-store');
			reply.json({ status: 'ok' });
		});
		this.route('get', options.readyPath ?? '/readyz', async (_req, reply) => {
			reply.header('Cache-Control', 'no-store');
			if (this._shuttingDown) {
				reply.status(503).json({ status: 'shutting_down' });
				return;
			}
			const checks: Record<string, () => unknown> = {};
			if (this._ormManager.isInitialized()) {
				checks.database = async () => {
					const status = await this._ormManager.getOrm().checkConnection();
					if (!status.ok) throw status.error ?? new Error(status.reason);
				};
			}
			Object.assign(checks, options.checks);
			const names = Object.keys(checks);
			const results = await Promise.all(names.map(name => runCheck(name, checks[name])));
			const report = Object.fromEntries(names.map((name, index) => [name, results[index]]));
			const ok = results.every(result => result === 'ok');
			reply.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'error', checks: report });
		});
		return this;
	}

	/**
	 * Initialize the ORM (entities, migrations, schema sync), then create a
	 * database adapter per registered resource and run plugin boot() hooks.
	 */
	private async initializeOrm(): Promise<void> {
		// A panel with only routes, views, auth providers without a user entity, … starts
		// without a database. Anything that needs one fails here with the reasons.
		if (!this._ormManager.isConfigured()) {
			const needs = this.describeOrmNeeds();
			if (needs.length > 0) {
				throw new Error(
					`[kratosjs] panel.orm({ driver, dbName, ... }) is required before start(): ${needs.join('; ')}.`,
				);
			}
			const booting = this._pluginInstances.filter(plugin => typeof plugin.boot === 'function');
			if (booting.length > 0) {
				this.getLogger().warn(
					`No ORM configured: skipping boot() of ${booting
						.map(plugin => plugin.getName?.() ?? 'unknown')
						.join(', ')}.`,
				);
			}
			return;
		}

		// Collect entities from all registered resources
		const resourceEntities: any[] = [];
		for (const [, registered] of this._resources) {
			if (registered.resourceClass.entity) {
				resourceEntities.push(registered.resourceClass.entity);
			}
		}

		await this._ormManager.initialize(resourceEntities);

		// Create database adapters for all registered resources
		for (const [, registered] of this._resources) {
			if (!registered.adapter) {
				registered.adapter = this.createAdapter(registered.resourceClass);
			}
		}

		// Run plugin boot hooks (e.g. seeding) with a forked EntityManager
		for (const plugin of this._pluginInstances) {
			if (typeof plugin.boot === 'function') {
				try {
					await plugin.boot(this._ormManager.getEm().fork(), this);
				} catch (error) {
					this.getLogger().error(`Error booting plugin ${plugin.getName()}`, { error });
				}
			}
		}
	}

	/**
	 * Refuse to start when a resource's form or table names a bucket (`disk()`) that no
	 * media adapter answers to: saving that field would otherwise fail for every user.
	 */
	private assertMediaBucketsExist(): void {
		const declared: Array<{ bucket: string; where: string }> = [];
		const walk = (node: unknown, where: string): void => {
			if (Array.isArray(node)) {
				for (const item of node) walk(item, where);
				return;
			}
			if (!node || typeof node !== 'object') return;
			const record = node as Record<string, unknown>;
			// Components and columns only (an options map like `{ disk: 'Disk' }` has no type)
			if (typeof record.type === 'string') {
				for (const key of ['disk', 'bucket']) {
					if (typeof record[key] === 'string' && record[key])
						declared.push({ bucket: record[key] as string, where });
				}
			}
			for (const value of Object.values(record)) if (value && typeof value === 'object') walk(value, where);
		};
		for (const [slug, registered] of this.getResources()) {
			const resourceClass = registered.resourceClass as any;
			for (const builder of ['form', 'table'] as const) {
				try {
					const built = resourceClass[builder]?.();
					walk(typeof built?.toJSON === 'function' ? built.toJSON() : undefined, `${slug}.${builder}()`);
				} catch {
					// A builder that needs request data is checked when it runs
				}
			}
		}
		if (declared.length === 0) return;
		const unknown = new Set(this.media.unknownBuckets(declared.map(d => d.bucket)));
		// With no adapter configured the default local adapter ('local') is created on first use
		if (this.media.getAdapters().length === 0) unknown.delete('local');
		if (unknown.size === 0) return;
		const places = declared.filter(d => unknown.has(d.bucket)).map(d => `${d.where} → '${d.bucket}'`);
		throw new Error(
			`[kratosjs] No media adapter is named ${[...unknown].map(b => `'${b}'`).join(', ')} (${places.join('; ')}). ` +
				'Register one with panel.mediaAdapters([...]) or fix the disk() name.',
		);
	}

	/** What in this panel needs a database (empty when it can start without one). */
	private describeOrmNeeds(): string[] {
		const needs: string[] = [];
		const resources = [...this._resources.values()]
			.filter(r => typeof (r.resourceClass as { dataAdapter?: unknown }).dataAdapter !== 'function')
			.map(r => r.resourceClass.getSlug());
		if (resources.length > 0) needs.push(`resources (${resources.join(', ')})`);
		const plugin = this._ormManager.getPluginNeeds();
		if (plugin.entities > 0) needs.push(`${plugin.entities} plugin entit${plugin.entities === 1 ? 'y' : 'ies'}`);
		if (plugin.migrations > 0) needs.push(`${plugin.migrations} plugin migration(s)`);
		for (const name of this._ormManager.getSchemaContributions()) {
			needs.push(
				name === AUTH_STORE_SCHEMA
					? 'panel.auth() (its sessions and tokens tables)'
					: name === OAUTH_SERVER_SCHEMA
						? 'auth({ oauthServer }) (its grants; or pass oauthServer({ store }) with a store of your own)'
						: name === JOBS_SCHEMA
							? 'panel.jobs() (its jobs tables; use the redis driver to keep jobs out of the database)'
							: `the "${name}" tables`,
			);
		}
		if (this._auth && this._authOrmSources.length > 0) {
			needs.push(
				`panel.auth() user source(s) ${this._authOrmSources.map(n => `"${n}"`).join(', ')} (entityUsers)`,
			);
		}
		return needs;
	}

	/**
	 * Create a database adapter for a resource class
	 */
	private createAdapter(ResourceClass: ResourceClass): DataAdapter {
		const AdapterCls = this._adapterClass || MikroOrmAdapter;

		// Get searchable fields (resource-specific or default)
		const searchableFields =
			ResourceClass.getSearchableFields().length > 0
				? ResourceClass.getSearchableFields()
				: this._defaultSearchableFields;

		return new AdapterCls(this._ormManager.getOrm(), ResourceClass.entity, searchableFields);
	}

	// ============================================================================
	// Media
	// ============================================================================

	/**
	 * What the panel masks (`static maskedFields` of its resources).
	 * @internal
	 */
	get masking(): PanelMasking {
		return (this._masking ??= new PanelMasking(this));
	}

	/**
	 * Get the media manager (adapter registry + media-field transformations)
	 */
	get media(): MediaManager {
		return this._mediaManager;
	}

	/**
	 * Set the media adapters for file uploads
	 * @param adapters - Array of MediaAdapter instances
	 */
	mediaAdapters(adapters: MediaAdapter[]): this {
		const staticMounts = this._mediaManager.register(adapters);
		// LocalMediaAdapters need their upload directories served statically
		// Upload folders hold user files: served with nosniff + a sandbox CSP
		for (const mount of staticMounts) {
			this.useStatic(mount.path, mount.directory, { untrusted: true });
		}
		return this;
	}

	/**
	 * The signer for media upload receipts. Derived from the JWT secret when
	 * `auth()` is configured (stable across restarts and instances), otherwise a
	 * random per-process key.
	 * @internal
	 */
	getMediaSigner(): MediaSigner {
		if (!this._mediaSigner) {
			this._mediaSigner = this._authKeys
				? MediaSigner.derive(this._authKeys.secrets, 'media-receipts')
				: MediaSigner.random();
		}
		return this._mediaSigner;
	}

	/** Signer for private local-file URLs (see LocalMediaAdapter visibility 'private'). @internal */
	private _getPrivateFileSigner(): MediaSigner {
		if (!this._privateFileSigner) {
			this._privateFileSigner = this._authKeys
				? MediaSigner.derive(this._authKeys.secrets, 'media-private-files')
				: MediaSigner.random();
		}
		return this._privateFileSigner;
	}

	/**
	 * Wire every LocalMediaAdapter's private files to the panel's signed-URL route
	 * (`GET {basePath}/media/file/:bucket/:token`). Called from start().
	 * @internal
	 */
	configureLocalPrivateFiles(): void {
		this._mediaManager.configureLocalPrivateFiles({
			signer: this._getPrivateFileSigner(),
			urlBase: `${this._basePath}/media/file`,
		});
	}

	/**
	 * Get the media adapter by name, or return the default adapter
	 * @param name - Optional adapter name
	 */
	getMediaAdapter(name?: string): MediaAdapter | undefined {
		return this._mediaManager.getAdapter(name);
	}

	/**
	 * Get the default adapter name
	 */
	getDefaultAdapterName(): string | undefined {
		return this._mediaManager.getDefaultAdapterName();
	}

	/**
	 * Resolve media URL from media value (string, object with url, or object with key/bucket)
	 * @param mediaValue - Media value to resolve
	 * @returns Resolved URL or undefined
	 */
	async resolveMediaUrl(mediaValue: any): Promise<string | undefined> {
		return this._mediaManager.resolveUrl(mediaValue);
	}

	/**
	 * Format a single media key for database bucket
	 * Simple helper that takes a key string and returns { key, bucket } format
	 * @param key - The media key (e.g., "uploads-test/test/file.png")
	 * @param bucketName - Optional bucket adapter name (defaults to default adapter)
	 * @returns Formatted media object: { key, bucket }
	 */
	async formatMediaKey(key: string, bucketName?: string): Promise<{ key: string; bucket: string }> {
		return this._mediaManager.formatKey(key, bucketName);
	}

	/**
	 * Transform media fields for bucket (create operation)
	 * Public method that can be bound and passed to controllers
	 */
	async transformMediaFieldsForStorage(
		data: Record<string, any>,
		formSchema: SerializedForm,
		options?: {
			user: { id?: string | number | null } | null | undefined;
			/** The stored values being saved over: keys they hold are kept without a receipt */
			existing?: Record<string, any> | null;
		},
	): Promise<void> {
		// With `options` (request data) a new key needs the receipt of this user's upload;
		// without it (trusted server code: seeders, jobs) any key is stored as given.
		return this._mediaManager.transformFieldsForStorage(
			data,
			formSchema,
			options ? { signer: this.getMediaSigner(), user: options.user ?? null } : undefined,
			options?.existing,
		);
	}

	// Note: v1's attachMediaHelpers() middleware is gone — media helpers are built
	// into every KratosRequest (see buildKratosRequest), and redirectTo is a
	// standard KratosReply method.

	// ============================================================================
	// Authentication
	// ============================================================================

	/**
	 * Configure authentication (5.0 guards), or with no argument get the auth API.
	 *
	 * ```ts
	 * panel.auth({
	 *   secret: process.env.APP_SECRET!,
	 *   users: { admins: entityUsers({ entity: User, canSignIn: user => user.active }) },
	 *   guards: { admin: sessionGuard({ users: 'admins' }) },
	 * });
	 * panel.auth().on('signed_in', event => audit(event));
	 * await panel.auth().revokeSessions({ users: 'admins', id });
	 * ```
	 *
	 * `panel.auth(false)` declares that the panel has no sign-in on purpose (`start()` refuses
	 * production without auth otherwise). 4.x configs (`jwt`, `userEntity`, `providers`) are
	 * mapped by the shim, with warnings; see the 5.0 migration guide.
	 */
	auth(): AuthService;
	auth(config: false): this;
	auth(config: AuthConfig): this;
	auth(config?: AuthConfig | false): this | AuthService {
		if (config === undefined) {
			if (!this._auth)
				throw new Error('[kratosjs] panel.auth() has no auth: call panel.auth({ secret, users }) first.');
			return this._auth;
		}
		if (this._routeTable) throw new Error('[kratosjs] panel.auth(...) must be called before start().');
		if (config === false) {
			this._auth = undefined;
			this._authKeys = undefined;
			this._authOrmSources = [];
			this._authDisabled = true;
			this._mediaSigner = undefined;
			this._privateFileSigner = undefined;
			return this;
		}
		const resolved = resolveAuthConfig(config);
		const keys = new AuthKeys(resolved.secrets);
		const users: Record<string, BoundUserSource> = {};
		this._authOrmSources = Object.entries(resolved.users)
			.filter(([, source]) => source.requiresOrm)
			.map(([name]) => name);
		for (const [name, source] of Object.entries(resolved.users)) {
			users[name] = source.bind({
				name,
				// The request's EntityManager, a fork outside requests (`actingAs`, scripts)
				getEm: () => this._ormManager.getContextEm(),
				getDriverKind: () => this.getDriverKind(),
				resolveMediaUrl: value => this.resolveMediaUrl(value),
			});
		}
		const guards: Record<string, ResolvedGuard> = {};
		// Each session guard needs cookies of its own (its session and its pending sign-in): a
		// sign-in to one would otherwise delete the other's session
		const cookieOwners = new Map<string, string>();
		for (const [name, definition] of Object.entries(resolved.guards)) {
			const guard = resolveGuard(name, definition, resolved.panelGuard);
			if (guard.kind === 'session') {
				for (const cookie of [guard.cookieName, `${guard.cookieName}_pending`]) {
					const owner = cookieOwners.get(cookie);
					if (owner) {
						throw new Error(
							`[kratosjs] sessionGuard('${name}') and sessionGuard('${owner}') use the same cookie "${cookie}": give each guard its own cookie name.`,
						);
					}
					cookieOwners.set(cookie, name);
				}
			}
			guards[name] = guard;
		}
		// Core's tables go into the app's database unless the app brings its own store
		const store = resolved.store ?? (this._ownAuthStore ??= registerAuthStore(this._ormManager));
		const oauthServer = resolved.oauthServer ? resolveOAuthServer(resolved.oauthServer, guards) : undefined;
		this._auth = new AuthService({
			keys,
			users,
			guards,
			panelGuard: resolved.panelGuard,
			methods: resolved.methods,
			store,
			cacheMs: resolved.cacheMs,
			...(resolved.challengeAttempts ? { challengeAttempts: resolved.challengeAttempts } : {}),
			...(resolved.oauthRedirectOrigins ? { oauthRedirectOrigins: resolved.oauthRedirectOrigins } : {}),
			...(resolved.freshAuth ? { freshAuth: resolved.freshAuth } : {}),
			...(resolved.factorAttempts ? { factorAttempts: resolved.factorAttempts } : {}),
			...(oauthServer
				? { oauthServer: { config: oauthServer, store: this.oauthServerStore(oauthServer, store) } }
				: {}),
			getEm: () => this.getEm(),
			getBasePath: () => this.getBasePath(),
			getPanelPath: () => this.getPanelPath(),
			getTrustedOrigins: () => this.getTrustedOrigins(),
		});
		this._authKeys = keys;
		this._authDisabled = false;
		this._mediaSigner = undefined;
		this._privateFileSigner = undefined;
		return this;
	}

	/** Where the OAuth server keeps its grants: its own store, in memory next to a MemoryAuthStore, or the database. */
	private oauthServerStore(config: ResolvedOAuthServer, authStore: AuthStore): OAuthServerStore {
		if (config.store) return config.store;
		if (authStore instanceof MemoryAuthStore) return new MemoryOAuthServerStore();
		return (this._ownOAuthServerStore ??= registerOAuthServerStore(this._ormManager));
	}

	/** What `auth({ oauthServer })` can only check when everything is configured. */
	private checkOAuthServer(auth: AuthService): void {
		const oauth = auth.oauthServer;
		if (!oauth) return;
		const { signInWith, loginPath, consentView } = oauth.config;
		if (oauth.store instanceof MemoryOAuthServerStore && !isMemoryStoreAllowed()) {
			throw new Error(
				'[kratosjs] oauthServer({ store: new MemoryOAuthServerStore() }) is for tests and development ' +
					'(NODE_ENV=development or test): every restart would sign the apps out.',
			);
		}
		if (loginPath === undefined && (signInWith !== auth.getPanelGuard() || this._viewsOnly)) {
			throw new Error(
				`[kratosjs] oauthServer({ signInWith: '${signInWith}' }) needs loginPath: the page that signs in with ` +
					"this guard and goes back to ?redirect=. The admin's login page signs in with the panel guard only.",
			);
		}
		if (consentView !== undefined && !this.isViewsEnabled()) {
			throw new Error('[kratosjs] oauthServer({ consentView }) needs views: panel.views(false) turned them off.');
		}
		if (!auth.signInCanConfirm('oauth.authorize')) {
			throw new Error(
				"[kratosjs] auth({ freshAuth }): 'oauth.authorize' requires methods that signInCounts does not count, so no " +
					'user could ever allow an app. Count one of them, or leave the methods out.',
			);
		}
		const guard = auth.getGuard(signInWith);
		if (guard?.kind === 'session' && guard.sameSite === 'strict') {
			this.getLogger().warn(
				`oauthServer({ signInWith: '${signInWith}' }): the cookie of this guard is SameSite=Strict, so ` +
					'a browser that comes from another site ("Sign in with Google", an app that opens its own page first) ' +
					"looks signed out at /oauth/authorize. Use sessionGuard({ sameSite: 'lax' }) for a guard your apps sign in with.",
			);
		}
	}

	/** The auth runtime, or undefined without `panel.auth(...)`. @internal */
	getAuthService(): AuthService | undefined {
		return this._auth;
	}

	/**
	 * The CSRF token for a page or client of this request: bound to its session (one of
	 * `guards`, default the views guards) or, before sign-in, to a flow cookie. Without
	 * `auth()` the token is bound to the flow cookie with a key of this process. @internal
	 */
	async csrfTokenFor(req: KratosRequest, reply: KratosReply, guards?: string[]): Promise<string> {
		if (this._auth) return this._auth.csrfTokenFor(req, reply, guards ?? this.getViewGuards());
		return (this._anonymousCsrf ??= FlowCsrf.random()).token(req, reply);
	}

	/**
	 * The Origin check and CSRF token of a write (`csrfProtection()`, form routes): answers 403
	 * or 419 itself and returns false. @internal
	 */
	async verifyCsrf(req: KratosRequest, reply: KratosReply, guards?: string[]): Promise<boolean> {
		if (this._auth) return this._auth.verifyCsrf(req, reply, guards ?? this.getViewGuards());
		return (this._anonymousCsrf ??= FlowCsrf.random()).verify(req, reply, this.getTrustedOrigins());
	}

	/** Whether `panel.auth(...)` configured sign-in. */
	hasAuth(): boolean {
		return this._auth !== undefined;
	}

	/**
	 * @deprecated 5.0: use `panel.auth().revokeSessions({ id })`. Deletes every session and
	 * personal access token of a user of the panel guard's source (effective on their next request).
	 */
	async revokeSessions(userId: string | number): Promise<void> {
		await this.auth().revokeSessions({ id: userId });
	}

	/**
	 * Require a signed-in user on a custom route (`panel.route(..., panel.getAuthMiddleware(), h)`).
	 * Prefer the `{ auth: 'required' }` or `{ guard }` route option, or `requireAuth(panel, guard)`.
	 */
	getAuthMiddleware(guard?: string | string[]): KratosMiddleware {
		if (!this._auth) throw new Error('Authentication not configured. Call panel.auth() first.');
		return authStep(this, { mode: 'required', failClosed: true, ...(guard ? { guard } : {}) });
	}

	/** Attach the user when a valid credential is sent; never blocks an anonymous request. */
	getOptionalAuthMiddleware(guard?: string | string[]): KratosMiddleware {
		if (!this._auth) throw new Error('Authentication not configured. Call panel.auth() first.');
		return authStep(this, { mode: 'optional', ...(guard ? { guard } : {}) });
	}

	/**
	 * Register lifecycle hooks around sign-in (low-level extension point). Hooks run for every
	 * method, in registration order (audit logging, captcha, ...). Must be called after
	 * `panel.auth(...)`. For events with ids only, prefer `panel.auth().on(...)`.
	 */
	registerAuthHook(hooks: AuthHooks): this {
		if (!this._auth) throw new Error('Call panel.auth(...) before registering auth hooks.');
		this._auth.registerHook(hooks);
		return this;
	}

	/**
	 * Register a challenge (a step between the password and the session, e.g. a one-time
	 * code). Every sign-in method runs every registered challenge that `isRequired` for the
	 * user. Must be called after `panel.auth(...)`.
	 */
	registerAuthChallenge(challenge: AuthChallengeProvider): this {
		if (!this._auth) throw new Error('Call panel.auth(...) before registering auth challenges.');
		this._auth.registerChallenge(challenge);
		return this;
	}

	/**
	 * Register a way to confirm who you are for step-up (`POST /auth/confirm`, routes and
	 * actions with `requireFreshAuth`). Core has `password` and, with `emailCode()`, `emailCode`;
	 * the 2FA plugin registers `totp`. `challengeTypes` names the sign-in challenges of the same
	 * factor: passing one at sign-in counts as fresh, and both share one attempt budget per user.
	 * Must be called after `panel.auth(...)`.
	 */
	registerConfirmMethod(method: ConfirmMethod): this {
		if (!this._auth) throw new Error('Call panel.auth(...) before registering confirm methods.');
		this._auth.registerConfirmMethod(method);
		return this;
	}

	/**
	 * @deprecated Auth is applied to custom routes by their options; for manual use,
	 * prefer {@link getAuthMiddleware}.
	 */
	attachAuth(): KratosMiddleware {
		return this.getAuthMiddleware();
	}

	// ============================================================================
	// Resources & pages
	// ============================================================================

	/**
	 * Register resource classes with the panel
	 * @param resourceClasses - Array of resource classes extending BaseResource
	 */
	resources(resourceClasses: ResourceClass[]): this {
		for (const ResourceClass of resourceClasses) {
			this._registerResource(ResourceClass);
		}
		return this;
	}

	/**
	 * Register page classes with the panel
	 * @param pageClasses - Array of page classes extending Page
	 */
	pages(pageClasses: Array<typeof Page>): this {
		for (const PageClass of pageClasses) {
			this._registerPage(PageClass);
		}
		return this;
	}

	/**
	 * Register a single resource class (for plugins)
	 * This is a public method that plugins can use to register resources
	 * without overriding existing ones
	 * @param ResourceClass - Resource class extending BaseResource
	 */
	registerResource(ResourceClass: ResourceClass): this {
		this._registerResource(ResourceClass);
		return this;
	}

	/**
	 * Register a single page class (for plugins)
	 * @param PageClass - Page class extending Page
	 */
	registerPage(PageClass: typeof Page): this {
		this._registerPage(PageClass);
		return this;
	}

	/**
	 * Register a single page class (internal)
	 */
	private _registerPage(PageClass: typeof Page): void {
		const slug = PageClass.slug;

		if (!slug) {
			throw new Error(`Page ${PageClass.name} must have a static 'slug' property`);
		}

		if (this._pages.has(slug)) {
			throw new Error(`Page with slug "${slug}" is already registered`);
		}

		this._pages.set(slug, PageClass);
	}

	/**
	 * Register a single resource class (internal)
	 */
	private _registerResource(ResourceClass: ResourceClass): void {
		const slug = ResourceClass.getSlug();

		if (!slug) {
			throw new Error(`Resource ${ResourceClass.name} must have a static 'slug' property`);
		}

		const ownAdapter = (ResourceClass as { dataAdapter?: (panel: Panel) => DataAdapter }).dataAdapter;
		if (!ResourceClass.entity && typeof ownAdapter !== 'function') {
			throw new Error(`Resource ${ResourceClass.name} must have a static 'entity' property`);
		}

		// Set panel reference on resource class
		ResourceClass.setPanel(this);

		// A resource with its own data adapter has it now. Otherwise the adapter is created
		// immediately when the ORM is already initialized, or during start() after MikroORM.init()
		const adapter =
			typeof ownAdapter === 'function'
				? ownAdapter.call(ResourceClass, this)
				: this._ormManager.isInitialized()
					? this.createAdapter(ResourceClass)
					: (undefined as unknown as DataAdapter);

		// Get action handlers
		const actions = ResourceClass.actions();

		// Get hooks from all sources
		const staticHooks = ResourceClass.hooks?.() || {};
		const registeredHooks = this._resourceHooks.get(ResourceClass) || {};
		const mergedHooks = mergeHooks(staticHooks, registeredHooks);

		// Register the resource. Widgets are NOT built here: like form()/table(),
		// `widgets()` must run per request (inside the request context) so any t()
		// calls in widget labels resolve against the active locale — see
		// {@link buildResourceWidgets}.
		this._resources.set(slug, {
			resourceClass: ResourceClass,
			adapter,
			actions,
			hooks: mergedHooks,
		});
		this._masking?.reset();
	}

	/**
	 * The resource's `name -> Widget` map from its `widgets()`. Built inside the request
	 * (widget labels authored with `t(...)` resolve to the active locale) and once per
	 * request: later calls in the same request reuse it. Outside a request it is built
	 * on every call.
	 */
	buildResourceWidgets(registered: RegisteredResource): Map<string, Widget> {
		const builds = this.requestBuilds(registered);
		if (builds?.widgets) return builds.widgets;
		const map = new Map<string, Widget>();
		const instances = registered.resourceClass.widgets?.() || [];
		for (const widget of instances) {
			map.set(widget.getName(), widget);
		}
		if (builds) builds.widgets = map;
		return map;
	}

	/**
	 * The resource's form builder from its `form()`, with the plugins' global
	 * configuration (`configureUsing`) applied. Built once per request (a form may depend
	 * on the user and the locale, which do not change within a request); outside a
	 * request it is built on every call. Treat it as read-only.
	 */
	resourceForm(registered: RegisteredResource): FormBuilder {
		const builds = this.requestBuilds(registered);
		if (builds?.form) return builds.form;
		const form = registered.resourceClass.form();
		applyFormConfiguration(form);
		if (builds) builds.form = form;
		return form;
	}

	/** What a record's page shows: the resource's `view()`, else its form, else its table's columns. */
	recordPageOf(registered: RegisteredResource): 'view' | 'form' | 'columns' {
		if (registered.resourceClass.view) return 'view';
		return this.resourceForm(registered).toJSON().components?.length ? 'form' : 'columns';
	}

	/** The resource's `view()`, built once per request like {@link resourceForm}. */
	resourceView(registered: RegisteredResource): FormBuilder | undefined {
		const builds = this.requestBuilds(registered);
		if (builds?.view) return builds.view;
		const view = registered.resourceClass.view?.();
		if (view) applyFormConfiguration(view);
		if (builds) builds.view = view;
		return view;
	}

	/**
	 * The resource's table builder from its `table()`, with the plugins' global
	 * configuration applied. Built once per request, like {@link resourceForm}.
	 */
	resourceTable(registered: RegisteredResource): TableBuilder {
		const builds = this.requestBuilds(registered);
		if (builds?.table) return builds.table;
		const table = registered.resourceClass.table();
		applyTableConfiguration(table);
		if (builds) builds.table = table;
		return table;
	}

	/** This request's builds of a resource (none outside a request). */
	private requestBuilds(registered: RegisteredResource): ResourceBuilds | undefined {
		const context = getRequestContext();
		if (!context) return undefined;
		let perResource = this._requestBuilds.get(context);
		if (!perResource) {
			perResource = new Map();
			this._requestBuilds.set(context, perResource);
		}
		let builds = perResource.get(registered);
		if (!builds) {
			builds = {};
			perResource.set(registered, builds);
		}
		return builds;
	}

	/**
	 * Register hooks for a resource class (for plugins)
	 * Can be called before or after resource registration
	 * Hooks are merged with existing hooks (arrays are concatenated)
	 *
	 * @param ResourceClass - The resource class to register hooks for
	 * @param hooks - Hook handlers to register
	 */
	registerResourceHooks(ResourceClass: ResourceClass, hooks: ResourceHooks): this {
		const existing = this._resourceHooks.get(ResourceClass) || {};
		const merged = mergeHooks(existing, hooks);
		this._resourceHooks.set(ResourceClass, merged);

		// If resource is already registered, add this set once (its hooks already hold the
		// sets registered before)
		const slug = ResourceClass.getSlug();
		const registered = this._resources.get(slug);
		if (registered && registered.resourceClass === ResourceClass) {
			registered.hooks = mergeHooks(registered.hooks || {}, hooks);
		}

		return this;
	}

	/**
	 * Get a registered resource by slug
	 * @param slug - Resource slug
	 */
	getResource(slug: string): RegisteredResource | undefined {
		return this._resources.get(slug);
	}

	/**
	 * Get all registered resources
	 */
	getResources(): Map<string, RegisteredResource> {
		return this._resources;
	}

	/**
	 * Get all registered pages
	 */
	getPages(): Map<string, typeof Page> {
		return this._pages;
	}

	/**
	 * Create a Resource instance for a registered resource.
	 * Context is taken from request-scoped storage (set by Panel middleware), so it is
	 * available in form(), table(), and everywhere via BaseResource.getContext().
	 * Used by the panel's HTTP controllers.
	 * @param registered - The registered resource
	 */
	createResourceInstance(registered: RegisteredResource): Resource {
		// attach adapter to the request context
		const requestContext = getRequestContext();
		if (requestContext) {
			requestContext.databaseAdapter = registered.adapter;
		}
		// The form and table are built when the operation first needs them (a list needs
		// no form), once per request, with the plugins' global configuration applied
		return new Resource({
			adapter: registered.adapter,
			formSchema: () => this.resourceForm(registered).toJSON(),
			tableSchema: () => this.resourceTable(registered).toJSON(),
			hooks: registered.hooks,
			resourceClass: registered.resourceClass,
			maskedNames: () => this.masking.rowNamesOf(registered),
		});
	}

	// ============================================================================
	// Permission/filter hooks (registered by plugins)
	// ============================================================================

	/**
	 * Get the hook registry (read by the panel's controllers)
	 */
	get hooks(): PanelHooks {
		return this._hooks;
	}

	/**
	 * Register a hook to filter panel metadata (resources and pages)
	 * Used by plugins to filter metadata based on permissions
	 */
	registerMetadataFilterHook(hook: MetadataFilterHook): this {
		this._hooks.metadataFilter = hook;
		return this;
	}

	/**
	 * Register a hook to filter form schema
	 * Used by plugins to filter form fields based on permissions
	 */
	registerFormSchemaFilterHook(hook: SchemaFilterHook): this {
		this._hooks.formSchemaFilter = hook;
		return this;
	}

	/**
	 * Register a hook to filter table schema
	 * Used by plugins to filter table columns, actions, and widgets based on permissions
	 */
	registerTableSchemaFilterHook(hook: SchemaFilterHook): this {
		this._hooks.tableSchemaFilter = hook;
		return this;
	}

	/**
	 * Register a hook to filter page blocks
	 * Used by plugins to filter page blocks based on permissions
	 */
	registerPageBlocksFilterHook(hook: PageBlocksFilterHook): this {
		this._hooks.pageBlocksFilter = hook;
		return this;
	}

	/**
	 * Register a hook to check page access
	 * Used by plugins to check if user has access to pages
	 */
	registerPageAccessCheckHook(hook: PageAccessCheckHook): this {
		this._hooks.pageAccessCheck = hook;
		return this;
	}

	/**
	 * Register a hook to filter data records based on permissions
	 * This hook is called after data is fetched but before it's returned to the client
	 * @param hook - Function that receives records array, resource slug, operation, and user, returns filtered records
	 */
	registerDataFilterHook(hook: DataFilterHook): this {
		this._hooks.dataFilter = hook;
		return this;
	}

	/**
	 * Register a hook to filter resource capabilities (canCreate, canEdit, canDelete, canView)
	 * This hook is called when returning schema responses to allow plugins to override capabilities
	 * @param hook - Function that receives capabilities object, resource slug, and user, returns filtered capabilities
	 */
	registerCapabilitiesFilterHook(hook: CapabilitiesFilterHook): this {
		this._hooks.capabilitiesFilter = hook;
		return this;
	}

	/**
	 * Register a hook to authorize execution of custom/bulk/header actions and exports.
	 * Called by the action and export controllers before running an action; returning
	 * false yields a 403. Lets plugins gate execution (not just hide buttons).
	 * Hooks add up: with several (the app's and the permissions plugin's), all must allow the action.
	 * @param hook - Function that receives the action name, resource slug, and user, returns whether it is allowed
	 */
	registerActionAccessCheckHook(hook: ActionAccessCheckHook): this {
		const earlier = this._hooks.actionAccessCheck;
		this._hooks.actionAccessCheck = earlier
			? async (action, slug, user) => (await earlier(action, slug, user)) && (await hook(action, slug, user))
			: hook;
		return this;
	}

	/**
	 * Register a hook to authorize media uploads (and validate what is uploaded).
	 * Called by the media controller before storing a file; returning false yields a 403.
	 * Receives a MediaHookContext (user, resourceSlug, fieldName, recordId, filename, etc.).
	 * For the global (non-resource) media routes this is the only gate beyond authentication.
	 * @param hook - Function that returns whether the upload is allowed
	 */
	registerMediaUploadAccessCheckHook(hook: MediaAccessCheckHook): this {
		this._hooks.mediaUploadAccessCheck = hook;
		return this;
	}

	/**
	 * Register a hook to authorize media deletions.
	 * Called by the media controller before deleting a file; returning false yields a 403.
	 * This is the guard against arbitrary-key deletion: a media-manager plugin can verify
	 * the key is owned by the requesting user before allowing it.
	 * @param hook - Function that returns whether the deletion is allowed
	 */
	registerMediaDeleteAccessCheckHook(hook: MediaAccessCheckHook): this {
		this._hooks.mediaDeleteAccessCheck = hook;
		return this;
	}

	/**
	 * Register array-based media lifecycle hooks (the media analog of
	 * registerResourceHooks). Handlers stack — arrays are concatenated — and run
	 * in registration order so each sees the prior handler's mutations.
	 *
	 * `beforeMediaUpload` hooks may mutate the context (e.g. replace `ctx.file`
	 * with a compressed buffer, rename, reroute the bucket); `after*` hooks
	 * observe `ctx.result`. Use this for transforms, linking, logging and audit.
	 * Authorization is separate — see registerMediaUploadAccessCheckHook.
	 * @param hooks - Media hook handlers keyed by lifecycle event
	 */
	registerMediaHooks(hooks: MediaHooks): this {
		this._mediaHooks = mergeMediaHooks(this._mediaHooks, hooks);
		return this;
	}

	/**
	 * Run the registered handlers for a media lifecycle event in order, awaiting
	 * each so a handler sees the previous handler's mutations to the context.
	 * Called by the media controller. Errors propagate to the caller.
	 */
	async executeMediaHooks(event: keyof MediaHooks, ctx: MediaHookContext): Promise<void> {
		const handlers = this._mediaHooks[event];
		if (!handlers?.length) return;

		for (const handler of handlers) {
			await handler(ctx);
		}
	}

	/**
	 * Delete media files while firing the media lifecycle hooks for each one.
	 *
	 * Used by the CRUD controller when a record update removes/replaces a file or a
	 * record is deleted — so `beforeMediaDelete`/`afterMediaDelete` (and `onMediaError`)
	 * fire for backend-initiated deletions just like for the direct delete route.
	 *
	 * Unlike the HTTP delete route, this does NOT run `mediaDeleteAccessCheck`: the
	 * deletion is a side effect of an already-authorized record update/delete, so the
	 * authorization decision was made at the record level. Deletion is best-effort per
	 * file (a failure is reported to `onMediaError` and logged, then skipped).
	 *
	 * `baseContext` carries the trusted server-side context (user, resourceSlug).
	 */
	/**
	 * Upload a file through the panel's media pipeline — the same code path as the admin
	 * upload routes: `beforeMediaUpload` hooks (transform/rename/reroute), the adapter
	 * (path containment, 128-bit random name), `afterMediaUpload` hooks, and
	 * `onMediaError` hooks on failure.
	 *
	 * The upload access-check hook runs only with `checkAccess: true` (your own code is
	 * trusted; `req.uploadMedia()` sets it for you because a user asked). Store the
	 * returned `{ key, bucket }` on your record; `url` is for display; `receipt` lets
	 * `user` delete the file through the media delete route.
	 *
	 * @example
	 * ```typescript
	 * const photo = await panel.uploadMedia(buffer, {
	 *   bucket: 'photos', path: 'receipts', filename: 'receipt.jpg', contentType: 'image/jpeg', user,
	 * });
	 * await em.persist(em.create(Receipt, { photo: { key: photo.key, bucket: photo.bucket } })).flush();
	 * ```
	 */
	uploadMedia(file: Buffer | Uint8Array, options: UploadMediaOptions = {}): Promise<UploadMediaResult> {
		return uploadMediaFile(this, file, options);
	}

	async deleteMediaFiles(files: MediaFileInfo[], baseContext: Partial<MediaHookContext> = {}): Promise<void> {
		for (const file of files) {
			const ctx: MediaHookContext = { ...baseContext, operation: 'delete', key: file.key, bucket: file.bucket };
			try {
				await this.executeMediaHooks('beforeMediaDelete', ctx);
				await this._mediaManager.deleteFiles([file]);
				await this.executeMediaHooks('afterMediaDelete', ctx);
			} catch (error) {
				ctx.error = error instanceof Error ? error : new Error(String(error));
				try {
					await this.executeMediaHooks('onMediaError', ctx);
				} catch (hookError) {
					this.getLogger().error('Error in onMediaError hook', { error: hookError });
				}
				this.getLogger().warn(`Failed to delete media ${file.key}`, { error });
			}
		}
	}

	// ============================================================================
	// Metadata & routes
	// ============================================================================

	/**
	 * Get panel metadata for frontend consumption
	 * Hidden resources (with static hidden = true) are excluded from navigation
	 * Can be filtered by registered metadata filter hook
	 */
	getMetadata(user?: AuthUser): PanelMetadata | Promise<PanelMetadata> {
		return buildPanelMetadata(this, user);
	}

	/**
	 * Get navigation badge values for all resources and pages (same visibility as getMetadata).
	 * Used by GET /meta/badges for initial load and refresh.
	 */
	async getBadges(
		user?: AuthUser,
		selection?: BadgeSelection,
	): Promise<{
		resources: Record<string, { value: string | number | null; color?: string } | null>;
		pages: Record<string, { value: string | number | null; color?: string } | null>;
	}> {
		return buildPanelBadges(this, user, selection);
	}

	/**
	 * Drop cached navigation badges (classes with `navigationBadgeTtl`): one resource's, or
	 * all without a slug. The panel calls it after its own writes; call it after writes
	 * your own code makes when a badge must update before its TTL ends.
	 */
	invalidateNavigationBadges(slug?: string): void {
		this.badgeCache.invalidate(slug);
	}

	/**
	 * Build the complete declarative route table: custom routes first (they win
	 * over `/:resource/...` patterns, matching v1 precedence), then all panel routes.
	 * Every handler is fully composed — adapters register these one-to-one.
	 */
	/**
	 * The credentials a route of these guards accepts (default: the panel guard), for the
	 * presence check adapters run before reading a large body. @internal
	 */
	credentialSpec(guards?: string[]): CredentialSpec | true {
		const auth = this._auth;
		if (!auth) return true;
		const names = guards ?? [auth.getPanelGuard()];
		return {
			cookies: names.flatMap(name => auth.sessionCookieNames(name)),
			bearer: names.some(name => auth.getGuard(name)?.kind === 'token'),
		};
	}

	getRouteTable(): RouteDefinition[] {
		// All route() routes are composed first (custom routes win over `/:resource`
		// patterns, preserving v1 precedence). Admin-marked routes are prefixed with
		// the base path; bare/view routes stay top-level. The SPA catch-all is added
		// last in serveAdminSpa, so a bare view route at '/' still beats the fallback.
		const routes: RouteDefinition[] = this._routes.map(route => {
			// A route that needs a signed-in user and takes large bodies refuses requests
			// without credentials before their body is read
			const options = route.options;
			const optionsRequire =
				options?.auth === 'required' ||
				(options?.auth === undefined &&
					(options?.guard !== undefined ||
						options?.abilities !== undefined ||
						options?.freshAuth !== undefined));
			const authRequired =
				(!route.admin && optionsRequire) ||
				(route.admin?.auth === 'required' && (this._auth !== undefined || route.admin.failClosed));
			const guards = guardList(route.admin ? route.admin.guard : options?.guard);
			return {
				method: route.method,
				path: route.admin ? `${this._basePath}${route.path}` : route.path,
				handler: composeRoute(this, route),
				source: route.source,
				...(route.options?.bodyLimit ? { bodyLimit: route.options.bodyLimit } : {}),
				...(route.options?.bodyLimit && authRequired
					? { requiresCredentials: this.credentialSpec(guards) }
					: {}),
				...(route.options?.body === 'form' ? { body: 'form' as const } : {}),
			};
		});

		// viewsOnly(): the panel's own API is not served; `/auth/*` stays while auth() is
		// configured (views sign in through it)
		// viewsOnly(): sign-in, and the signed private-media links view pages may show
		const privateFile = `${this.getBasePath()}/media/file/:bucket/:token`;
		const panelRoutes = buildPanelRouteTable(this).filter(
			route =>
				!this._viewsOnly || route.source === 'auth' || (route.method === 'GET' && route.path === privateFile),
		);
		return [...routes, ...panelRoutes].map(route => ({
			...route,
			handler: withRequestLifecycle(this, route.handler),
		}));
	}

	/**
	 * Serve only views and the app's own routes: no resource API, no admin client (no SPA
	 * shell, no catch-all, no bundled `/assets`). `/auth/*` stays when `auth()` is
	 * configured, so view pages can sign in, and so does the signed private-media file
	 * route (`GET <basePath>/media/file/:bucket/:token`). For a public website on KratosJs:
	 * `Panel.make('web').viewsOnly()`. Check what is served with {@link printRoutes}.
	 */
	viewsOnly(enabled = true): this {
		this._viewsOnly = enabled;
		return this;
	}

	/** True after {@link viewsOnly}. */
	isViewsOnly(): boolean {
		return this._viewsOnly;
	}

	/**
	 * The route table as text, one `METHOD /path (source)` line per route, in match order:
	 * what the panel serves (static mounts, the admin client and the not-found handler come
	 * after these).
	 *
	 * @example console.log(panel.printRoutes());
	 */
	printRoutes(): string {
		const table = this._routeTable ?? this.getRouteTable();
		return table.map(route => `${route.method} ${route.path} (${route.source})`).join('\n');
	}
}
