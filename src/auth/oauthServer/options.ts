/** `oauthServer({ ... })`: its options, checked and resolved before the panel starts. */
import { parseDuration } from '../duration.js';
import type { ResolvedGuard, ResolvedTokenGuard } from '../guards.js';
import { safeRedirectPath } from '../../views/redirect.js';
import { checkRedirectUri } from './redirectUri.js';
import type { OAuthServerStore } from './store.js';

/** One of your own apps that signs its users in through this site. */
export interface OAuthClientOptions {
	/** What the app sends as `client_id`: 1-100 letters, digits, `.`, `_`, `~` or `-`. Public. */
	id: string;
	/** The name on the consent page and in the list of connected apps. */
	name: string;
	/**
	 * Where the browser goes back to, compared exactly: `http://127.0.0.1/callback` (any port),
	 * `http://[::1]/callback` (any port), `com.example.app:/callback` or an `https` address.
	 */
	redirectUris: string[];
	/** The scopes the app may ask for (names of `scopes`). */
	scopes: string[];
}

export interface OAuthServerOptions {
	/** This site's origin, `https://example.com` (`http://localhost:3000` in development). */
	issuer: string;
	/** The session guard users approve with. */
	signInWith: string;
	/** The token guard of the access tokens. It takes no other tokens: `tokens.create()` refuses it. */
	issue: string;
	/** Name → what the consent page says about it. A token's scopes are its abilities. */
	scopes: Record<string, string>;
	clients: OAuthClientOptions[];
	/**
	 * The page that signs in with the `signInWith` guard; it gets `?redirect=<path>` and must send
	 * the user there after signing in. Default: the admin's login page, when `signInWith` is the
	 * panel guard.
	 */
	loginPath?: string;
	/** Default `'1h'`. */
	accessTokenTtl?: string | number;
	/** An app that did not refresh for this long is signed out. Default `'30d'`. */
	refreshTokenTtl?: string | number;
	/** An app signs in again after this long at the latest. Default `'180d'`. */
	grantTtl?: string | number;
	/**
	 * How long a refresh token works again after it was used, for an app that lost the answer.
	 * After that a used token ends the grant. Default `'30s'`, 0 turns it off.
	 */
	refreshGrace?: string | number;
	/**
	 * The name of a view for the consent page, rendered without client JavaScript
	 * ({@link OAuthConsentProps}). Default: a built-in page.
	 */
	consentView?: string;
	/** Where grants live. Default: the panel's database. Needed with an `auth({ store })` of your own and no ORM. */
	store?: OAuthServerStore;
}

const DEFINITION = Symbol.for('kratosjs.oauthServer');

export interface OAuthServerDefinition {
	readonly options: OAuthServerOptions;
}

/**
 * Let your own desktop and phone apps sign their users in through this website (OAuth 2.0
 * authorization code flow with PKCE): `panel.auth({ oauthServer: oauthServer({ ... }) })`.
 */
export function oauthServer(options: OAuthServerOptions): OAuthServerDefinition {
	return Object.freeze({ options, [DEFINITION]: true });
}

/** @internal */
export function isOAuthServerDefinition(value: unknown): value is OAuthServerDefinition {
	return typeof value === 'object' && value !== null && (value as any)[DEFINITION] === true;
}

/** @internal */
export interface ResolvedOAuthServer {
	issuer: string;
	signInWith: string;
	guard: ResolvedTokenGuard;
	scopes: ReadonlyMap<string, string>;
	clients: ReadonlyMap<string, Readonly<OAuthClientOptions>>;
	loginPath?: string;
	accessTokenMs: number;
	refreshTokenMs: number;
	grantMs: number;
	refreshGraceMs: number;
	consentView?: string;
	store?: OAuthServerStore;
}

const CLIENT_ID = /^[A-Za-z0-9._~-]{1,100}$/;
/** RFC 6749 `scope-token`, without the wildcard ability. */
const SCOPE = /^[\x21\x23-\x5B\x5D-\x7E]{1,100}$/;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const fail = (message: string): never => {
	throw new Error(`[kratosjs] oauthServer({ ${message}`);
};

function resolveIssuer(issuer: unknown, production: boolean): string {
	let url: URL;
	try {
		url = new URL(issuer as string);
	} catch {
		return fail(`issuer }) must be this site's origin, such as https://example.com.`);
	}
	if (issuer !== url.origin) fail(`issuer }): "${issuer}" must be an origin without a path: ${url.origin}.`);
	const local = url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname);
	if (url.protocol !== 'https:' && !(local && !production)) {
		fail(`issuer }): "${issuer}" must be an https origin (http://localhost only while developing).`);
	}
	return url.origin;
}

/** Check the options against the guards. Throws on anything that could not work. @internal */
export function resolveOAuthServer(
	definition: unknown,
	guards: Record<string, ResolvedGuard>,
	production = process.env.NODE_ENV === 'production',
): ResolvedOAuthServer {
	if (!isOAuthServerDefinition(definition)) {
		throw new Error('[kratosjs] auth({ oauthServer }) must be oauthServer({ ... }).');
	}
	const options = definition.options ?? ({} as OAuthServerOptions);
	const issuer = resolveIssuer(options.issuer, production);

	const signIn = guards[options.signInWith];
	if (signIn?.kind !== 'session') fail(`signInWith }) must name a session guard ("${options.signInWith}" is none).`);
	const guard = guards[options.issue];
	if (guard?.kind !== 'token') return fail(`issue }) must name a token guard ("${options.issue}" is none).`);
	if (signIn.users !== guard.users) {
		fail(`signInWith, issue }): the guards must have the same users ("${signIn.users}" and "${guard.users}").`);
	}

	const scopes = new Map(Object.entries(options.scopes ?? {}));
	if (scopes.size === 0) fail('scopes }) needs at least one scope.');
	for (const [name, description] of scopes) {
		if (name === '*' || !SCOPE.test(name)) fail(`scopes }): "${name}" is not a scope name.`);
		if (typeof description !== 'string' || description.trim() === '') {
			fail(`scopes }): "${name}" needs a description: the consent page shows it.`);
		}
	}

	if (!Array.isArray(options.clients) || options.clients.length === 0) fail('clients }) needs at least one client.');
	const clients = new Map<string, Readonly<OAuthClientOptions>>();
	for (const client of options.clients) {
		const at = `clients }): "${client?.id}"`;
		if (typeof client?.id !== 'string' || !CLIENT_ID.test(client.id)) {
			fail(`${at} is not a client id (1-100 letters, digits, ".", "_", "~", "-").`);
		}
		if (clients.has(client.id)) fail(`${at} is there twice.`);
		if (typeof client.name !== 'string' || client.name.trim() === '' || client.name.length > 100) {
			fail(`${at} needs a name of 1-100 characters.`);
		}
		if (!Array.isArray(client.redirectUris) || client.redirectUris.length === 0) fail(`${at} needs redirectUris.`);
		for (const uri of client.redirectUris) {
			const problem = checkRedirectUri(uri);
			if (problem) fail(`${at}: the redirect address ${JSON.stringify(uri)} ${problem}.`);
		}
		if (!Array.isArray(client.scopes) || client.scopes.length === 0) fail(`${at} needs scopes.`);
		for (const scope of client.scopes) {
			if (!scopes.has(scope)) fail(`${at}: the scope "${scope}" is not one of scopes.`);
		}
		clients.set(
			client.id,
			Object.freeze({
				id: client.id,
				name: client.name.trim(),
				redirectUris: [...client.redirectUris],
				scopes: [...new Set(client.scopes)],
			}),
		);
	}

	const ms = (value: string | number | undefined, fallback: string) => parseDuration(value ?? fallback) * 1000;
	const accessTokenMs = ms(options.accessTokenTtl, '1h');
	const refreshTokenMs = ms(options.refreshTokenTtl, '30d');
	const grantMs = ms(options.grantTtl, '180d');
	const refreshGraceMs = options.refreshGrace === 0 ? 0 : ms(options.refreshGrace, '30s');
	if (accessTokenMs > refreshTokenMs || refreshTokenMs > grantMs) {
		fail('accessTokenTtl, refreshTokenTtl, grantTtl }): each must be at least as long as the one before it.');
	}
	if (accessTokenMs > guard.maxLifetimeMs) {
		fail(`accessTokenTtl }) is longer than tokenGuard('${guard.name}')'s maxLifetime.`);
	}
	if (refreshGraceMs > 300_000) fail('refreshGrace }) can be 5 minutes at most.');

	const { loginPath, consentView } = options;
	if (loginPath !== undefined && safeRedirectPath(loginPath) !== loginPath) {
		fail(`loginPath }): "${loginPath}" must be a path on this site, such as /login.`);
	}
	if (consentView !== undefined && (typeof consentView !== 'string' || consentView === '')) {
		fail('consentView }) must be the name of a view.');
	}
	return {
		issuer,
		signInWith: options.signInWith,
		guard,
		scopes,
		clients,
		...(loginPath !== undefined ? { loginPath } : {}),
		accessTokenMs,
		refreshTokenMs,
		grantMs,
		refreshGraceMs,
		...(consentView !== undefined ? { consentView } : {}),
		...(options.store ? { store: options.store } : {}),
	};
}
