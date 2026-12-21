import type { KratosMiddleware } from '../http/types';
import type { Panel } from '../Panel';
import { continueWithUser } from '../http/context';
import { sendError } from '../http/errors';
import { UnauthorizedError } from '../http/HttpError';
import { t } from '../i18n/serverT';
import { authStep, guardList } from '../auth/middleware';
import { VIEW_HEADER, VIEW_LOCATION_HEADER } from './protocol';
import { withRedirectParam } from './redirect';
import { setViewCacheHeaders } from './ViewService';

/**
 * HTML-aware auth for protected view pages. Unlike {@link requireAuth} (which always
 * 401s JSON), a browser navigation is redirected to the login page while a
 * client-router (view XHR) request gets a 409 with `X-Kratos-Location` so the router
 * can hard-navigate. `onAuthFailure: 'json'` opts back into a plain 401.
 *
 * The user signs in with a session guard of the views (`views({ guard })`, default the
 * panel guard), or the guard(s) given here. A write still needs the session's CSRF token
 * (419), which the views client router sends.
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
export function viewAuth(
	panel: Panel,
	opts?: { onAuthFailure?: 'redirect' | 'json'; guard?: string | string[] },
): KratosMiddleware {
	const onAuthFailure = opts?.onAuthFailure ?? 'redirect';
	const guards = guardList(opts?.guard);
	return async (req, reply, next) => {
		if (panel.getAuthService()) {
			let answered = true;
			const step = authStep(panel, { mode: 'optional', guard: guards ?? panel.getViewGuards() });
			await step(req, reply, async () => {
				answered = false;
			});
			// A refused credential (an invalid token, a write without its CSRF token) is answered
			if (answered) return;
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
 * CSRF protection for writes (POST, PUT, PATCH, DELETE): the Origin check (a request with
 * neither `Origin` nor `Sec-Fetch-Site` is refused, 403) and the session-bound token in the
 * `X-Kratos-CSRF` header (or a `_csrf` form field), 419 otherwise. The token is the session's
 * (the views guards, or `guard`) or, before sign-in, the one bound to the flow cookie. Pages
 * get it as the shared `csrfToken` prop; the Views client router sends it. Turned off by
 * `views({ csrf: false })`.
 */
export function csrfProtection(panel: Panel, opts?: { guard?: string | string[] }): KratosMiddleware {
	const guards = guardList(opts?.guard);
	return async (req, reply, next) => {
		if (!panel.getResolvedViewsConfig().csrf) return next();
		if (await panel.verifyCsrf(req, reply, guards)) await next();
	};
}
