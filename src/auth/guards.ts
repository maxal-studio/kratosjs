/**
 * Guards (plan section 3, "Concepts"): how a request proves who it is. Each guard is bound to
 * one user source.
 *
 * - `sessionGuard({ users })`: an opaque random session id in an HttpOnly cookie
 *   (`__Host-` + `Secure` in production), the session in the auth store.
 * - `tokenGuard({ users })`: personal access tokens `kjs_<id>_<secret>`, sent as
 *   `Authorization: Bearer`.
 */
import { parseDuration } from './duration.js';

export type SameSite = 'strict' | 'lax' | 'none';

export interface SessionGuardCookieOptions {
	/** Cookie name, without the `__Host-` prefix. Default `kratos_<guard>_session`. */
	name?: string;
	/**
	 * Share the cookie with subdomains. A `__Host-` cookie cannot have a domain, so this needs
	 * `prefix: false` (weaker: a sibling subdomain can then set the cookie).
	 */
	domain?: string;
	/** Default: `Secure` in production and on https requests (`trustProxy` decides the protocol). */
	secure?: boolean;
	/** The `__Host-` prefix on secure cookies. Default true. */
	prefix?: boolean;
}

export interface SessionGuardOptions {
	/** The user source (a key of `auth({ users })`). */
	users: string;
	cookie?: SessionGuardCookieOptions;
	/** Signed out after this long without a request. Default `'2h'`. */
	idle?: string | number;
	/** Signed out this long after signing in, whatever happens. Default `'12h'`. */
	absolute?: string | number;
	/** `SameSite`. Default `'strict'` for the panel guard, `'lax'` for the others. */
	sameSite?: SameSite;
}

export interface TokenGuardOptions {
	/** The user source (a key of `auth({ users })`). */
	users: string;
	/** The token's prefix (`kjs_...`): letters and digits. Default `'kjs'`. */
	prefix?: string;
	/** Longest lifetime a token may get. Default `'90d'`. */
	maxLifetime?: string | number;
	/** Allow tokens without an expiry. Default false. */
	allowNoExpiry?: boolean;
	/** Tokens a user may hold. Default 20. */
	maxPerUser?: number;
	/**
	 * The abilities a user may grant to a token of theirs. Default: any. A token created by a
	 * request that is itself authenticated by a token can grant only abilities that token has.
	 */
	grantable?: (user: unknown) => string[] | '*' | Promise<string[] | '*'>;
}

export interface SessionGuardDefinition extends SessionGuardOptions {
	readonly kind: 'session';
}

export interface TokenGuardDefinition extends TokenGuardOptions {
	readonly kind: 'token';
}

export type GuardDefinition = SessionGuardDefinition | TokenGuardDefinition;

/** A session guard: `sessionGuard({ users: 'default' })`. */
export function sessionGuard(options: SessionGuardOptions): SessionGuardDefinition {
	if (!options?.users) throw new Error('[kratosjs] sessionGuard({ users }) needs a user source name.');
	return { kind: 'session', ...options };
}

/** A personal-access-token guard: `tokenGuard({ users: 'players' })`. */
export function tokenGuard(options: TokenGuardOptions): TokenGuardDefinition {
	if (!options?.users) throw new Error('[kratosjs] tokenGuard({ users }) needs a user source name.');
	return { kind: 'token', ...options };
}

/** A session guard with its settings resolved. @internal */
export interface ResolvedSessionGuard {
	kind: 'session';
	name: string;
	users: string;
	cookieName: string;
	domain?: string;
	secure?: boolean;
	prefix: boolean;
	idleMs: number;
	absoluteMs: number;
	sameSite: SameSite;
}

/** A token guard with its settings resolved. @internal */
export interface ResolvedTokenGuard {
	kind: 'token';
	name: string;
	users: string;
	prefix: string;
	maxLifetimeMs: number;
	allowNoExpiry: boolean;
	maxPerUser: number;
	grantable?: TokenGuardOptions['grantable'];
}

export type ResolvedGuard = ResolvedSessionGuard | ResolvedTokenGuard;

const GUARD_NAME = /^[A-Za-z0-9_-]+$/;
const COOKIE_NAME = /^[A-Za-z0-9_-]+$/;

/** Check and resolve a guard definition. @internal */
export function resolveGuard(name: string, definition: GuardDefinition, panelGuard: string): ResolvedGuard {
	if (!GUARD_NAME.test(name)) throw new Error(`[kratosjs] Guard name "${name}": use letters, digits, - and _.`);
	if (definition?.kind === 'token') {
		const prefix = definition.prefix ?? 'kjs';
		if (!/^[a-z0-9]{1,16}$/.test(prefix)) {
			throw new Error(`[kratosjs] tokenGuard('${name}'): prefix must be 1-16 lowercase letters or digits.`);
		}
		const maxPerUser = definition.maxPerUser ?? 20;
		if (!Number.isInteger(maxPerUser) || maxPerUser < 1) {
			throw new Error(`[kratosjs] tokenGuard('${name}'): maxPerUser must be a positive integer.`);
		}
		return {
			kind: 'token',
			name,
			users: definition.users,
			prefix,
			maxLifetimeMs: parseDuration(definition.maxLifetime ?? '90d') * 1000,
			allowNoExpiry: definition.allowNoExpiry === true,
			maxPerUser,
			grantable: definition.grantable,
		};
	}
	if (definition?.kind !== 'session') {
		throw new Error(`[kratosjs] Guard "${name}" must be sessionGuard({ ... }) or tokenGuard({ ... }).`);
	}
	const cookie = definition.cookie ?? {};
	const prefix = cookie.prefix !== false;
	if (cookie.domain && prefix) {
		throw new Error(
			`[kratosjs] sessionGuard('${name}'): a __Host- cookie cannot have a domain ("${cookie.domain}"). ` +
				'Leave the domain out (recommended), or pass cookie: { domain, prefix: false }.',
		);
	}
	const cookieName = cookie.name ?? `kratos_${name}_session`;
	if (!COOKIE_NAME.test(cookieName)) {
		throw new Error(`[kratosjs] sessionGuard('${name}'): cookie name "${cookieName}" is not a plain token.`);
	}
	const idleMs = parseDuration(definition.idle ?? '2h') * 1000;
	const absoluteMs = parseDuration(definition.absolute ?? '12h') * 1000;
	if (idleMs > absoluteMs) {
		throw new Error(`[kratosjs] sessionGuard('${name}'): idle is longer than absolute.`);
	}
	const sameSite = definition.sameSite ?? (name === panelGuard ? 'strict' : 'lax');
	if (!['strict', 'lax', 'none'].includes(sameSite)) {
		throw new Error(`[kratosjs] sessionGuard('${name}'): sameSite must be 'strict', 'lax' or 'none'.`);
	}
	return {
		kind: 'session',
		name,
		users: definition.users,
		cookieName,
		...(cookie.domain ? { domain: cookie.domain } : {}),
		...(cookie.secure !== undefined ? { secure: cookie.secure } : {}),
		prefix,
		idleMs,
		absoluteMs,
		sameSite,
	};
}
