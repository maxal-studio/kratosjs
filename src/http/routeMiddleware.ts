import type { KratosMiddleware } from './types';
import type { Panel } from '../Panel';
import { authStep } from '../auth/middleware';
import { continueWithUser } from './context';
import type { AdminRouteConfig } from '../views/types';

/**
 * Symbol tagging the {@link adminRoute} marker middleware. `panel.route()` detects it
 * to prefix the route with the API base path and insert the admin auth step.
 */
export const ADMIN_ROUTE_MARKER = Symbol.for('kratosjs.adminRoute');

/**
 * Mark a `panel.route(...)` route as an admin/API route: the path is prefixed with the
 * panel base path and the admin request pipeline (auth + request context) is attached.
 * Spread it into `panel.route`:
 *
 * ```typescript
 * import { adminRoute } from '@maxal_studio/kratosjs';
 * panel.route('post', '/reindex', adminRoute(panel), async (req, reply) => {
 *   // req.authUser is populated; path is `${basePath}/reindex`
 *   reply.json({ ok: true });
 * });
 * ```
 *
 * It is a no-op middleware carrying configuration on {@link ADMIN_ROUTE_MARKER}; the
 * actual auth step and base-path prefix are applied by `panel.route()`.
 */
export function adminRoute(
	_panel: Panel,
	opts?: { auth?: 'required' | 'optional'; abilities?: string[] },
): KratosMiddleware & { [ADMIN_ROUTE_MARKER]: AdminRouteConfig } {
	const marker: KratosMiddleware = async (_req, _reply, next) => next();
	// Required auth fails closed (401 `auth_not_configured`) when the panel has no auth(),
	// like requireAuth (3.x let requests through). The guard is the panel guard (5.0).
	const auth = opts?.auth ?? 'required';
	(marker as any)[ADMIN_ROUTE_MARKER] = {
		auth,
		...(auth === 'required' ? { failClosed: true } : {}),
		...(opts?.abilities ? { abilities: opts.abilities } : {}),
	};
	return marker as KratosMiddleware & { [ADMIN_ROUTE_MARKER]: AdminRouteConfig };
}

/** Read the admin-route config off a handler, if it carries the marker. */
export function readAdminRouteMarker(handler: unknown): AdminRouteConfig | undefined {
	if (typeof handler === 'function' && (handler as any)[ADMIN_ROUTE_MARKER]) {
		return (handler as any)[ADMIN_ROUTE_MARKER] as AdminRouteConfig;
	}
	return undefined;
}

/** Options of {@link requireAuth} and {@link optionalAuth}: a guard name, a list, or with abilities. */
export type RouteAuthOptions = string | string[] | { guard?: string | string[]; abilities?: string[] };

function stepOptions(options: RouteAuthOptions | undefined): { guard?: string | string[]; abilities?: string[] } {
	if (options === undefined) return {};
	if (typeof options === 'string' || Array.isArray(options)) return { guard: options };
	return options;
}

/**
 * Require a signed-in user (JSON 401 without one). Use on a `panel.route(...)` that needs
 * auth but should NOT be base-path-prefixed (unlike {@link adminRoute}), or pass
 * `{ auth: 'required' }` / `{ guard }` as a route option.
 *
 * `guard` names the guard(s) accepted (default: the panel guard): a session guard's cookie,
 * or a token guard's `Authorization: Bearer` token (an `Authorization` header means tokens
 * only: no cookie fallback). `abilities` are what a token must hold (403 `missing_ability`).
 *
 * The panel's auth is looked up per request, so the order of `panel.auth()` and
 * `panel.route()` does not matter. Without `panel.auth()` every request gets a 401
 * (fails closed).
 */
export function requireAuth(panel: Panel, options?: RouteAuthOptions): KratosMiddleware {
	const step = authStep(panel, { ...stepOptions(options), mode: 'required', failClosed: true });
	return async (req, reply, next) => step(req, reply, () => continueWithUser(panel, req, next));
}

/**
 * Attach the user when the request carries a valid credential of the guard(s); never blocks
 * an anonymous request. An invalid bearer token is still 401, and a cookie session's write
 * still needs its CSRF token (419).
 */
export function optionalAuth(panel: Panel, options?: RouteAuthOptions): KratosMiddleware {
	const step = authStep(panel, { ...stepOptions(options), mode: 'optional' });
	return async (req, reply, next) => step(req, reply, () => continueWithUser(panel, req, next));
}
