import type { KratosHandler, KratosMiddleware, KratosRequest, KratosReply, RouteDefinition } from './types';
import { handleError, sendError } from './errors';
import { NotFoundError } from './HttpError';
import type { Panel } from '../Panel';
import type { RequestContext } from '../RequestContext';
import { requestContextStorage } from '../RequestContextStorage';
import { buildRequestContext, withEm } from './context';
import { authStep } from '../auth/middleware';
import { authRouteDefinitions } from '../auth/routes';
import { connectedAppsRoutes, oauthServerRoutes, type OAuthRoutesContext } from '../auth/oauthServer/routes';
import { SchemaController } from '../panel/controllers/SchemaController';
import { CrudController } from '../panel/controllers/CrudController';
import { RelationController } from '../panel/controllers/RelationController';
import { MediaController } from '../panel/controllers/MediaController';
import { RevealController } from '../panel/controllers/RevealController';
import { SearchController } from '../panel/controllers/SearchController';
import { PageController } from '../panel/controllers/PageController';
import { t } from '../i18n/serverT';
import { getLogger } from './logger';

/**
 * Compose middleware steps and a final handler into ONE neutral handler.
 *
 * This is the heart of the pluggable-HTTP design: core composes the whole
 * per-route pipeline (ORM context, locale context, auth, resource resolution,
 * request context, controller) into a single function, so adapters never
 * implement middleware ordering, short-circuiting, or error propagation.
 *
 * Semantics:
 * - Steps run in order; a step continues the chain by awaiting `next()`.
 * - A step that responds (reply.sent) without calling `next()` short-circuits;
 *   the chain also stops early if a step responded before calling `next()`.
 * - `next()` returns a promise, so AsyncLocalStorage wrappers
 *   (`requestContextStorage.run(ctx, () => next())`) and MikroORM's
 *   `RequestContext.create(em, next)` hold across the entire downstream chain.
 * - Any error thrown by a step or the handler is mapped by {@link handleError}
 *   unless a response was already sent.
 */
export function composeHandler(steps: KratosMiddleware[], handler: KratosHandler): KratosHandler {
	return async (req: KratosRequest, reply: KratosReply): Promise<void> => {
		let lastIndex = -1;

		const dispatch = async (index: number): Promise<void> => {
			if (index <= lastIndex) {
				throw new Error('[kratosjs] next() called multiple times in the same middleware');
			}
			lastIndex = index;

			if (reply.sent) {
				return;
			}

			if (index === steps.length) {
				await handler(req, reply);
				return;
			}

			await steps[index](req, reply, () => dispatch(index + 1));
		};

		try {
			await dispatch(0);
		} catch (error) {
			if (!reply.sent) {
				sendError(reply, error, req);
			} else {
				getLogger().error('Unhandled error after response was sent', { error });
			}
		}
	};
}

// ============================================================================
// Panel pipeline
// ============================================================================

/**
 * Locale-only request context, established for EVERY route (auth, resource, media…)
 * up front so server `t()` localizes even on routes that run before the richer
 * resource context. The full `contextRunner` below nests a fuller context inside this.
 */
export function localeContextStep(panel: Panel): KratosMiddleware {
	return async (req, _reply, next) => {
		const localeContext: RequestContext = withEm(panel, {
			request: req,
			ip: req.ip,
			activeLocale: panel.resolveLocale({
				query: req.query as Record<string, unknown>,
				headers: req.headers,
			}),
			query: req.query,
			headers: req.headers,
		});
		await requestContextStorage.run(localeContext, () => next());
	};
}

/** Run the rest of the chain inside the full request context (after auth populated req.authUser). */
export function contextRunnerStep(panel: Panel): KratosMiddleware {
	return async (req, _reply, next) => {
		const context = buildRequestContext(panel, req);
		await requestContextStorage.run(context, () => next());
	};
}

/** Resolve `/:resource/...` routes to a registered resource, 404 otherwise. */
function resolveResourceStep(panel: Panel): KratosMiddleware {
	return async (req, reply, next) => {
		const resourceSlug = req.params.resource;
		const resource = panel.getResource(resourceSlug);

		if (!resource) {
			const error = new NotFoundError(t('core:resource.not_found', { slug: resourceSlug }), {
				code: 'resource_not_found',
			});
			sendError(reply, error, req);
			return;
		}

		req.panelResource = resource;
		await next();
	};
}

export interface PanelPipelineOptions {
	auth: 'required' | 'optional' | 'none';
	requiresResource?: boolean;
}

/**
 * Compose a controller handler with the standard panel pipeline, replicating the
 * exact v1 order: ORM context → locale context → panel middleware → auth →
 * resource resolution → full request context → handler.
 */
export function composePanelHandler(
	panel: Panel,
	handler: KratosHandler,
	options: PanelPipelineOptions,
): KratosHandler {
	const steps: KratosMiddleware[] = [];

	// Request-scoped MikroORM context (forked EntityManager) for every request
	steps.push(panel.ormContextStep());

	// Locale context for every route (so t() localizes early)
	steps.push(localeContextStep(panel));

	// Panel-level middleware (logging, rate limiting, ...)
	steps.push(...panel.getMiddleware());

	// Auth: the panel API accepts only the panel guard (a token never reaches it). Without
	// auth() (development) the API is open; start() refuses that in production.
	if (options.auth !== 'none') {
		steps.push(authStep(panel, { mode: options.auth }));
	}

	// Resource resolution for /:resource/... routes
	if (options.requiresResource) {
		steps.push(resolveResourceStep(panel));
	}

	// Full request context AFTER auth so context.user is set
	steps.push(contextRunnerStep(panel));

	// panel.use(mw, { after: 'auth' }): sees req.auth and its session
	steps.push(...panel.getAfterAuthMiddleware('panel'));

	return composeHandler(steps, handler);
}

/**
 * Build the panel's declarative route table — every framework endpoint with its
 * fully composed handler, paths already prefixed with the panel base path.
 * Replaces the v1 Express `buildPanelRouter`. Order matters: adapters register
 * routes in table order and MUST preserve it as match precedence.
 */
export function buildPanelRouteTable(panel: Panel): RouteDefinition[] {
	const basePath = panel.getBasePath();
	const routes: RouteDefinition[] = [];

	const schemaController = new SchemaController(panel);
	const crudController = new CrudController(panel);
	const relationController = new RelationController(panel);
	const mediaController = new MediaController(panel);
	const searchController = new SearchController(panel);
	const revealController = new RevealController(panel);
	const pageController = new PageController(panel);

	// OAuth server: at the site's root whatever the base path is, and before the panel's own
	// routes (`/:resource/:id` would match with an empty base path)
	const auth = panel.getAuthService();
	const oauth = auth?.oauthServer;
	if (auth && oauth) {
		const loginPath = () => oauth.config.loginPath ?? `${panel.getPanelPath().replace(/\/+$/, '')}/login`;
		const renderView: OAuthRoutesContext['renderView'] = (req, reply, view, props) =>
			panel
				.getViewService()
				.handleView(req, reply, view, { ...props }, { hydrate: false }, { cacheControl: true });
		for (const route of oauthServerRoutes({ auth, oauth, loginPath, renderView })) {
			routes.push({
				...route,
				handler: composePanelHandler(panel, route.handler, { auth: 'none' }),
				source: 'auth',
			});
		}
	}

	const add = (
		method: RouteDefinition['method'],
		path: string,
		handler: KratosHandler,
		options: PanelPipelineOptions,
		source: RouteDefinition['source'] = 'panel',
		bodyLimit?: string,
	) => {
		routes.push({
			method,
			path: `${basePath}${path}`,
			handler: composePanelHandler(panel, handler, options),
			source,
			...(bodyLimit ? { bodyLimit } : {}),
			// Large bodies only from requests that carry credentials (checked before parsing)
			...(bodyLimit && options.auth === 'required' && panel.getAuthService()
				? { requiresCredentials: panel.credentialSpec() }
				: {}),
		});
	};
	// Files travel as base64 JSON: the upload routes get their own, larger limit
	const uploadBodyLimit = panel.getUploadBodyLimit();

	// Panel metadata + badges (optional auth)
	add(
		'GET',
		'/meta',
		async (req, reply) => {
			const metadata = await panel.getMetadata(req.authUser);
			reply.json(metadata);
		},
		{ auth: 'optional' },
	);
	add(
		'GET',
		'/meta/badges',
		async (req, reply) => {
			// `?resources=a,b&pages=c` asks for some badges only (all by default),
			// `&changed=a` for a's badge as it is after a write
			const list = (value: unknown) => (typeof value === 'string' ? value.split(',').filter(Boolean) : undefined);
			const badges = await panel.getBadges(req.authUser, {
				resources: list(req.query.resources),
				pages: list(req.query.pages),
				changed: auth && !req.authUser ? undefined : list(req.query.changed)?.slice(0, 50),
			});
			reply.json(badges);
		},
		{ auth: 'optional' },
	);

	// Auth routes (before resource routes). No auth requirement; the ORM/locale
	// steps and panel middleware still apply. Each route checks its own CSRF.
	if (auth) {
		const defaultGuard = () =>
			panel.isViewsOnly() ? (panel.getViewGuards()[0] ?? auth.getPanelGuard()) : auth.getPanelGuard();
		for (const authRoute of authRouteDefinitions(auth, defaultGuard)) {
			add(authRoute.method, `/auth${authRoute.path}`, authRoute.handler, { auth: 'none' }, 'auth');
		}
		for (const route of oauth ? connectedAppsRoutes(auth, oauth) : []) {
			add(route.method, `/auth${route.path}`, route.handler, { auth: 'none' }, 'auth');
		}
	}

	// Page routes (before resource routes to avoid conflicts)
	add('GET', '/pages/:page', pageController.handlePageData.bind(pageController), { auth: 'required' });
	// A form block's onSubmit (FormBlock.onSubmit): page access, the block's form validates
	add('POST', '/pages/:page/blocks/:block/submit', pageController.handleBlockSubmit.bind(pageController), {
		auth: 'required',
	});

	// Global search endpoint (before resource routes)
	add('POST', '/global-search', searchController.handleGlobalSearch.bind(searchController), { auth: 'required' });

	// Generic media upload/delete routes (before resource routes to avoid conflicts)
	add(
		'POST',
		'/media/upload',
		mediaController.handleUpload.bind(mediaController),
		{ auth: 'required' },
		'panel',
		uploadBodyLimit,
	);
	add('POST', '/media/delete', mediaController.handleDelete.bind(mediaController), { auth: 'required' });
	// Private local files: the signed URL is the credential (no session needed)
	add('GET', '/media/file/:bucket/:token', mediaController.handlePrivateFile.bind(mediaController), { auth: 'none' });

	// Resource routes with :resource parameter (require resource resolution)
	const resource = { auth: 'required' as const, requiresResource: true };

	// Schema routes
	add('GET', '/:resource/schema/form', schemaController.handleFormSchema.bind(schemaController), resource);
	add('GET', '/:resource/schema/table', schemaController.handleTableSchema.bind(schemaController), resource);

	// CRUD routes
	add('POST', '/:resource', crudController.handleCreate.bind(crudController), resource);

	// Relations routes (must be before /:resource/:id to avoid route conflict)
	add('GET', '/:resource/relations', relationController.handleRelations.bind(relationController), resource);
	add(
		'POST',
		'/:resource/:id/relations/:relationName/list',
		relationController.handleRelationData.bind(relationController),
		resource,
	);
	add(
		'POST',
		'/:resource/:id/relations/:relationName',
		relationController.handleCreateRelation.bind(relationController),
		resource,
	);
	add(
		'PATCH',
		'/:resource/:id/relations/:relationName/:pivotId',
		relationController.handleUpdateRelation.bind(relationController),
		resource,
	);

	// Media upload/delete routes
	add(
		'POST',
		'/:resource/media/upload',
		mediaController.handleUpload.bind(mediaController),
		resource,
		'panel',
		uploadBodyLimit,
	);
	add('POST', '/:resource/media/delete', mediaController.handleDelete.bind(mediaController), resource);

	add('GET', '/:resource/:id', crudController.handleFindById.bind(crudController), resource);
	add('POST', '/:resource/reveal', revealController.handleReveal.bind(revealController), resource);
	add('POST', '/:resource/list', crudController.handleList.bind(crudController), resource);
	add('POST', '/:resource/widgets', crudController.handleWidgets.bind(crudController), resource);
	add('POST', '/:resource/export', crudController.handleExport.bind(crudController), resource);
	add('POST', '/:resource/update/:id', crudController.handleUpdate.bind(crudController), resource);
	add('POST', '/:resource/bulk-delete', crudController.handleDelete.bind(crudController), resource);
	add('POST', '/:resource/actions', crudController.handleAction.bind(crudController), resource);

	return routes;
}
