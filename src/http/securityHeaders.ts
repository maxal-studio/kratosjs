/**
 * Security headers sent with every response the panel's server answers (API, views,
 * admin client, static files, 404s). On by default; `panel.http({ securityHeaders })`
 * changes or removes each one, and `false` turns them all off (e.g. when a proxy or
 * helmet already sets them).
 */
export interface SecurityHeadersOptions {
	/** `X-Frame-Options`. Default 'SAMEORIGIN' (only this site may frame its pages). */
	frameOptions?: 'DENY' | 'SAMEORIGIN' | false;
	/**
	 * `Content-Security-Policy`. Default `frame-ancestors 'self'` (the modern form of
	 * frameOptions). Give a full policy string to tighten it, or false to send none.
	 */
	contentSecurityPolicy?: string | false;
	/** `Referrer-Policy`. Default 'strict-origin-when-cross-origin'. */
	referrerPolicy?: string | false;
	/** `Cross-Origin-Opener-Policy`. Default 'same-origin'. */
	crossOriginOpenerPolicy?: string | false;
	/**
	 * `Strict-Transport-Security`. Default: `max-age=15552000` (180 days) when
	 * NODE_ENV=production, none otherwise. `true` forces the default, a string sets the
	 * value (e.g. `'max-age=31536000; includeSubDomains; preload'`), false sends none.
	 */
	hsts?: boolean | string;
	/** More headers to send with every response. */
	extra?: Record<string, string>;
}

const DEFAULT_HSTS = 'max-age=15552000';

/** The headers for `panel.http({ securityHeaders })` (always `X-Content-Type-Options: nosniff`). */
export function resolveSecurityHeaders(
	option: SecurityHeadersOptions | false | undefined,
	env: string | undefined = process.env.NODE_ENV,
): Record<string, string> {
	if (option === false) return {};
	const o = option ?? {};
	const headers: Record<string, string> = { 'X-Content-Type-Options': 'nosniff' };
	const frame = o.frameOptions === undefined ? 'SAMEORIGIN' : o.frameOptions;
	if (frame) headers['X-Frame-Options'] = frame;
	const csp = o.contentSecurityPolicy === undefined ? "frame-ancestors 'self'" : o.contentSecurityPolicy;
	if (csp) headers['Content-Security-Policy'] = csp;
	const referrer = o.referrerPolicy === undefined ? 'strict-origin-when-cross-origin' : o.referrerPolicy;
	if (referrer) headers['Referrer-Policy'] = referrer;
	const coop = o.crossOriginOpenerPolicy === undefined ? 'same-origin' : o.crossOriginOpenerPolicy;
	if (coop) headers['Cross-Origin-Opener-Policy'] = coop;
	const hsts =
		o.hsts === undefined
			? env === 'production'
				? DEFAULT_HSTS
				: undefined
			: o.hsts === true
				? DEFAULT_HSTS
				: o.hsts;
	if (hsts) headers['Strict-Transport-Security'] = hsts;
	for (const [name, value] of Object.entries(o.extra ?? {})) headers[name] = value;
	return headers;
}
