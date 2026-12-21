import type { CookieOptions, KratosReply, ReplyDriver } from './types';
import { serializeCookie, serializeClearCookie } from './cookies';
import { getLogger } from './logger';
import type { RouteSecurityHeaders, SecurityHeaderSet } from './securityHeaders';
import { withFrameAncestors } from './securityHeaders';

/** What a reply sends on top of the adapter's headers: the panel's sets and a route's changes. */
interface ReplySecurity {
	set: SecurityHeaderSet;
	route?: RouteSecurityHeaders;
}

const replySecurity = new WeakMap<KratosReply, ReplySecurity>();

/**
 * Give a reply the panel's security headers (`withRequestLifecycle` does, for every
 * route): an HTML answer (`html()`, a `text/html` `send()`) then carries the document
 * policy instead of the API one. A route's own changes come in `route`. @internal
 */
export function setReplySecurityHeaders(reply: KratosReply, set: SecurityHeaderSet): void {
	const current = replySecurity.get(reply);
	replySecurity.set(reply, { ...current, set });
}

/** A route's `securityHeaders` option, applied to its answers. @internal */
export function setRouteSecurityHeaders(reply: KratosReply, route: RouteSecurityHeaders): void {
	const current = replySecurity.get(reply);
	replySecurity.set(reply, { set: current?.set ?? { api: {}, document: {}, admin: {} }, route });
}

/** The security headers an answer gets (names as given), for HTML or not. */
function securityHeadersFor(security: ReplySecurity | undefined, html: boolean): Record<string, string> {
	if (!security) return {};
	const { set, route } = security;
	const headers: Record<string, string> = html ? { ...set.document } : {};
	if (route) {
		const policy = route.contentSecurityPolicy;
		let base = (html ? set.document : set.api)['Content-Security-Policy'];
		// The route's framing opens (or closes) the policy's frame-ancestors too
		if (base !== undefined && route.frameOptions) {
			base = withFrameAncestors(base, route.frameOptions);
			headers['Content-Security-Policy'] = base;
		}
		if (policy !== undefined) {
			headers['Content-Security-Policy'] = typeof policy === 'function' ? policy(base ?? '') : policy;
		}
		if (route.frameOptions) headers['X-Frame-Options'] = route.frameOptions;
		if (route.referrerPolicy) headers['Referrer-Policy'] = route.referrerPolicy;
		Object.assign(headers, route.extra);
	}
	return headers;
}

/**
 * Build the framework-neutral {@link KratosReply} over an adapter-supplied {@link ReplyDriver}.
 *
 * Core owns all response semantics (cookie serialization, redirect status, JSON
 * content types, double-send protection) so every adapter behaves identically —
 * an adapter only translates the five ReplyDriver calls to its native response.
 */
export function createReply(driver: ReplyDriver): KratosReply {
	let sent = false;
	let contentTypeSet = false;
	let statusCode = 200;
	const headers = new Map<string, string>();

	/** The security headers for this answer, except those the handler set itself. */
	const applySecurityHeaders = (html: boolean) => {
		for (const [name, value] of Object.entries(securityHeadersFor(replySecurity.get(reply), html))) {
			if (!headers.has(name.toLowerCase())) driver.setHeader(name, value);
		}
	};

	const markSent = (method: string): boolean => {
		if (sent) {
			const message = `[kratosjs] reply.${method}() called after the response was already sent`;
			if (process.env.NODE_ENV === 'production') {
				getLogger().warn(message);
				return false;
			}
			throw new Error(message);
		}
		sent = true;
		return true;
	};

	const reply: KratosReply = {
		get sent() {
			return sent;
		},

		get raw() {
			return driver.raw;
		},

		get statusCode() {
			return statusCode;
		},

		getHeader(name: string) {
			return headers.get(name.toLowerCase()) ?? driver.getHeader?.(name);
		},

		status(code: number) {
			statusCode = code;
			driver.setStatus(code);
			return reply;
		},

		header(name: string, value: string) {
			if (name.toLowerCase() === 'content-type') {
				contentTypeSet = true;
			}
			headers.set(name.toLowerCase(), value);
			driver.setHeader(name, value);
			return reply;
		},

		cookie(name: string, value: string, options?: CookieOptions) {
			driver.appendHeader('Set-Cookie', serializeCookie(name, value, options));
			return reply;
		},

		clearCookie(name: string, options?: Pick<CookieOptions, 'path' | 'domain'>) {
			driver.appendHeader('Set-Cookie', serializeClearCookie(name, options));
			return reply;
		},

		json(payload: unknown) {
			if (!markSent('json')) return;
			driver.setHeader('Content-Type', 'application/json; charset=utf-8');
			// API answers are never cached unless the route says so (they carry users' data)
			if (!headers.has('cache-control')) driver.setHeader('Cache-Control', 'no-store');
			applySecurityHeaders(false);
			driver.sendBody(JSON.stringify(payload));
		},

		send(body: string | Buffer) {
			if (!markSent('send')) return;
			if (!contentTypeSet) {
				driver.setHeader('Content-Type', 'text/plain; charset=utf-8');
			}
			applySecurityHeaders(/^\s*text\/html\b/i.test(headers.get('content-type') ?? ''));
			driver.sendBody(body);
		},

		html(body: string) {
			if (!markSent('html')) return;
			driver.setHeader('Content-Type', 'text/html; charset=utf-8');
			applySecurityHeaders(true);
			driver.sendBody(body);
		},

		redirect(url: string, redirectStatus: number = 302) {
			if (!markSent('redirect')) return;
			reply.status(redirectStatus);
			reply.header('Location', url);
			applySecurityHeaders(false);
			driver.sendBody('');
		},

		redirectTo(path: string, data?: Record<string, any>) {
			reply.json({ redirect: path, ...data });
		},
	};

	return reply;
}
