import type { KratosMiddleware } from '../http/types';
import type { Panel } from '../Panel';
import { optionalAuthMiddleware } from '../auth/middleware';
import { continueWithUser } from '../http/context';
import { sendError } from '../http/errors';
import { HttpError, UnauthorizedError } from '../http/HttpError';
import { t } from '../i18n/serverT';
import { CSRF_HEADER, VIEW_HEADER, VIEW_LOCATION_HEADER, csrfCookieName } from './protocol';
import { verifyCsrfToken } from './csrf';
import { withRedirectParam } from './redirect';
import { setViewCacheHeaders } from './ViewService';

/**
 * HTML-aware auth for protected view pages. Unlike {@link requireAuth} (which always
 * 401s JSON), a browser navigation is redirected to the login page while a
 * client-router (view XHR) request gets a 409 with `X-Kratos-Location` so the router
 * can hard-navigate. `onAuthFailure: 'json'` opts back into a plain 401.
 *
 * The login URL carries `?redirect=<the page asked for>`. The admin login follows it;
 * your own login route sends the user back with `reply.intended(fallback)` (or
 * `intendedPath(req, fallback)`), which accept only paths on this site.
 *
 * ```typescript
 * panel.route('get', '/dashboard', viewAuth(panel), (req, reply) =>
 *   reply.view('Dashboard', { user: req.authUser }));
 * ```
 */
export function viewAuth(panel: Panel, opts?: { onAuthFailure?: 'redirect' | 'json' }): KratosMiddleware {
	const onAuthFailure = opts?.onAuthFailure ?? 'redirect';
	return async (req, reply, next) => {
		const authManager = panel.getAuthManager();
		try {
			await optionalAuthMiddleware(authManager)(req, reply, async () => {});
		} catch {
			// treat as unauthenticated
		}

		if (req.authUser) {
			// The request context (getRequestContext().user, hooks' ctx.user) sees the user too
			await continueWithUser(panel, req, next);
			return;
		}

		if (onAuthFailure === 'json') {
			const error = new UnauthorizedError(t('core:auth.unauthorized_no_token'), { code: 'missing_credentials' });
			sendError(reply, error, req, { legacyErrorField: true });
			return;
		}

		// The login handler sends the user back with `reply.intended()` / `intendedPath(req)`
		const target = withRedirectParam(panel.getResolvedViewsConfig().loginPath, req.url);
		const isView = req.header(VIEW_HEADER) === 'true';
		setViewCacheHeaders(reply, isView ? 'json' : 'html');
		if (isView) {
			reply.status(409).header(VIEW_LOCATION_HEADER, target).json({ location: target });
		} else {
			reply.redirect(target, 302);
		}
	};
}

/**
 * CSRF protection (double-submit cookie) for non-GET routes. Verifies the signed
 * `kratosjs_csrf` cookie against the `X-Kratos-CSRF` header (or a `_csrf` field in a
 * JSON body). Add it to mutating view routes; the Views client router sends the header
 * automatically.
 */
export function csrfProtection(panel: Panel): KratosMiddleware {
	return async (req, reply, next) => {
		const method = req.method.toUpperCase();
		if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
			await next();
			return;
		}
		const bodyToken = (req.body as { _csrf?: unknown } | undefined)?._csrf;
		const submitted = req.header(CSRF_HEADER) ?? (typeof bodyToken === 'string' ? bodyToken : undefined);
		if (!verifyCsrfToken(req.cookies[csrfCookieName()], submitted, panel.getCsrfSecret())) {
			const error = new HttpError(419, t('core:auth.csrf_mismatch'), { code: 'csrf_mismatch' });
			sendError(reply, error, req, { legacyErrorField: true });
			return;
		}
		await next();
	};
}
