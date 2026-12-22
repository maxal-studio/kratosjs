import { runtimeMode } from './mode';

/**
 * Security headers sent with every response the panel's server answers (API, views,
 * admin client, static files, errors, 404s). On by default; `panel.http({ securityHeaders })`
 * changes or removes each one, and `false` turns them all off (e.g. when a proxy or
 * helmet already sets them).
 *
 * Two Content-Security-Policies: API answers, static files and 404s get the strict
 * {@link API_CSP}; HTML documents (the admin shell, views, `reply.html()`) get the
 * document policy ({@link documentCsp}, changed with `adminCsp`).
 */
export interface SecurityHeadersOptions {
	/** `X-Frame-Options`. Default 'DENY' (no site may frame the panel's pages). */
	frameOptions?: 'DENY' | 'SAMEORIGIN' | false;
	/**
	 * `Content-Security-Policy` of every answer that is not an HTML document (JSON, files,
	 * redirects, errors). Default `default-src 'none'; frame-ancestors 'none'`. A string
	 * replaces it, false sends none.
	 */
	contentSecurityPolicy?: string | false;
	/**
	 * The `Content-Security-Policy` of HTML documents: the admin shell, views and
	 * `reply.html()`. Gets the default ({@link documentCsp}: scripts and styles from this
	 * origin, images also from the media adapters' origins) and returns the policy to send,
	 * or false for none.
	 *
	 * @example adminCsp: base => base.replace("img-src 'self'", "img-src 'self' https://cdn.example.com")
	 */
	adminCsp?: (base: string) => string | false;
	/** `Referrer-Policy`. Default 'same-origin'. */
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

/**
 * Per-route changes (`panel.route(..., { securityHeaders })`). A function gets the policy
 * the answer would have (the document policy for HTML, the API policy otherwise).
 */
export interface RouteSecurityHeaders {
	contentSecurityPolicy?: string | ((base: string) => string);
	frameOptions?: 'DENY' | 'SAMEORIGIN';
	referrerPolicy?: string;
	/** More headers for this route's answers. */
	extra?: Record<string, string>;
}

const DEFAULT_HSTS = 'max-age=15552000';

/** The CSP of every answer that is not an HTML document. */
export const API_CSP = "default-src 'none'; frame-ancestors 'none'";

/**
 * The default policy of HTML documents (admin shell, views):
 * `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
 * img-src 'self' data: blob: <imgOrigins>; media-src (the same); connect-src 'self'; frame-ancestors 'none';
 * base-uri 'none'; form-action 'self'`.
 *
 * `development` (the Vite dev server serves the pages) lets its inline scripts (the React
 * refresh preamble), HMR websocket and blob: reconnect-ping worker through:
 * `script-src 'self' 'unsafe-inline'`, `connect-src 'self' ws: wss:` and
 * `worker-src 'self' blob:`.
 *
 * `adminClient` (the admin shell only) adds `'unsafe-eval'` to `script-src`: the admin
 * client compiles the functions resources serialize (`visible(record => ...)`, column
 * formatters) with `new Function`. Views and `reply.html()` pages do not get it.
 */
export function documentCsp(
	options: {
		imgOrigins?: string[];
		development?: boolean;
		/** Default `'none'`; false leaves the directive out */
		frameAncestors?: string | false;
		adminClient?: boolean;
	} = {},
): string {
	const img = ["'self'", 'data:', 'blob:', ...new Set(options.imgOrigins ?? [])].join(' ');
	const script = ["script-src 'self'"];
	if (options.development) script.push("'unsafe-inline'");
	if (options.adminClient) script.push("'unsafe-eval'");
	return [
		"default-src 'self'",
		script.join(' '),
		"style-src 'self' 'unsafe-inline'",
		`img-src ${img}`,
		// Videos and audio from the same places (VideoColumn, media previews)
		`media-src ${img}`,
		options.development ? "connect-src 'self' ws: wss:" : "connect-src 'self'",
		// Vite's client pings the restarted server from a SharedWorker made from a blob: URL
		...(options.development ? ["worker-src 'self' blob:"] : []),
		...(options.frameAncestors === false ? [] : [`frame-ancestors ${options.frameAncestors ?? "'none'"}`]),
		"base-uri 'none'",
		"form-action 'self'",
	].join('; ');
}

/** `frame-ancestors` matching `X-Frame-Options` (false: framing allowed, no directive). */
function frameAncestorsFor(frame: SecurityHeadersOptions['frameOptions']): string | false {
	if (frame === false) return false;
	return frame === 'SAMEORIGIN' ? "'self'" : "'none'";
}

/**
 * The policy with its `frame-ancestors` matching `X-Frame-Options` (browsers follow the
 * CSP's frame-ancestors over X-Frame-Options). Used for a route's `frameOptions`. @internal
 */
export function withFrameAncestors(csp: string, frame: 'DENY' | 'SAMEORIGIN'): string {
	const directive = `frame-ancestors ${frameAncestorsFor(frame)}`;
	return /(^|;\s*)frame-ancestors [^;]*/.test(csp)
		? csp.replace(/((?:^|;\s*))frame-ancestors [^;]*/, `$1${directive}`)
		: csp;
}

/**
 * The headers every response gets (`panel.http({ securityHeaders })`): nosniff,
 * `X-Frame-Options: DENY`, the API CSP, `Referrer-Policy: same-origin`,
 * `Cross-Origin-Opener-Policy: same-origin` and HSTS in production.
 */
export function resolveSecurityHeaders(
	option: SecurityHeadersOptions | false | undefined,
	env: string | undefined = process.env.NODE_ENV,
): Record<string, string> {
	if (option === false) return {};
	const o = option ?? {};
	const headers: Record<string, string> = { 'X-Content-Type-Options': 'nosniff' };
	const frame = o.frameOptions === undefined ? 'DENY' : o.frameOptions;
	if (frame) headers['X-Frame-Options'] = frame;
	const ancestors = frameAncestorsFor(frame);
	const csp =
		o.contentSecurityPolicy === undefined
			? ancestors
				? `default-src 'none'; frame-ancestors ${ancestors}`
				: "default-src 'none'"
			: o.contentSecurityPolicy;
	if (csp) headers['Content-Security-Policy'] = csp;
	const referrer = o.referrerPolicy === undefined ? 'same-origin' : o.referrerPolicy;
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

/**
 * The headers HTML documents get on top of {@link resolveSecurityHeaders}: the document
 * `Content-Security-Policy` (`adminCsp(base)` when set). Empty when security headers are off.
 * `adminClient`: the admin shell's policy (see {@link documentCsp}).
 * `development`: whether the Vite dev server serves the pages (the panel passes it at
 * start()); default: NODE_ENV (`env`) is anything but `production`, when the dev server runs.
 */
export function resolveDocumentSecurityHeaders(
	option: SecurityHeadersOptions | false | undefined,
	options: { imgOrigins?: string[]; env?: string; adminClient?: boolean; development?: boolean } = {},
): Record<string, string> {
	if (option === false) return {};
	const development = options.development ?? runtimeMode(options.env ?? process.env.NODE_ENV) === 'development';
	const frame = option?.frameOptions === undefined ? 'DENY' : option.frameOptions;
	const base = documentCsp({
		imgOrigins: options.imgOrigins,
		development,
		frameAncestors: frameAncestorsFor(frame),
		adminClient: options.adminClient,
	});
	const csp = option?.adminCsp ? option.adminCsp(base) : base;
	return csp ? { 'Content-Security-Policy': csp } : {};
}

/** The headers the panel's answers carry: every response, and HTML documents on top. */
export interface SecurityHeaderSet {
	/** Every response (API policy). */
	api: Record<string, string>;
	/** HTML documents (views, `reply.html()`), over `api` (document policy). */
	document: Record<string, string>;
	/** The admin shell, over `api` (document policy with `'unsafe-eval'`). */
	admin: Record<string, string>;
}
