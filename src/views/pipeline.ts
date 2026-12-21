import { withResponseSchemas } from '../http/routeSchema';
import type { KratosHandler, KratosMiddleware, KratosReply, KratosRequest } from '../http/types';
import type { Panel } from '../Panel';
import { composeHandler, localeContextStep, contextRunnerStep } from '../http/pipeline';
import { sendError } from '../http/errors';
import { setRouteSecurityHeaders } from '../http/reply';
import { authStep } from '../auth/middleware';
import { isBearer } from '../auth/AuthService';
import { ValidationError } from '../resource/types';
import { isHttpError } from '../http/HttpError';
import { acceptsHtml, describeViewError, fallbackErrorHtml } from './errors';
import type { BufferedRoute, KratosViewReply, ViewReplyOptions } from './types';
import { FLASH_COOKIE, VIEW_HEADER } from './protocol';
import { encodeFlash } from './flash';
import { intendedPath } from './redirect';
import { setViewCacheHeaders, type ViewHeadersSet } from './ViewService';

/** True when the request came from the client router (expects a JSON page, not HTML). */
function isViewRequest(req: KratosRequest): boolean {
	return req.header(VIEW_HEADER) === 'true';
}

/** Build the `{ field: message }` error bag from a ValidationError. */
function errorBag(error: ValidationError): Record<string, string> {
	const key = error.field ?? '_error';
	return { [key]: error.message };
}

/**
 * Where `reply.back()` goes: the Referer's path when it is on this site, else the
 * fallback. A Referer on another origin (or a protocol-relative `//host` value) is never
 * followed, so a link from another site can't turn `back()` into an open redirect.
 */
export function backTarget(req: KratosRequest, fallback = '/'): string {
	const referer = req.header('referer');
	if (!referer) return fallback;
	try {
		const base = `${req.protocol || 'http'}://${req.host || 'localhost'}`;
		const url = new URL(referer, base);
		if (url.origin !== new URL(base).origin) return fallback;
		// A same-origin path that normalised to `//host` would leave the site
		if (url.pathname.startsWith('//') || url.pathname.startsWith('/\\')) return fallback;
		return `${url.pathname}${url.search}` || fallback;
	} catch {
		return fallback;
	}
}

/**
 * Wrap the neutral reply into a {@link KratosViewReply} by delegation, adding
 * `view()` and `back()`. Every route step (user middleware included) receives it.
 *
 * The chainable methods are overridden to return the view reply, so
 * `reply.status(404).view(...)` works, and the status set with `reply.status()` is
 * remembered: `reply.view()` keeps it instead of answering 200.
 */
function createViewReply(
	panel: Panel,
	req: KratosRequest,
	reply: KratosReply,
	defaultStatus?: number,
): KratosViewReply {
	const viewReply = Object.create(reply) as KratosViewReply;
	// The status the route chose (`reply.status()`), else the route's preset (404 for notFound)
	let status = defaultStatus;
	// Cache headers the route chose: view() keeps them (see setViewCacheHeaders)
	const headersSet: ViewHeadersSet = {};

	viewReply.status = (code: number) => {
		status = code;
		reply.status(code);
		return viewReply;
	};
	viewReply.header = (name: string, value: string) => {
		const lower = name.toLowerCase();
		if (lower === 'cache-control') headersSet.cacheControl = true;
		if (lower === 'vary') headersSet.vary = value;
		reply.header(name, value);
		return viewReply;
	};
	viewReply.cookie = (name, value, options) => {
		reply.cookie(name, value, options);
		return viewReply;
	};
	viewReply.clearCookie = (name, options) => {
		reply.clearCookie(name, options);
		return viewReply;
	};

	viewReply.view = (component: string, props: Record<string, unknown> = {}, options?: ViewReplyOptions) =>
		panel
			.getViewService()
			.handleView(req, reply, component, props, { ...options, status: options?.status ?? status }, headersSet);

	viewReply.back = (data, options) => {
		const referer = backTarget(req, options?.fallback ?? '/');
		if (data?.errors) {
			reply.cookie(FLASH_COOKIE, encodeFlash({ errors: data.errors }), {
				httpOnly: true,
				path: '/',
				sameSite: 'lax',
				maxAge: 15_000,
			});
		}
		reply.redirect(referer, 303);
	};

	viewReply.intended = fallback => {
		reply.redirect(intendedPath(req, fallback), 303);
	};

	return viewReply;
}

/**
 * Error handling for a `panel.route()` route (its middleware and handler).
 *
 * - A `ValidationError` on a client-router request becomes a 422 `{ errors }` bag so
 *   `useForm` can show it (a no-JS form flow uses `reply.back({ errors })` instead).
 * - Admin/API routes ({@link adminRoute}) and requests that want neither a page nor
 *   HTML (an API client) get the API's JSON error from {@link handleError}.
 * - A page request (a browser navigation asking for `text/html`, or a client-router
 *   visit) gets a page with the error's status: a 404 renders `panel.notFound()`, other
 *   errors `panel.errorView()`; without them (or when they fail) a browser gets a plain
 *   HTML page and the client router the JSON error (it then loads the URL as a page).
 *   Messages follow the API's rule: only typed errors show theirs ({@link describeViewError}).
 */
async function handleRouteError(
	panel: Panel,
	req: KratosRequest,
	reply: KratosViewReply,
	error: unknown,
	route: { admin: boolean; notFound: boolean },
): Promise<void> {
	if (reply.sent) {
		req.log.error('Route error after the response was sent', { error, method: req.method, path: req.path });
		return;
	}
	const isView = isViewRequest(req);
	if (error instanceof ValidationError && isView) {
		setViewCacheHeaders(reply, 'json');
		reply.status(422).json({ errors: errorBag(error), message: error.message });
		return;
	}
	if (route.admin || !(isView || acceptsHtml(req))) {
		sendError(reply, error, req);
		return;
	}

	const info = describeViewError(error, req);
	if (info.status === 404 && !route.notFound && (await panel.renderNotFound(req, reply))) {
		return;
	}
	const errorView = panel.getErrorView();
	if (isView && !errorView) {
		sendError(reply, error, req);
		return;
	}

	if (info.status >= 500 && !isHttpError(error)) {
		req.log.error('Unhandled error', { error, method: req.method, path: req.path });
	}
	if (isHttpError(error)) {
		for (const [name, value] of Object.entries(error.headers ?? {})) reply.header(name, value);
	}
	reply.status(info.status);
	if (errorView) {
		try {
			if (typeof errorView === 'string') {
				const props = {
					status: info.status,
					message: info.message,
					...(info.code ? { code: info.code } : {}),
					...(info.requestId ? { requestId: info.requestId } : {}),
				};
				await reply.view(errorView, props, { status: info.status });
			} else {
				await errorView(req, reply, info);
			}
		} catch (renderError) {
			req.log.error('panel.errorView() failed to render', { error: renderError });
		}
		if (reply.sent) return;
		reply.status(info.status);
	}
	if (isView) {
		reply.json({
			message: info.message,
			...(info.code ? { code: info.code } : {}),
			...(info.requestId ? { requestId: info.requestId } : {}),
		});
	} else {
		reply.html(fallbackErrorHtml(info));
	}
}

/**
 * Compose a `panel.route(...)` route into a neutral handler.
 *
 * Bare routes (public views / custom routes) get: ORM context → locale → request
 * context → user middleware → handler, with a view-capable reply and view-aware
 * error handling. Admin-marked routes ({@link adminRoute}) additionally insert the
 * auth step before the request context (base-path prefixing is done by the caller).
 */
export function composeRoute(
	panel: Panel,
	route: BufferedRoute,
	options: { defaultStatus?: number; notFound?: boolean } = {},
): KratosHandler {
	const steps: KratosMiddleware[] = [];

	steps.push(panel.ormContextStep());
	steps.push(localeContextStep(panel));

	// panel.use() middleware for routes (scope 'all' or 'routes')
	steps.push(...panel.getRouteMiddleware());

	// Populate req.publicMetadata (resolved, with the panel-title fallback) when the app
	// has configured public metadata — no middleware to attach.
	if (panel.getPublicMetadata() !== undefined) {
		steps.push(async (req, _reply, next) => {
			req.publicMetadata = await panel.resolvePublicMetadata(req);
			await next();
		});
	}

	if (route.admin) {
		// The panel guard unless the route names its own; without auth() a required route
		// answers 401 only when it asked for auth explicitly (failClosed)
		steps.push(
			authStep(panel, {
				mode: route.admin.auth,
				...(route.admin.failClosed ? { failClosed: true } : {}),
				...(route.admin.guard !== undefined ? { guard: route.admin.guard } : {}),
				...(route.admin.abilities ? { abilities: route.admin.abilities } : {}),
			}),
		);
	}

	steps.push(contextRunnerStep(panel));

	// Errors from the route's own middleware and handler (inside the request context, so
	// an error page can render with the locale and `t()`)
	const errorRoute = { admin: route.admin !== undefined, notFound: options.notFound === true };
	steps.push(async (req, reply, next) => {
		try {
			await next();
		} catch (error) {
			await handleRouteError(panel, req, reply as KratosViewReply, error, errorRoute);
		}
	});

	// A `body: 'form'` route takes urlencoded posts, which a cross-site HTML form can send:
	// the session-bound CSRF token (`_csrf` field or `X-Kratos-CSRF`) and the Origin check run
	// before the route's own middleware (unless `views({ csrf: false })`)
	if (route.options?.body === 'form') {
		steps.push(async (req, reply, next) => {
			const auth = panel.getAuthService();
			if (!auth || !panel.getResolvedViewsConfig().csrf) return next();
			// A bearer token is no cookie: no browser sends it on its own, and with it the auth
			// step consults token guards only (never a cookie session)
			const authorization = req.header('authorization');
			if (authorization !== undefined && isBearer(authorization)) return next();
			const routeGuards = route.admin?.guard ?? route.options?.guard;
			const guards = routeGuards === undefined ? panel.getViewGuards() : [routeGuards].flat();
			if (await auth.verifyCsrf(req, reply, guards)) await next();
		});
	}

	// All but the last handler act as middleware; they receive the neutral reply.
	const userMiddlewares = route.handlers.slice(0, -1) as unknown as KratosMiddleware[];
	const userHandler = route.handlers[route.handlers.length - 1];
	steps.push(...userMiddlewares);

	const finalHandler: KratosHandler = async (req, reply) => {
		const viewReply = reply as KratosViewReply;
		// Declared response schemas: 2xx JSON answers are checked and parsed before they leave
		const responses = route.options?.schema?.response;
		if (!responses) {
			await userHandler(req, viewReply, async () => {});
			return;
		}
		const checked = withResponseSchemas(req, viewReply, viewReply, responses);
		await userHandler(req, checked.reply, async () => {});
		await checked.settle();
	};

	const composed = composeHandler(steps, finalHandler);
	const securityHeaders = route.options?.securityHeaders;
	return async (req, reply) => {
		// The route's own security headers (`{ securityHeaders }`), over the panel's
		if (securityHeaders) setRouteSecurityHeaders(reply, securityHeaders);
		// One view reply per request, handed to every step: middleware typed as
		// `KratosRouteFn` gets `view()`/`back()` too, and a status it sets is kept
		const viewReply = createViewReply(panel, req, reply, options.defaultStatus);
		if (options.defaultStatus) viewReply.status(options.defaultStatus);
		await composed(req, viewReply);
	};
}
