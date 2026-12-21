/**
 * Session-bound CSRF (plan section 3, "CSRF"). A write that a cookie session authenticates
 * needs the Origin check and a synchronizer token: `HMAC(deriveKey('auth:csrf'), session id +
 * guard)`, sent as `X-Kratos-CSRF` (or `_csrf` in a form body). Before a session exists (the
 * sign-in form, an anonymous form) the token is bound to a random HttpOnly flow cookie. No
 * cookie the page can read holds a token: pages get it from `/auth/me`, `/auth/login`,
 * `/auth/csrf` or the views' shared `csrfToken` prop.
 */
import { randomBytes } from 'node:crypto';
import type { KratosReply, KratosRequest } from '../http/types.js';
import { HttpError } from '../http/HttpError.js';
import { sendError } from '../http/errors.js';
import { isUnsafeMethod, writeOrigin } from '../http/crossSite.js';
import { t } from '../i18n/serverT.js';
import { AuthKeys } from './keys.js';

/** Header carrying the CSRF token on writes. */
export const CSRF_HEADER = 'x-kratos-csrf';
/** The pre-session cookie that login (and anonymous form) CSRF tokens are bound to. */
export const FLOW_COOKIE = 'kratos_flow';

const FLOW_MAX_AGE_MS = 12 * 60 * 60 * 1000;
const FLOW_ID = /^[A-Za-z0-9_-]{43}$/;

/** The token a write carries: the `X-Kratos-CSRF` header, or `_csrf` in a form body. */
export function submittedCsrfToken(req: KratosRequest): string | undefined {
	const header = req.header(CSRF_HEADER);
	if (header) return header;
	const field = (req.body as { _csrf?: unknown } | undefined)?._csrf;
	return typeof field === 'string' ? field : undefined;
}

/** The data a session's CSRF token is the MAC of. @internal */
export function sessionCsrfData(guard: string, rawSessionId: string): string {
	return `session\u0000${guard}\u0000${rawSessionId}`;
}

function flowCsrfData(flow: string): string {
	return `flow\u0000${flow}`;
}

/** Whether cookies on this request get `Secure` (and so the `__Host-` prefix). @internal */
export function isSecureRequest(req: KratosRequest): boolean {
	return process.env.NODE_ENV === 'production' || req.protocol === 'https';
}

/** CSRF tokens bound to the flow cookie (no session yet). @internal */
export class FlowCsrf {
	constructor(private readonly keys: AuthKeys) {}

	/** A key of its own per process, for a panel without `auth()` (tokens die with the process). */
	static random(): FlowCsrf {
		return new FlowCsrf(new AuthKeys(randomBytes(32).toString('base64url')));
	}

	cookieName(req: KratosRequest): string {
		return isSecureRequest(req) ? `__Host-${FLOW_COOKIE}` : FLOW_COOKIE;
	}

	/** The flow token of this browser (setting the flow cookie when it has none). */
	token(req: KratosRequest, reply: KratosReply): string {
		const name = this.cookieName(req);
		let flow = req.cookies[name];
		if (!flow || !FLOW_ID.test(flow)) {
			flow = randomBytes(32).toString('base64url');
			req.cookies[name] = flow; // later reads in this request see it
			reply.cookie(name, flow, {
				httpOnly: true,
				secure: isSecureRequest(req),
				sameSite: 'lax',
				path: '/',
				maxAge: FLOW_MAX_AGE_MS,
			});
		}
		return this.keys.mac('auth:csrf', flowCsrfData(flow));
	}

	/** Whether `submitted` is this browser's flow token. */
	matches(req: KratosRequest, submitted: string): boolean {
		const flow = req.cookies[this.cookieName(req)];
		return !!flow && FLOW_ID.test(flow) && this.keys.verify('auth:csrf', flowCsrfData(flow), submitted);
	}

	/**
	 * The Origin check and the flow token on a write (a panel without `auth()`). Answers the
	 * refusal itself and returns false.
	 */
	verify(req: KratosRequest, reply: KratosReply, trustedOrigins: string[] | '*'): boolean {
		if (!isUnsafeMethod(req.method)) return true;
		if (writeOrigin(req, trustedOrigins) !== 'same') {
			sendError(
				reply,
				new HttpError(403, t('core:auth.cross_site_request'), { code: 'cross_site_request' }),
				req,
				{
					legacyErrorField: true,
				},
			);
			return false;
		}
		const submitted = submittedCsrfToken(req);
		if (!submitted || !this.matches(req, submitted)) {
			sendError(reply, new HttpError(419, t('core:auth.csrf_mismatch'), { code: 'csrf_mismatch' }), req, {
				legacyErrorField: true,
			});
			return false;
		}
		return true;
	}
}
