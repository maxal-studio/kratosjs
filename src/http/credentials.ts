/** Name of the cookie holding the access token (set by the auth routes). */
export const ACCESS_TOKEN_COOKIE = 'kratosjs_access_token';

/**
 * Whether a request carries auth credentials at all: a `Bearer` Authorization header or
 * the access-token cookie. Presence only, from raw headers, so adapters can check it
 * before reading a body; the token is verified later by the route's auth step.
 */
export function hasAuthCredentials(headers: Record<string, string | string[] | undefined>): boolean {
	const get = (name: string) => {
		const value = headers[name] ?? headers[name.toLowerCase()];
		return Array.isArray(value) ? value.join('; ') : value;
	};
	const authorization = get('authorization');
	if (typeof authorization === 'string' && /^Bearer\s+\S/i.test(authorization)) return true;
	const cookie = get('cookie');
	return typeof cookie === 'string' && new RegExp(`(?:^|;\\s*)${ACCESS_TOKEN_COOKIE}=[^;\\s]`).test(cookie);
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
