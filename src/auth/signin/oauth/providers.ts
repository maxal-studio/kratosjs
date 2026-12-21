/**
 * The OAuth providers: how to build the authorization URL and how to turn a callback's code
 * into a profile. Plain `fetch` (no SDK). `oauth.github()` / `oauth.google()` (./index.ts) wrap
 * them as sign-in methods.
 */
import { getLogger } from '../../../http/logger.js';
import { JwksCache, readBody, verifyIdToken } from './jwks.js';
import { OAuthError } from './pkce.js';

/** What a provider says about the person who signed in. */
export interface OAuthProfile {
	/** The provider's name (`'github'`, `'google'`). */
	provider: string;
	/** The provider's stable id for the person (GitHub's numeric id, Google's `sub`): identities are keyed by it. */
	subject: string;
	/** The email, verified by the provider; null when there is none (GitHub: no verified address). */
	email: string | null;
	/** Whether the provider says it verified `email`. GitHub: only verified addresses are given. */
	emailVerified: boolean;
	/**
	 * Whether the provider is the authority for `email` (it runs the mailbox), so the address
	 * still belongs to this account: Google for a `gmail.com` address or a Workspace account's own
	 * domain (`hd`). Only such an address links an account by email (`link: 'verifiedEmail'`).
	 * A Google account made with another domain's address was verified once, at its creation.
	 */
	emailAuthoritative?: boolean;
	name?: string;
	avatarUrl?: string;
	/** GitHub's login. */
	login?: string;
	/** OIDC `auth_time` (epoch seconds), when the provider sent one. */
	authTime?: number;
	/** The provider's own answer (GitHub's user, Google's ID token claims). */
	raw: Record<string, unknown>;
}

/** One provider. @internal */
export interface OAuthProviderSpec {
	name: string;
	/** OIDC (an ID token with `email_verified`): only these may link by verified email. */
	oidc: boolean;
	/**
	 * Whether the provider can be made to ask for the person's credentials again and says when
	 * they last did (`prompt=login&max_age=0`, the ID token's `auth_time`): such a provider is a
	 * confirm method for fresh auth. GitHub has no such parameter.
	 */
	reauthenticates: boolean;
	/** The `iss` of RFC 9207 authorization responses. */
	issuer: string;
	defaultScopes: string[];
	authorizeUrl(params: {
		clientId: string;
		redirectUri: string;
		scopes: string[];
		state: string;
		nonce: string;
		challenge: string;
		/** Ask the person to sign in again (a confirmation; only when `reauthenticates`). */
		reauthenticate?: boolean;
	}): string;
	exchange(params: {
		code: string;
		verifier: string;
		redirectUri: string;
		nonce: string;
		clientId: string;
		clientSecret: string;
		now: number;
		fetch: typeof fetch;
	}): Promise<OAuthProfile>;
}

/** `fetch` that gives up after `ms` (a provider that hangs must not hold the callback). */
export function fetchWithTimeout(fetchFn: typeof fetch, ms: number): typeof fetch {
	return ((input: Parameters<typeof fetch>[0], init?: RequestInit) =>
		fetchFn(input, { ...init, signal: AbortSignal.timeout(ms) })) as typeof fetch;
}

async function json(res: Response, what: string): Promise<any> {
	const text = await readBody(res);
	let body: any;
	try {
		body = text ? JSON.parse(text) : {};
	} catch {
		body = {};
	}
	if (!res.ok || body?.error) {
		getLogger().warn(`[kratosjs] OAuth: ${what} failed`, { status: res.status, error: body?.error });
		throw new OAuthError('provider_error', `${what} failed (${res.status})`);
	}
	return body;
}

async function exchangeCode(
	fetchFn: typeof fetch,
	tokenUrl: string,
	fields: Record<string, string>,
): Promise<Record<string, unknown>> {
	const res = await fetchFn(tokenUrl, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
		body: new URLSearchParams({ grant_type: 'authorization_code', ...fields }).toString(),
	});
	return json(res, 'the token request');
}

function authorize(base: string, params: Record<string, string | undefined>): string {
	const url = new URL(base);
	for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key, value);
	return url.toString();
}

export interface GitHubEndpoints {
	authorize?: string;
	token?: string;
	user?: string;
	emails?: string;
}

/** GitHub (OAuth 2.0 with PKCE, not OIDC): identities by numeric id. @internal */
export function githubSpec(endpoints: GitHubEndpoints = {}): OAuthProviderSpec {
	const urls = {
		authorize: endpoints.authorize ?? 'https://github.com/login/oauth/authorize',
		token: endpoints.token ?? 'https://github.com/login/oauth/access_token',
		user: endpoints.user ?? 'https://api.github.com/user',
		emails: endpoints.emails ?? 'https://api.github.com/user/emails',
	};
	return {
		name: 'github',
		oidc: false,
		// GitHub keeps its own session and has no re-login parameter (`prompt=select_account`
		// only picks an account): it cannot prove a recent sign-in
		reauthenticates: false,
		issuer: 'https://github.com/login/oauth',
		defaultScopes: ['read:user', 'user:email'],
		authorizeUrl: ({ clientId, redirectUri, scopes, state, challenge }) =>
			authorize(urls.authorize, {
				client_id: clientId,
				redirect_uri: redirectUri,
				scope: scopes.join(' '),
				state,
				code_challenge: challenge,
				code_challenge_method: 'S256',
			}),
		async exchange({ code, verifier, redirectUri, clientId, clientSecret, fetch: fetchFn }) {
			const tokens = await exchangeCode(fetchFn, urls.token, {
				client_id: clientId,
				client_secret: clientSecret,
				code,
				redirect_uri: redirectUri,
				code_verifier: verifier,
			});
			const accessToken = tokens.access_token;
			if (typeof accessToken !== 'string' || accessToken === '') {
				throw new OAuthError('provider_error', 'GitHub sent no access token');
			}
			const headers = {
				Authorization: `Bearer ${accessToken}`,
				Accept: 'application/vnd.github+json',
				'User-Agent': 'kratosjs',
			};
			const user = await json(await fetchFn(urls.user, { headers }), 'the GitHub user request');
			const id = user?.id;
			if (
				!(typeof id === 'number' && Number.isSafeInteger(id)) &&
				!(typeof id === 'string' && /^\d+$/.test(id))
			) {
				throw new OAuthError('provider_error', 'GitHub sent no numeric user id');
			}
			// Only a verified address, the primary one first: never an unverified one
			const emails = await json(await fetchFn(urls.emails, { headers }), 'the GitHub emails request');
			const verified = (Array.isArray(emails) ? emails : []).filter(
				(e: any) => e && typeof e.email === 'string' && e.verified === true,
			);
			const email = (verified.find((e: any) => e.primary === true) ?? verified[0])?.email ?? null;
			return {
				provider: 'github',
				subject: String(id),
				email: email ? String(email) : null,
				emailVerified: !!email,
				emailAuthoritative: false,
				...(typeof user.name === 'string' ? { name: user.name } : {}),
				...(typeof user.login === 'string' ? { login: user.login } : {}),
				...(typeof user.avatar_url === 'string' ? { avatarUrl: user.avatar_url } : {}),
				raw: user,
			};
		},
	};
}

export interface GoogleEndpoints {
	authorize?: string;
	token?: string;
	jwks?: string;
	/** The issuer (RFC 9207 `iss`, and the ID token's). Default `https://accounts.google.com`. */
	issuer?: string;
}

/** Google (OpenID Connect): identities by `sub`. @internal */
export function googleSpec(
	endpoints: GoogleEndpoints = {},
	fetchFn: () => typeof fetch,
	options: { hostedDomain?: string } = {},
): OAuthProviderSpec {
	const urls = {
		authorize: endpoints.authorize ?? 'https://accounts.google.com/o/oauth2/v2/auth',
		token: endpoints.token ?? 'https://oauth2.googleapis.com/token',
		jwks: endpoints.jwks ?? 'https://www.googleapis.com/oauth2/v3/certs',
	};
	const issuer = endpoints.issuer ?? 'https://accounts.google.com';
	// Google's tokens carry either form of the issuer
	const issuers = issuer === 'https://accounts.google.com' ? [issuer, 'accounts.google.com'] : [issuer];
	const jwks = new JwksCache(urls.jwks, fetchFn);
	return {
		name: 'google',
		oidc: true,
		reauthenticates: true,
		issuer,
		defaultScopes: ['openid', 'email', 'profile'],
		authorizeUrl: ({ clientId, redirectUri, scopes, state, nonce, challenge, reauthenticate }) =>
			authorize(urls.authorize, {
				response_type: 'code',
				client_id: clientId,
				redirect_uri: redirectUri,
				scope: scopes.join(' '),
				state,
				nonce,
				code_challenge: challenge,
				code_challenge_method: 'S256',
				...(options.hostedDomain ? { hd: options.hostedDomain } : {}),
				...(reauthenticate ? { prompt: 'login', max_age: '0' } : {}),
			}),
		async exchange({ code, verifier, redirectUri, nonce, clientId, clientSecret, now, fetch: f }) {
			const tokens = await exchangeCode(f, urls.token, {
				client_id: clientId,
				client_secret: clientSecret,
				code,
				redirect_uri: redirectUri,
				code_verifier: verifier,
			});
			const claims = await verifyIdToken(tokens.id_token, { jwks, issuers, clientId, nonce, now });
			if (options.hostedDomain && claims.hd !== options.hostedDomain) {
				throw new OAuthError('wrong_domain', 'The Google account is not of the allowed domain');
			}
			const email = typeof claims.email === 'string' && claims.email !== '' ? claims.email : null;
			const emailVerified = !!email && claims.email_verified === true;
			const domain = email ? email.slice(email.lastIndexOf('@') + 1).toLowerCase() : '';
			const hd = typeof claims.hd === 'string' ? claims.hd.toLowerCase() : undefined;
			return {
				provider: 'google',
				subject: claims.sub as string,
				email,
				emailVerified,
				emailAuthoritative: emailVerified && (domain === 'gmail.com' || (hd !== undefined && hd === domain)),
				...(typeof claims.name === 'string' ? { name: claims.name } : {}),
				...(typeof claims.picture === 'string' ? { avatarUrl: claims.picture } : {}),
				...(typeof claims.auth_time === 'number' ? { authTime: claims.auth_time } : {}),
				raw: claims,
			};
		},
	};
}
