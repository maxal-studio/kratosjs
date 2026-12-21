/**
 * Which credentials a route accepts, for the presence check adapters run before reading a
 * large body: the session cookies of its session guards and/or a bearer token (token guards).
 */
export interface CredentialSpec {
	/** Session cookie names (both spellings, with and without `__Host-`). */
	cookies: string[];
	/** Whether an `Authorization: Bearer` header counts (the route accepts a token guard). */
	bearer: boolean;
}

/** Session cookie names follow `kratos_<guard>_session` unless a guard names its own. */
const DEFAULT_SESSION_COOKIE = /(?:^|;\s*)(?:__Host-)?kratos_[A-Za-z0-9_-]+_session=[^;\s]/;

/**
 * Whether a request carries credentials a route accepts: a `Bearer` Authorization header (when
 * the route takes tokens) or one of its session cookies. Presence only, from raw headers, so
 * adapters can check it before reading a body; the credential is verified by the route's auth
 * step. `spec` is the route's `requiresCredentials`; `true` (or none) accepts a bearer token or
 * any cookie named like a session cookie (`kratos_<guard>_session`).
 */
export function hasAuthCredentials(
	headers: Record<string, string | string[] | undefined>,
	spec: boolean | CredentialSpec = true,
): boolean {
	const get = (name: string) => {
		const value = headers[name] ?? headers[name.toLowerCase()];
		return Array.isArray(value) ? value.join('; ') : value;
	};
	const bearer = spec === true || spec === false || spec.bearer;
	const authorization = get('authorization');
	if (bearer && typeof authorization === 'string' && /^Bearer\s+\S/i.test(authorization)) return true;
	const cookie = get('cookie');
	if (typeof cookie !== 'string') return false;
	if (typeof spec !== 'object') return DEFAULT_SESSION_COOKIE.test(cookie);
	return spec.cookies.some(name => new RegExp(`(?:^|;\\s*)${escapeRegExp(name)}=[^;\\s]`).test(cookie));
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The answer to a `requiresCredentials` route without credentials (status 401). */
export const MISSING_CREDENTIALS = {
	status: 401,
	body: {
		message: 'Unauthorized - No token provided',
		code: 'missing_credentials',
		error: 'Unauthorized - No token provided',
	},
} as const;
