import type { KratosRequest } from '../http/types';

/** The query/body field `viewAuth` (and the admin login) use for the page to return to. */
export const REDIRECT_PARAM = 'redirect';

const SAME_ORIGIN = 'http://kratos.invalid';

/**
 * `value` when it is a path on this site, else `null`: it must start with a single `/`
 * (not `//` or `/\`) and hold no backslash or control character (browsers strip tabs
 * and newlines, turning `/\t/evil.example` into `//evil.example`). Same rule as the
 * admin client's login redirect. Use it on any untrusted "return to" value.
 */
export function safeRedirectPath(value: unknown): string | null {
	if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return null;
	// eslint-disable-next-line no-control-regex -- rejecting control characters is the point
	if (/[\\\u0000-\u001f\u007f]/.test(value)) return null;
	try {
		const url = new URL(value, SAME_ORIGIN);
		if (url.origin !== SAME_ORIGIN) return null;
		// Dot segments collapse (`/.//evil.example` -> `//evil.example`): check the result too
		if (url.pathname.startsWith('//') || url.pathname.startsWith('/\\')) return null;
		return url.pathname + url.search + url.hash;
	} catch {
		return null;
	}
}

/**
 * Where to send a user after signing in: the `redirect` that {@link viewAuth} put on the
 * login URL (`/login?redirect=/account`), read from the query or from a `redirect` field
 * of the posted body, when it is a path on this site ({@link safeRedirectPath}); else
 * `fallback`.
 *
 * ```typescript
 * panel.route('post', '/login', csrfProtection(panel), async (req, reply) => {
 *   // ...verify the credentials and set the session cookies...
 *   reply.redirect(intendedPath(req, '/account'), 303); // or reply.intended('/account')
 * });
 * ```
 */
export function intendedPath(req: KratosRequest, fallback = '/'): string {
	const fromQuery = req.query?.[REDIRECT_PARAM];
	const fromBody = (req.body as Record<string, unknown> | undefined)?.[REDIRECT_PARAM];
	return (
		safeRedirectPath(Array.isArray(fromQuery) ? fromQuery[0] : fromQuery) ?? safeRedirectPath(fromBody) ?? fallback
	);
}

/** `path` with `?redirect=<returnTo>` appended (`&` when it already has a query). */
export function withRedirectParam(path: string, returnTo: string): string {
	return `${path}${path.includes('?') ? '&' : '?'}${REDIRECT_PARAM}=${encodeURIComponent(returnTo)}`;
}

/**
 * Where `reply.back()` goes: the Referer's path when it is on this site, else the
 * fallback. A Referer on another origin (or a protocol-relative `//host` value) is never
 * followed, so a link from another site can't turn `back()` into an open redirect.
 */
export function backTarget(req: KratosRequest, fallback = '/'): string {
	const referer = req.header('referer');
	if (!referer) return fallback;
	try {
		const base = `${req.protocol || 'http'}://${req.host || 'localhost'}`;
		const url = new URL(referer, base);
		if (url.origin !== new URL(base).origin) return fallback;
		// A same-origin path that normalised to `//host` would leave the site
		if (url.pathname.startsWith('//') || url.pathname.startsWith('/\\')) return fallback;
		return `${url.pathname}${url.search}` || fallback;
	} catch {
		return fallback;
	}
}
