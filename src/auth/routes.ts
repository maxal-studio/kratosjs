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
 * With G2 (sign-in methods and step-up):
 *
 * | Method | Path                              | What                                                    |
 * | ------ | --------------------------------- | ------------------------------------------------------- |
 * | POST   | `/email-code`                     | `{ email, guard? }` → `{ status: 'sent' }` (login CSRF)  |
 * | POST   | `/password-reset`                 | `{ email, guard? }` → `{ status: 'sent' }` (login CSRF)  |
 * | POST   | `/password-reset/confirm`         | `{ email, token, password }` → `{ status: 'reset' }`     |
 * | POST   | `/email-change`                   | `{ email }` (session, fresh auth) → `{ status: 'sent' }` |
 * | POST   | `/email-change/confirm`           | `{ email, token }` (session) → `{ status: 'changed' }`   |
 * | GET    | `/confirm`                        | `{ methods }` the session's user can confirm with        |
 * | POST   | `/confirm/start`                  | `{ method, redirect? }`: send a code, or an OAuth URL    |
 * | POST   | `/confirm`                        | `{ method, payload }` → `{ status: 'confirmed' }`        |
 * | POST   | `/oauth/:provider/start`          | `{ guard?, redirect? }` → `{ url }` (login CSRF)         |
 * | GET    | `/oauth/:provider/callback`       | the provider's redirect back: answers with a redirect   |
 * | GET    | `/identities`                     | the session user's linked identities                    |
 * | POST   | `/identities/:provider/link`      | `{ redirect? }` (session, fresh auth) → `{ url }`        |
 * | POST   | `/identities/:provider/unlink`    | (session, fresh auth) → `{ status: 'unlinked' }`         |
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
import { sessionHandleOf, type AuthService } from './AuthService.js';
import type { AuthButtonConfig } from './types.js';
import { emailCodeInternals } from './signin/emailCode.js';
import { passwordResetInternals } from './signin/passwordReset.js';
import { OAuthFlows } from './oauthFlows.js';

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
					const type = pending ? await auth.pendingChallengeType(req, guard) : null;
					reply.json(
						pending
							? { csrfToken, pendingCsrfToken: pending, ...(type ? { pendingChallenge: { type } } : {}) }
							: { csrfToken },
					);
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
		...g2Routes(auth, guardOf),
	];
}

type RouteDef = { method: HttpMethod; path: string; handler: KratosHandler };

/** Wrap a handler: typed errors keep their status, others are logged and answered generically. */
const handle =
	(fn: (req: KratosRequest, reply: KratosReply) => Promise<void>, status = 400): KratosHandler =>
	async (req, reply) => {
		try {
			await fn(req, reply);
		} catch (error) {
			sendAuthError(reply, req, error, status, 'core:auth.request_failed');
		}
	};

const notFound = () => new HttpError(404, t('core:auth.route_not_available'), { code: 'not_found' });

/** The email-code, password-reset, step-up and OAuth routes (G2). */
function g2Routes(auth: AuthService, guardOf: (req: KratosRequest) => string): RouteDef[] {
	const oauth = new OAuthFlows(auth);
	const usersOf = (guard: string) => auth.getUserSource((auth.getGuard(guard) as { users: string }).users)!;
	/** The session of the guard (CSRF on writes); answers the refusal itself. */
	const session = (req: KratosRequest, reply: KratosReply, guard: string) =>
		auth.authenticateRequest(req, reply, { guards: [guard], mode: 'required' });
	const resetMethod = (guard: string) => {
		for (const method of auth.methodsFor(guard)) {
			const internals = passwordResetInternals(method);
			if (internals) return internals;
		}
		throw notFound();
	};
	const providerOf = (req: KratosRequest) => String(req.params.provider ?? '');

	return [
		{
			method: 'POST',
			path: '/email-code',
			handler: handle(async (req, reply) => {
				const guard = guardOf(req);
				const method = auth.methodsFor(guard).find(m => emailCodeInternals(m));
				if (!method) throw notFound();
				if (!(await auth.verifyCsrf(req, reply, [guard]))) return;
				await emailCodeInternals(method)!.request(
					auth.codeRuntime(),
					req,
					guard,
					usersOf(guard),
					bodyOf(req).email,
				);
				reply.json({ status: 'sent' });
			}),
		},
		{
			method: 'POST',
			path: '/password-reset',
			handler: handle(async (req, reply) => {
				const guard = guardOf(req);
				const reset = resetMethod(guard);
				if (!(await auth.verifyCsrf(req, reply, [guard]))) return;
				await reset.request(auth.codeRuntime(), req, guard, usersOf(guard), bodyOf(req).email);
				reply.json({ status: 'sent' });
			}),
		},
		{
			method: 'POST',
			path: '/password-reset/confirm',
			handler: handle(async (req, reply) => {
				const guard = guardOf(req);
				const reset = resetMethod(guard);
				if (!(await auth.verifyCsrf(req, reply, [guard]))) return;
				await reset.confirm(auth.codeRuntime(), req, guard, usersOf(guard), bodyOf(req));
				reply.json({ status: 'reset' });
			}),
		},
		{
			method: 'POST',
			path: '/email-change',
			handler: handle(async (req, reply) => {
				const guard = guardOf(req);
				const reset = resetMethod(guard);
				if (!reset.emailChange) throw notFound();
				if (!(await session(req, reply, guard))) return;
				await auth.assertFreshAuth(req, 'email.change');
				const userId = String(req.auth!.user.id);
				await reset.requestEmailChange(
					auth.codeRuntime(),
					req,
					guard,
					usersOf(guard),
					userId,
					bodyOf(req).email,
				);
				reply.json({ status: 'sent' });
			}),
		},
		{
			method: 'POST',
			path: '/email-change/confirm',
			handler: handle(async (req, reply) => {
				const guard = guardOf(req);
				const reset = resetMethod(guard);
				if (!reset.emailChange) throw notFound();
				if (!(await session(req, reply, guard))) return;
				const userId = String(req.auth!.user.id);
				await reset.confirmEmailChange(auth.codeRuntime(), req, guard, usersOf(guard), userId, bodyOf(req));
				// A changed sign-in identifier is a privilege change: a new session id
				const csrfToken = await auth.rotateSession(req, reply);
				reply.json({ status: 'changed', ...(csrfToken ? { csrfToken } : {}) });
			}),
		},
		{
			method: 'GET',
			path: '/confirm',
			handler: handle(async (req, reply) => {
				const guard = guardOf(req);
				if (!(await session(req, reply, guard))) return;
				reply.json({ methods: await auth.listConfirmMethods(req) });
			}),
		},
		{
			method: 'POST',
			path: '/confirm/start',
			handler: handle(async (req, reply) => {
				const guard = guardOf(req);
				if (!(await session(req, reply, guard))) return;
				reply.json(await auth.startConfirm(req, bodyOf(req).method, reply));
			}),
		},
		{
			method: 'POST',
			path: '/confirm',
			handler: handle(async (req, reply) => {
				const guard = guardOf(req);
				if (!(await session(req, reply, guard))) return;
				const { method, payload } = bodyOf(req);
				reply.json(await auth.confirm(req, reply, method, payload));
			}),
		},
		{
			method: 'POST',
			path: '/oauth/:provider/start',
			handler: handle(async (req, reply) => {
				const guard = guardOf(req);
				const found = oauth.methodNamed(providerOf(req), guard);
				if (!found) throw notFound();
				if (!(await auth.verifyCsrf(req, reply, [guard]))) return;
				const redirect = oauth.checkRedirect(bodyOf(req).redirect);
				reply.json({ url: await oauth.start(req, reply, guard, found.oauth, 'signin', redirect) });
			}),
		},
		{
			method: 'GET',
			path: '/oauth/:provider/callback',
			handler: handle(async (req, reply) => {
				await oauth.callback(req, reply, providerOf(req));
			}, 500),
		},
		{
			method: 'GET',
			path: '/identities',
			handler: handle(async (req, reply) => {
				const guard = guardOf(req);
				if (!(await session(req, reply, guard))) return;
				const rows = await auth
					.getStore()
					.identities.listForUser(req.auth!.userSource, String(req.auth!.user.id));
				reply.json({
					identities: rows.map(row => ({
						provider: row.provider,
						emailAtLink: row.emailAtLink,
						createdAt: row.createdAt,
					})),
				});
			}),
		},
		{
			method: 'POST',
			path: '/identities/:provider/link',
			handler: handle(async (req, reply) => {
				const guard = guardOf(req);
				const found = oauth.methodNamed(providerOf(req), guard);
				if (!found) throw notFound();
				if (!(await session(req, reply, guard))) return;
				await auth.assertFreshAuth(req, 'identities.link');
				const redirect = oauth.checkRedirect(bodyOf(req).redirect);
				const handle = sessionHandleOf(req)!;
				const url = await oauth.start(req, reply, guard, found.oauth, 'link', redirect, {
					idHash: handle.idHash,
					userSource: req.auth!.userSource,
					userId: String(req.auth!.user.id),
				});
				reply.json({ url });
			}),
		},
		{
			method: 'POST',
			path: '/identities/:provider/unlink',
			handler: handle(async (req, reply) => {
				const guard = guardOf(req);
				const found = oauth.methodNamed(providerOf(req), guard);
				if (!found) throw notFound();
				if (!(await session(req, reply, guard))) return;
				await auth.assertFreshAuth(req, 'identities.unlink');
				await oauth.unlink(req, found.oauth);
				reply.json({ status: 'unlinked' });
			}),
		},
	];
}
