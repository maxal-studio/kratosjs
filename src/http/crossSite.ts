import type { KratosRequest } from './types';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Whether an unsafe request (POST, PUT, PATCH, DELETE) comes from another site. Used to
 * refuse cookie-authenticated writes that a page on another site made the browser send
 * (cross-site request forgery). Requests with an `Authorization` header are not
 * affected: a browser never adds that header on its own.
 *
 * - With `Sec-Fetch-Site` (every current browser): `same-origin` and `none` pass; any
 *   other value passes only when `Origin` is one of `trustedOrigins`.
 * - Without it: an `Origin` must name this host or a trusted origin.
 * - With neither (curl, server-to-server, old browsers): passes.
 *
 * `trustedOrigins` comes from `panel.http({ cors: { origin: [...] } })`; `'*'` trusts any.
 */
export function isCrossSiteWrite(req: KratosRequest, trustedOrigins: string[] | '*' = []): boolean {
	if (SAFE_METHODS.has(req.method.toUpperCase())) return false;
	const origin = req.header('origin');
	const trusted = (value: string | undefined) =>
		trustedOrigins === '*' || (value !== undefined && trustedOrigins.includes(value));

	const site = req.header('sec-fetch-site')?.toLowerCase();
	if (site) {
		if (site === 'same-origin' || site === 'none') return false;
		return !trusted(origin);
	}
	if (!origin) return false;
	if (origin === 'null') return true;
	if (trusted(origin)) return false;
	try {
		return new URL(origin).host.toLowerCase() !== (req.host ?? '').toLowerCase();
	} catch {
		return true;
	}
}

/**
 * Where an unsafe request comes from, for a write that a cookie session authenticates:
 * `'same'` (this site or a trusted origin), `'cross'` (another site), or `'missing'` (neither
 * `Origin` nor `Sec-Fetch-Site`: refused for cookie sessions, since every current browser sends
 * one of them on a write). Safe methods are `'same'`.
 */
export function writeOrigin(req: KratosRequest, trustedOrigins: string[] | '*' = []): 'same' | 'cross' | 'missing' {
	if (SAFE_METHODS.has(req.method.toUpperCase())) return 'same';
	if (!req.header('origin') && !req.header('sec-fetch-site')) return 'missing';
	return isCrossSiteWrite(req, trustedOrigins) ? 'cross' : 'same';
}

/** Whether a method changes state (POST, PUT, PATCH, DELETE, ...). */
export function isUnsafeMethod(method: string): boolean {
	return !SAFE_METHODS.has(method.toUpperCase());
}

/** The origins `panel.http({ cors })` lets make credentialed requests. */
export function trustedOriginsOf(req: KratosRequest): string[] | '*' {
	const panel = req.panel as { getTrustedOrigins?: () => string[] | '*' } | undefined;
	return panel?.getTrustedOrigins?.() ?? [];
}
