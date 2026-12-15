import type { KratosMiddleware } from './types';
import type { Panel } from '../Panel';
import { authMiddleware, optionalAuthMiddleware } from '../auth/middleware';
import { continueWithUser } from './context';
import { UnauthorizedError } from './HttpError';
import { sendError } from './errors';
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
	opts?: { auth?: 'required' | 'optional' },
): KratosMiddleware & { [ADMIN_ROUTE_MARKER]: AdminRouteConfig } {
	const marker: KratosMiddleware = async (_req, _reply, next) => next();
	// `{ auth: 'required' }` asked for explicitly fails closed (401) when the panel has no
	// auth(); the bare marker keeps v1 parity (auth applies only when configured)
	(marker as any)[ADMIN_ROUTE_MARKER] = {
		auth: opts?.auth ?? 'required',
		...(opts?.auth === 'required' ? { failClosed: true } : {}),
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

/**
 * Require a valid auth token (JSON 401 on failure). Use on a `panel.route(...)` that
 * needs auth but should NOT be base-path-prefixed (unlike {@link adminRoute}), or pass
 * `{ auth: 'required' }` as a route option.
 *
 * The panel's auth is looked up per request, so the order of `panel.auth()` and
 * `panel.route()` does not matter. Without `panel.auth()` every request gets a 401
 * (fails closed; v3 let requests through).
 */
export function requireAuth(panel: Panel): KratosMiddleware {
	let step: KratosMiddleware | undefined;
	return async (req, reply, next) => {
		const authManager = panel.getAuthManager();
		if (!authManager) {
			const error = new UnauthorizedError('Authentication is not configured', { code: 'auth_not_configured' });
			sendError(reply, error, req, { legacyErrorField: true });
			return;
		}
		step ??= authMiddleware(authManager);
		await step(req, reply, () => continueWithUser(panel, req, next));
	};
}

/** Attach the authenticated user when a valid token is present; never blocks. */
export function optionalAuth(panel: Panel): KratosMiddleware {
	let step: KratosMiddleware | undefined;
	return async (req, reply, next) => {
		step ??= optionalAuthMiddleware(panel.getAuthManager());
		await step(req, reply, () => continueWithUser(panel, req, next));
	};
}
