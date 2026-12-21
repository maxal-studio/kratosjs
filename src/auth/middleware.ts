/**
 * The auth step of a route (5.0 guards): which guards it accepts, whether a user is required
 * and the abilities a token must hold. `requireAuth`/`optionalAuth` (src/http/routeMiddleware.ts),
 * the panel API, `adminRoute` and the views pipeline all build it here.
 */
import type { KratosMiddleware } from '../http/types.js';
import type { Panel } from '../Panel.js';
import { UnauthorizedError } from '../http/HttpError.js';
import { sendError } from '../http/errors.js';
import { sendAuthError } from './routes.js';

/** What a route's auth step accepts. */
export interface AuthStepOptions {
	/** The guard(s) accepted, in order. Default: the panel guard. */
	guard?: string | string[];
	/** `'required'` answers 401 without a user; `'optional'` lets the request through. */
	mode: 'required' | 'optional';
	/** Abilities a token must hold (a session holds every ability). 403 `missing_ability`. */
	abilities?: string[];
	/**
	 * Without `panel.auth()`: answer 401 `auth_not_configured` (true) or let the request
	 * through (false, the panel API in development).
	 */
	failClosed?: boolean;
}

/** Normalise a guard option to a list (undefined: the panel guard). @internal */
export function guardList(guard: string | string[] | undefined): string[] | undefined {
	if (guard === undefined) return undefined;
	const list = Array.isArray(guard) ? guard : [guard];
	if (list.length === 0 || list.some(name => typeof name !== 'string' || name === '')) {
		throw new Error('[kratosjs] A route guard must be a guard name or a list of guard names.');
	}
	return list;
}

/** A route's auth step. The panel's auth is read per request, so `panel.auth()` may come later. */
export function authStep(panel: Panel, options: AuthStepOptions): KratosMiddleware {
	const guards = guardList(options.guard);
	let checked = false;
	return async (req, reply, next) => {
		const auth = panel.getAuthService();
		if (!auth) {
			if (options.mode === 'required' && options.failClosed) {
				const error = new UnauthorizedError('Authentication is not configured', {
					code: 'auth_not_configured',
				});
				sendError(reply, error, req, { legacyErrorField: true });
				return;
			}
			return next();
		}
		const accepted = guards ?? [auth.getPanelGuard()];
		if (!checked) {
			const unknown = accepted.filter(name => !auth.getGuard(name));
			if (unknown.length > 0) {
				throw new Error(
					`[kratosjs] A route accepts the guard "${unknown[0]}", which auth({ guards }) does not define.`,
				);
			}
			checked = true;
		}
		let ok: boolean;
		try {
			ok = await auth.authenticateRequest(req, reply, {
				guards: accepted,
				mode: options.mode,
				...(options.abilities ? { abilities: options.abilities } : {}),
			});
		} catch (error) {
			// The store or the user lookup failed: answer here (the route's own errors pass)
			sendAuthError(reply, req, error, 503, 'core:auth.request_failed');
			return;
		}
		if (ok) await next();
	};
}
