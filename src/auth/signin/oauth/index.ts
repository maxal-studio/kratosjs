/**
 * `oauth.github()` and `oauth.google()`: sign-in with an OAuth provider (Gamnoid #3, #16; plan
 * section 3, "OAuth/OIDC details"). Plain `fetch`, no SDK.
 *
 * - `POST /auth/oauth/:provider/start { guard?, redirect? }` (login CSRF) answers `{ url }`:
 *   the browser goes there. PKCE (S256), `state` and (OIDC) `nonce` are random 32-byte values
 *   kept in a **flow row** of the auth store (stage `flow`, at most 10 minutes) whose id is in
 *   an HttpOnly, SameSite=Lax cookie (`kratos_oauth_flow`): the verifier never leaves the
 *   server, and a callback from another browser has no flow.
 * - `GET /auth/oauth/:provider/callback` checks the state against this browser's flow (and the
 *   provider), the RFC 9207 `iss` when sent, exchanges the code with the verifier, verifies the
 *   ID token (Google) and answers with a redirect: the flow's target, with
 *   `?kratos_auth_error=<code>` on failure or `?kratos_auth=challenge` when the guard's
 *   challenges (2FA) wait.
 * - A user is found by the provider's stable id through a stored identity (`(userSource,
 *   provider, subject)`), never by email, unless `link: 'verifiedEmail'` (OIDC only): a
 *   provider-verified email then links an existing user, except on the panel guard, for users
 *   with a sign-in challenge (2FA) and for `isPrivileged` users (unless `allowPrivileged`).
 *   Otherwise `onNewIdentity(profile)` may create the user (return the raw user) or refuse
 *   (null).
 * - Linking to the signed-in user is its own flow: `POST /auth/identities/:provider/link`.
 * - Google is also a confirm method for fresh auth (named like the method): `POST
 *   /auth/confirm/start { method: 'google', redirect? }` answers `{ status: 'redirect', url }`
 *   with `prompt=login&max_age=0`; the callback accepts only an identity of the signed-in user
 *   whose ID token `auth_time` is after the flow started. GitHub cannot force a re-login, so it
 *   is not one.
 */
import type { KratosRequest } from '../../../http/types.js';
import { t } from '../../../i18n/serverT.js';
import { defineSignInMethod, SignInRefusal, type SignInMethod } from '../../methods.js';
import type { BoundUserSource } from '../../users.js';
import type { AuthUser } from '../../types.js';
import { parseDuration } from '../../duration.js';
import {
	fetchWithTimeout,
	githubSpec,
	googleSpec,
	type GitHubEndpoints,
	type GoogleEndpoints,
	type OAuthProfile,
	type OAuthProviderSpec,
} from './providers.js';

export type { OAuthProfile } from './providers.js';
export { OAuthError } from './pkce.js';

/** A notice for the account (a new sign-in way was linked or removed): your mailer. */
export interface OAuthNotice {
	kind: 'identity_linked' | 'identity_unlinked';
	provider: string;
	user: AuthUser;
	guard: string;
}

interface OAuthCommonOptions {
	clientId: string;
	clientSecret: string;
	/** The callback URL registered at the provider. Default: `<origin of the request><basePath>/auth/oauth/<name>/callback`. */
	redirectUri?: string;
	/** Scopes. Default: GitHub `read:user user:email`, Google `openid email profile`. */
	scopes?: string[];
	/**
	 * No identity for the subject: create a user and return the raw user, or null to refuse
	 * (`?kratos_auth_error=identity_not_linked`). The identity is stored for the next sign-in.
	 * The profile says whether the provider verified the email (`emailVerified`).
	 */
	onNewIdentity?: (
		profile: OAuthProfile,
		ctx: { guard: string; users: BoundUserSource; req: KratosRequest },
	) => Promise<unknown | null> | unknown | null;
	/** Tell the user when a sign-in way is linked to or removed from their account. */
	notify?: (notice: OAuthNotice) => void | Promise<void>;
	/** The session guards it signs into. Default: every session guard. */
	guards?: string[];
	/** The method's name (and the `:provider` of its routes). Default `'github'` / `'google'`. */
	name?: string;
	label?: string;
	/** A `fetch` to use (tests). Default: the global `fetch`. */
	fetch?: typeof fetch;
	/** How long one request to the provider may take (token, user, JWKS). Default `'10s'`. */
	timeout?: string | number;
}

export interface GitHubOAuthOptions extends OAuthCommonOptions {
	/** GitHub is not OIDC: only `'never'` (identities by GitHub id only). */
	link?: 'never';
	endpoints?: GitHubEndpoints;
}

export interface GoogleOAuthOptions extends OAuthCommonOptions {
	/**
	 * `'verifiedEmail'`: a subject without an identity is linked to the user with the same
	 * Google-verified email, except on the panel guard, for users with a sign-in challenge (2FA)
	 * and for `isPrivileged` users. Default `'never'`.
	 */
	link?: 'never' | 'verifiedEmail';
	/** Link by verified email even users with 2FA or `isPrivileged`. Default false: never do this for admins. */
	allowPrivileged?: boolean;
	/** Users never linked by email (on top of the panel guard and users with 2FA). Gets the raw user. */
	isPrivileged?: (user: unknown) => boolean | Promise<boolean>;
	/** Only accounts of this Google Workspace domain (`hd`). */
	hostedDomain?: string;
	endpoints?: GoogleEndpoints;
}

/** The internals of an OAuth method. @internal */
export interface OAuthInternals {
	kind: 'oauth';
	name: string;
	/** The sign-in button's label (also the confirm dialog's, for a provider that re-authenticates). */
	label: string;
	spec: OAuthProviderSpec;
	clientId: string;
	clientSecret: string;
	redirectUri?: string;
	scopes: string[];
	link: 'never' | 'verifiedEmail';
	allowPrivileged: boolean;
	isPrivileged?: (user: unknown) => boolean | Promise<boolean>;
	onNewIdentity?: GoogleOAuthOptions['onNewIdentity'];
	notify?: GoogleOAuthOptions['notify'];
	fetch: () => typeof fetch;
}

const INTERNALS = Symbol.for('kratosjs.oauthMethod');
/** The credential key the callback signs in with (a symbol: a JSON body cannot carry it). @internal */
export const OAUTH_USER = Symbol.for('kratosjs.oauthUser');

/** The internals of an OAuth method, or undefined. @internal */
export function oauthInternals(method: unknown): OAuthInternals | undefined {
	return method && typeof method === 'object' ? (method as any)[INTERNALS] : undefined;
}

function check(options: OAuthCommonOptions, what: string): void {
	if (!options || typeof options.clientId !== 'string' || options.clientId === '') {
		throw new Error(`[kratosjs] ${what} needs a clientId.`);
	}
	if (typeof options.clientSecret !== 'string' || options.clientSecret === '') {
		throw new Error(`[kratosjs] ${what} needs a clientSecret.`);
	}
	if (options.name !== undefined && !/^[a-z][a-z0-9-]{0,31}$/.test(options.name)) {
		throw new Error(`[kratosjs] ${what} name must be lowercase letters, digits and dashes.`);
	}
}

/** The `fetch` of a method: the app's (or the global one), with the method's timeout. */
function fetchOf(options: OAuthCommonOptions, what: string): () => typeof fetch {
	const ms = parseDuration(options.timeout ?? '10s') * 1000;
	if (!(ms > 0)) throw new Error(`[kratosjs] ${what} timeout must be at least a second.`);
	const base = options.fetch ? () => options.fetch! : globalFetch;
	return () => fetchWithTimeout(base(), ms);
}

function build(
	spec: OAuthProviderSpec,
	options: OAuthCommonOptions & {
		link?: 'never' | 'verifiedEmail';
		allowPrivileged?: boolean;
		isPrivileged?: (u: unknown) => boolean | Promise<boolean>;
	},
	icon: string,
	label: string,
	fetchFn: () => typeof fetch,
): SignInMethod {
	const name = options.name ?? spec.name;
	const internals: OAuthInternals = {
		kind: 'oauth',
		name,
		label: options.label ?? label,
		spec,
		clientId: options.clientId,
		clientSecret: options.clientSecret,
		...(options.redirectUri ? { redirectUri: options.redirectUri } : {}),
		scopes: options.scopes ?? spec.defaultScopes,
		link: options.link ?? 'never',
		allowPrivileged: options.allowPrivileged === true,
		...(options.isPrivileged ? { isPrivileged: options.isPrivileged } : {}),
		...(options.onNewIdentity ? { onNewIdentity: options.onNewIdentity } : {}),
		...(options.notify ? { notify: options.notify } : {}),
		fetch: fetchFn,
	};
	const method = defineSignInMethod({
		name,
		...(options.guards ? { guards: options.guards } : {}),
		button: { label: options.label ?? label, icon, type: 'oauth' },
		async authenticate({ credentials }) {
			// Only the callback signs in with an OAuth method (POST /auth/login cannot)
			const user = (credentials as Record<symbol, unknown>)[OAUTH_USER];
			if (!user) {
				throw new SignInRefusal(400, t('core:auth.oauth_use_start'), {
					code: 'oauth_use_start',
					reason: 'bad_request',
				});
			}
			return user;
		},
	});
	return Object.freeze(Object.assign({}, method, { [INTERNALS]: internals }));
}

const globalFetch = () => {
	if (typeof fetch !== 'function') throw new Error('[kratosjs] OAuth needs a global fetch (Node 18+).');
	return fetch;
};

/** OAuth sign-in methods. */
export const oauth = {
	/** GitHub (OAuth 2.0 with PKCE). Users by GitHub's numeric id; the verified email (primary first) goes to `onNewIdentity`. */
	github(options: GitHubOAuthOptions): SignInMethod {
		check(options, 'oauth.github()');
		if (options.link !== undefined && options.link !== 'never') {
			throw new Error(
				"[kratosjs] oauth.github({ link: 'verifiedEmail' }) is not supported: GitHub is not OpenID Connect, so its emails are not linked to accounts. Users are found by GitHub id; use onNewIdentity to create them.",
			);
		}
		return build(
			githubSpec(options.endpoints),
			{ ...options, link: 'never' },
			'Github',
			'Sign in with GitHub',
			fetchOf(options, 'oauth.github()'),
		);
	},
	/** Google (OpenID Connect): ID tokens verified against Google's keys; users by `sub`. */
	google(options: GoogleOAuthOptions): SignInMethod {
		check(options, 'oauth.google()');
		if (options.link !== undefined && options.link !== 'never' && options.link !== 'verifiedEmail') {
			throw new Error("[kratosjs] oauth.google({ link }) must be 'never' or 'verifiedEmail'.");
		}
		const timed = fetchOf(options, 'oauth.google()');
		const spec = googleSpec(
			options.endpoints,
			timed,
			options.hostedDomain ? { hostedDomain: options.hostedDomain } : {},
		);
		return build(spec, options, 'Chrome', 'Sign in with Google', timed);
	},
};
