/**
 * Step-up authentication (plan section 3, "#8 / #38 step-up", Gamnoid #8 and #38).
 *
 * A session remembers when its user last proved who they are, per method
 * (`StoredSession.confirmations`: method → epoch ms; a sign-in stamps its method and the
 * challenges it passed). `requireFreshAuth({ within, methods })` on a route or an action
 * answers 403 `fresh_auth_required` (with the methods the user can confirm with) unless one of
 * those stamps is recent enough; a requirement the user cannot meet (TOTP without 2FA set up)
 * answers 403 `enrolment_required` and never passes. Tokens are never fresh.
 *
 * `POST /auth/confirm { method, payload }` checks a password, an email code or a registered
 * confirm method (`panel.registerConfirmMethod`, the 2FA plugin's TOTP); an OIDC sign-in method
 * (`oauth.google()`) confirms by a forced re-login at the provider (`POST /auth/confirm/start`
 * answers the URL, the callback checks `auth_time`). Failures count on one
 * budget per user and factor (`factor:<method>:<source>:<id>` on `store.counters`, shared with
 * sign-in and the 2FA plugin's routes), stamps the session and rotates its id.
 */
import type { KratosMiddleware, KratosReply, KratosRequest } from '../http/types.js';
import type { Panel } from '../Panel.js';
import { HttpError, UnauthorizedError } from '../http/HttpError.js';
import { sendError } from '../http/errors.js';
import type { AuthUser } from './types.js';
import type { BoundUserSource } from './users.js';
import { parseDuration } from './duration.js';

/** How fresh the sign-in must be, and with which methods. */
export interface FreshAuthOptions {
	/** How long ago the user may have last proved who they are. Default: `auth({ freshAuth: { within } })`, `'5m'`. */
	within?: string | number;
	/**
	 * The methods that count (`['totp']`). Default: any (a sign-in or a confirmation with any
	 * method). A user who has none of them gets 403 `enrolment_required`.
	 */
	methods?: string[];
}

/** Operations core and the official plugins guard with fresh auth by default. */
export type FreshAuthAction =
	| 'tokens.create'
	| 'identities.link'
	| 'identities.unlink'
	| 'password.change'
	| 'email.change'
	| 'oauth.authorize'
	| '2fa.setup'
	| '2fa.disable'
	| '2fa.regenerate'
	| '2fa.reset'
	| 'permissions.save';

/** The default fresh-auth list (each can be turned off or tuned in `auth({ freshAuth })`). */
export const DEFAULT_FRESH_AUTH_ACTIONS: readonly FreshAuthAction[] = [
	'tokens.create',
	'identities.link',
	'identities.unlink',
	'password.change',
	'email.change',
	'oauth.authorize',
	'2fa.setup',
	'2fa.disable',
	'2fa.regenerate',
	'2fa.reset',
	'permissions.save',
];

/** `auth({ freshAuth })`. */
export interface FreshAuthConfig {
	/** The default `within`. Default `'5m'`. */
	within?: string | number;
	/**
	 * Turn an operation of the default list off (`false`), on (`true`), or tune it. Names
	 * outside the list are allowed: plugins and apps ask `panel.auth().assertFreshAuth(req, name)`.
	 */
	require?: Partial<Record<FreshAuthAction | (string & {}), boolean | FreshAuthOptions>>;
	/**
	 * What a sign-in counts as fresh. `true` (default): the sign-in method (`password`) and the
	 * factors of the challenges passed (`totp` for the 2FA plugin's step). `false`: nothing, so a
	 * fresh-auth action right after sign-in asks for `POST /auth/confirm`. A list: only those
	 * methods (`['password']`: a TOTP sign-in step is no step-up). A confirmation made after
	 * sign-in is always stamped later than the session's `createdAt`.
	 */
	signInCounts?: boolean | string[];
}

/** What a confirm method gets. */
export interface ConfirmMethodContext {
	req: KratosRequest;
	/** The reply, on `start` (a redirect method sets its flow cookie). */
	reply?: KratosReply;
	guard: string;
	userSource: string;
	/** The user source (load the raw user: `users.findById(user.id)`). */
	users: BoundUserSource;
}

/**
 * A way to confirm who you are for `POST /auth/confirm` (`panel.registerConfirmMethod`).
 * Core registers `password` and, with `emailCode()`, `emailCode`; the 2FA plugin registers
 * `totp`.
 */
export interface ConfirmMethod {
	/** The method name (`'totp'`): the key of `confirmations` and of `requireFreshAuth({ methods })`. */
	name: string;
	/**
	 * Sign-in challenge types that prove the same factor (`['2fa-totp']`): passing one at
	 * sign-in stamps this method, the sign-in challenge shares this method's attempt budget,
	 * and the admin's confirm dialog renders that challenge's component.
	 */
	challengeTypes?: string[];
	/** The name the admin's confirm dialog shows (default: the known names, else `name`). */
	label?: string;
	/**
	 * The answer comes back through a redirect (an OAuth provider's re-login): `start` answers
	 * `{ status: 'redirect', url }`, the browser goes there, and the provider's callback stamps
	 * the session. `POST /auth/confirm` refuses such a method (400 `confirm_use_start`).
	 */
	redirect?: boolean;
	/** Whether the user can use this method (has 2FA set up, has a password). */
	isAvailable(user: AuthUser, ctx: ConfirmMethodContext): boolean | Promise<boolean>;
	/** Check the answer. */
	verify(user: AuthUser, payload: unknown, ctx: ConfirmMethodContext): boolean | Promise<boolean>;
	/** Optional first step (`POST /auth/confirm/start`): send a code. Its result goes to the client. */
	start?(user: AuthUser, ctx: ConfirmMethodContext): unknown | Promise<unknown>;
}

/** A requirement resolved: `within` in ms and the methods (undefined: any). @internal */
export interface ResolvedFreshAuth {
	withinMs: number;
	methods?: string[];
}

const DEFAULT_WITHIN = '5m';

/** Confirmation stamps that never count as fresh (the test client's `actingAs`). @internal */
export const NOT_A_CONFIRMATION = new Set(['acting_as']);

/** Resolve options against the configured default `within`. @internal */
export function resolveFreshAuth(
	options: FreshAuthOptions | undefined,
	defaultWithin: string | number,
): ResolvedFreshAuth {
	const within = options?.within ?? defaultWithin ?? DEFAULT_WITHIN;
	const withinMs = parseDuration(within) * 1000;
	if (!(withinMs > 0)) throw new Error('[kratosjs] requireFreshAuth({ within }) must be a positive duration.');
	const methods = options?.methods;
	if (methods !== undefined) {
		if (!Array.isArray(methods) || methods.length === 0 || methods.some(m => typeof m !== 'string' || m === '')) {
			throw new Error('[kratosjs] requireFreshAuth({ methods }) must be a non-empty list of method names.');
		}
	}
	return { withinMs, ...(methods ? { methods: [...methods] } : {}) };
}

/** Check the options early (a typo fails at startup). @internal */
export function assertFreshAuthOptions(options: FreshAuthOptions | FreshAuthAction | string | undefined): void {
	if (typeof options === 'string' || options === undefined) return;
	resolveFreshAuth(options, DEFAULT_WITHIN);
}

/**
 * Require a recent sign-in or confirmation on a route (after its auth step). Pass options,
 * or the name of an operation of the fresh-auth list (`'tokens.create'`) to use its settings.
 *
 * ```ts
 * panel.route('post', '/api/payouts', { auth: 'required' }, requireFreshAuth(panel, { within: '5m', methods: ['totp'] }), handler);
 * // or the route option: { auth: 'required', freshAuth: { within: '5m' } }
 * ```
 */
export function requireFreshAuth(
	panel: Panel,
	options?: FreshAuthOptions | FreshAuthAction | string,
): KratosMiddleware {
	assertFreshAuthOptions(options);
	return async (req, reply, next) => {
		const auth = panel.getAuthService();
		if (!auth) {
			sendError(
				reply,
				new UnauthorizedError('Authentication is not configured', { code: 'auth_not_configured' }),
				req,
				{
					legacyErrorField: true,
				},
			);
			return;
		}
		try {
			await auth.assertFreshAuth(req, options ?? {});
		} catch (error) {
			if (error instanceof HttpError) {
				sendError(reply, error, req, { legacyErrorField: true });
				return;
			}
			throw error;
		}
		await next();
	};
}
