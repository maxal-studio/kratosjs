/**
 * The sign-in routes, under `${basePath}/auth` (5.0):
 *
 * | Method | Path         | What                                                                     |
 * | ------ | ------------ | ------------------------------------------------------------------------ |
 * | GET    | `/providers` | the guard's sign-in buttons                                              |
 * | GET    | `/csrf`      | `{ csrfToken }`: the session's, or a pre-session one bound to a flow cookie |
 * | POST   | `/login`     | `{ provider, guard?, ...credentials }` → `authenticated` or `challenge`  |
 * | POST   | `/challenge` | `{ type, payload, guard? }` → the next step or `authenticated`           |
 * | GET    | `/me`        | `{ user, csrfToken }`, or 401 with a pre-session `csrfToken`             |
 * | POST   | `/logout`    | `{ everywhere?, guard? }`                                                |
 *
 * Every write runs the Origin check (a request with neither `Origin` nor `Sec-Fetch-Site` is
 * refused) and needs a CSRF token in `X-Kratos-CSRF`: `/login` the pre-session token (login
 * CSRF), `/challenge` the pending sign-in's, `/logout` the session's. `guard` defaults to the
 * panel guard (the views guard on a `viewsOnly()` panel) and must be a session guard.
 */
import type { HttpMethod, KratosHandler, KratosReply, KratosRequest } from '../http/types.js';
import { HttpError, isHttpError } from '../http/HttpError.js';
import { sendError } from '../http/errors.js';
import { codeForStatus } from '../http/errorFormat.js';
import { t } from '../i18n/serverT.js';
import { getLogger } from '../http/logger.js';
import type { AuthService } from './AuthService.js';
import type { AuthButtonConfig } from './types.js';

/**
 * Answer a failed auth request. Typed errors (core's, or an `HttpError` a hook or method
 * throws) keep their message and status; anything else is logged and answered with a generic
 * message, so driver errors and stack details never reach the client.
 */
export function sendAuthError(
	reply: KratosReply,
	req: KratosRequest | undefined,
	error: unknown,
	status: number,
	fallbackKey: string,
): void {
	let typed: unknown = error;
	if (!isHttpError(error)) {
		getLogger().error('auth request failed', { error });
		typed = new HttpError(status, t(fallbackKey), { code: codeForStatus(status) });
	}
	sendError(reply, typed, req, { legacyErrorField: true });
}

const bodyOf = (req: KratosRequest): Record<string, unknown> =>
	req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : {};

/** The sign-in routes (relative to `${basePath}/auth`). @internal */
export function authRouteDefinitions(
	auth: AuthService,
	defaultGuard: () => string,
): Array<{ method: HttpMethod; path: string; handler: KratosHandler }> {
	const guardOf = (req: KratosRequest): string => {
		const requested = req.method === 'GET' ? req.query.guard : bodyOf(req).guard;
		const name = typeof requested === 'string' && requested !== '' ? requested : defaultGuard();
		if (!auth.isSessionGuard(name)) {
			throw new HttpError(400, t('core:auth.unknown_guard', { guard: name }), { code: 'unknown_guard' });
		}
		return name;
	};

	return [
		{
			method: 'GET',
			path: '/providers',
			handler: async (req, reply) => {
				try {
					const guard = guardOf(req);
					const providers: AuthButtonConfig[] = auth.methodsFor(guard).map(method => ({
						label: method.name,
						type: 'credentials',
						...method.button,
						name: method.name,
					}));
					reply.json({ providers });
				} catch (error) {
					sendAuthError(reply, req, error, 500, 'core:auth.request_failed');
				}
			},
		},
		{
			method: 'GET',
			path: '/csrf',
			handler: async (req, reply) => {
				try {
					const guard = guardOf(req);
					const csrfToken = await auth.csrfTokenFor(req, reply, [guard]);
					// A challenge page that lost its token (reload, OAuth redirect) gets the pending one
					const pending = auth.isSessionGuard(guard) ? await auth.pendingCsrfToken(req, guard) : null;
					reply.json(pending ? { csrfToken, pendingCsrfToken: pending } : { csrfToken });
				} catch (error) {
					sendAuthError(reply, req, error, 500, 'core:auth.request_failed');
				}
			},
		},
		{
			method: 'POST',
			path: '/login',
			handler: async (req, reply) => {
				try {
					const guard = guardOf(req);
					// Login CSRF: same site, and the token bound to this browser's flow cookie (or its session)
					if (!(await auth.verifyCsrf(req, reply, [guard]))) return;
					const { provider, method, guard: _guard, ...credentials } = bodyOf(req);
					const result = await auth.signIn(req, reply, guard, method ?? provider, credentials);
					reply.json(result);
				} catch (error) {
					sendAuthError(reply, req, error, 401, 'core:auth.login_failed');
				}
			},
		},
		{
			method: 'POST',
			path: '/challenge',
			handler: async (req, reply) => {
				try {
					const guard = guardOf(req);
					const { type, payload } = bodyOf(req);
					reply.json(await auth.verifyChallenge(req, reply, guard, type, payload));
				} catch (error) {
					sendAuthError(reply, req, error, 401, 'core:auth.verification_failed');
				}
			},
		},
		{
			method: 'GET',
			path: '/me',
			handler: async (req, reply) => {
				try {
					const guard = guardOf(req);
					const user = await auth.currentUser(req, reply, guard);
					const csrfToken = await auth.csrfTokenFor(req, reply, [guard]);
					if (!user) {
						sendError(
							reply,
							new HttpError(401, t('core:auth.no_token'), {
								code: 'missing_credentials',
								details: { csrfToken },
							}),
							req,
							{ legacyErrorField: true },
						);
						return;
					}
					reply.json({ user, csrfToken });
				} catch (error) {
					sendAuthError(reply, req, error, 401, 'core:auth.request_failed');
				}
			},
		},
		{
			method: 'POST',
			path: '/logout',
			handler: async (req, reply) => {
				try {
					const guard = guardOf(req);
					const done = await auth.logout(req, reply, guard, bodyOf(req).everywhere === true);
					if (!done) return;
					reply.json({ message: t('core:auth.logged_out') });
				} catch (error) {
					sendAuthError(reply, req, error, 500, 'core:auth.request_failed');
				}
			},
		},
	];
}
