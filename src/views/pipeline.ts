import type { KratosHandler, KratosMiddleware, KratosReply, KratosRequest } from '../http/types';
import type { Panel } from '../Panel';
import { composeHandler, localeContextStep, contextRunnerStep } from '../http/pipeline';
import { handleError } from '../http/errors';
import { authMiddleware, optionalAuthMiddleware } from '../auth/middleware';
import { ValidationError } from '../resource/types';
import type { BufferedRoute, KratosViewReply, ViewReplyOptions } from './types';
import { FLASH_COOKIE, VIEW_HEADER } from './protocol';
import { encodeFlash } from './flash';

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

	viewReply.status = (code: number) => {
		status = code;
		reply.status(code);
		return viewReply;
	};
	viewReply.header = (name: string, value: string) => {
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
			.handleView(req, reply, component, props, { ...options, status: options?.status ?? status });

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

	return viewReply;
}

/**
 * Error handling for the terminal route handler. A ValidationError thrown while
 * serving a client-router request becomes a 422 error bag so `useForm` can render
 * it; everything else falls through to the shared {@link handleError} (e.g. 400 for
 * JSON API routes). A no-JS form flow uses `reply.back({ errors })` explicitly.
 */
async function handleRouteError(req: KratosRequest, reply: KratosReply, error: unknown): Promise<void> {
	if (reply.sent) {
		console.error('[kratosjs] Unhandled route error after response was sent:', error);
		return;
	}
	if (error instanceof ValidationError && isViewRequest(req)) {
		reply.status(422).json({ errors: errorBag(error), message: error.message });
		return;
	}
	handleError(reply, error);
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
	options: { defaultStatus?: number } = {},
): KratosHandler {
	const steps: KratosMiddleware[] = [];

	steps.push(panel.ormContextStep());
	steps.push(localeContextStep(panel));

	// Populate req.publicMetadata (resolved, with the panel-title fallback) when the app
	// has configured public metadata — no middleware to attach.
	if (panel.getPublicMetadata() !== undefined) {
		steps.push(async (req, _reply, next) => {
			req.publicMetadata = await panel.resolvePublicMetadata(req);
			await next();
		});
	}

	if (route.admin) {
		const authManager = panel.getAuthManager();
		if (route.admin.auth === 'optional') {
			steps.push(optionalAuthMiddleware(authManager));
		} else if (authManager) {
			steps.push(authMiddleware(authManager));
		} else if (route.admin.failClosed) {
			// `{ auth: 'required' }` asked for explicitly: no auth configured → 401
			steps.push(async (_req, reply) => {
				reply.status(401).json({ error: 'Authentication is not configured', code: 'auth_not_configured' });
			});
		}
		// Otherwise required auth applies only when auth is configured (v1 registerRoute parity).
	}

	steps.push(contextRunnerStep(panel));

	// All but the last handler act as middleware; they receive the neutral reply.
	const userMiddlewares = route.handlers.slice(0, -1) as unknown as KratosMiddleware[];
	const userHandler = route.handlers[route.handlers.length - 1];
	steps.push(...userMiddlewares);

	const finalHandler: KratosHandler = async (req, reply) => {
		try {
			await userHandler(req, reply as KratosViewReply, async () => {});
		} catch (error) {
			await handleRouteError(req, reply, error);
		}
	};

	const composed = composeHandler(steps, finalHandler);
	return async (req, reply) => {
		// One view reply per request, handed to every step: middleware typed as
		// `KratosRouteFn` gets `view()`/`back()` too, and a status it sets is kept
		const viewReply = createViewReply(panel, req, reply, options.defaultStatus);
		if (options.defaultStatus) viewReply.status(options.defaultStatus);
		await composed(req, viewReply);
	};
}
