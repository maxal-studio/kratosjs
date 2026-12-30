import { getActiveLocale } from '../i18n/activeLocale';
import { CSRF_HEADER, fetchCsrfToken, getCsrfToken, isUnsafeMethod } from './csrf';
import type { FreshAuthRequest } from '../auth/types';

/**
 * Window event fired when the panel API answers 401: the session is gone (expired, revoked,
 * signed out elsewhere). `detail` is `{ apiBaseUrl }`; `AuthProvider` listens and goes back to
 * the sign-in page. There is no token refresh in 5.0.
 */
export const UNAUTHORIZED_EVENT = 'kratosjs-unauthorized';

/**
 * Answers a 403 `fresh_auth_required`: shows the confirm dialog and resolves true once the user
 * confirmed (`POST /auth/confirm`), false when they gave up. Set by `FreshAuthProvider`.
 */
export type FreshAuthHandler = (request: FreshAuthRequest) => Promise<boolean>;

let freshAuthHandler: FreshAuthHandler | null = null;

/** Register (or clear, with null) the handler of 403 `fresh_auth_required`. Returns the previous one. */
export function setFreshAuthHandler(handler: FreshAuthHandler | null): FreshAuthHandler | null {
	const previous = freshAuthHandler;
	freshAuthHandler = handler;
	return previous;
}

/** The body of a 403 `fresh_auth_required`, or null for any other answer. */
async function freshAuthRequestOf(response: Response, apiBaseUrl: string): Promise<FreshAuthRequest | null> {
	if (response.status !== 403) return null;
	try {
		const body = await response.clone().json();
		if (body?.code !== 'fresh_auth_required') return null;
		const methods = Array.isArray(body.details?.methods) ? body.details.methods : [];
		if (methods.length === 0) return null; // a token is never fresh: nothing to confirm with
		return {
			methods,
			...(typeof body.details?.within === 'number' ? { within: body.details.within } : {}),
			apiBaseUrl,
		};
	} catch {
		return null;
	}
}

/**
 * Fetch wrapper for the panel API (5.0 session guards).
 *
 * - The session is an HttpOnly cookie (`credentials: 'include'`): no Authorization header.
 * - Writes (POST/PUT/PATCH/DELETE) send the session's CSRF token in `X-Kratos-CSRF`. On a
 *   419 (`csrf_mismatch`: the token rotated, or none was known yet) the token is fetched
 *   again once (`GET /auth/csrf`) and the request retried once.
 * - A 401 means signed out: the response is returned as is and {@link UNAUTHORIZED_EVENT} is
 *   fired, nothing is retried.
 * - A 403 `fresh_auth_required` (a step-up route or action) asks the registered
 *   {@link FreshAuthHandler} (the confirm dialog) and, once the user confirmed, retries once
 *   with the session's new CSRF token.
 *
 * Sends `X-KratosJs-Locale` so the server localizes labels/schemas/action
 * messages to the admin's current UI locale.
 */
export async function authenticatedFetch(
	url: string,
	options: RequestInit = {},
	apiBaseUrl: string,
): Promise<Response> {
	const unsafe = isUnsafeMethod(options.method);

	const send = (csrfToken: string | null): Promise<Response> => {
		const headers = new Headers({
			'Content-Type': 'application/json',
			'X-KratosJs-Locale': getActiveLocale(),
		});
		new Headers(options.headers).forEach((value, name) => headers.set(name, value));
		if (unsafe && csrfToken) headers.set(CSRF_HEADER, csrfToken);
		return fetch(url, { ...options, headers, credentials: 'include' });
	};

	let response = await send(unsafe ? getCsrfToken(apiBaseUrl) : null);

	if (unsafe && response.status === 419) {
		const fresh = await fetchCsrfToken(apiBaseUrl);
		if (fresh) response = await send(fresh);
	}

	if (freshAuthHandler) {
		const request = await freshAuthRequestOf(response, apiBaseUrl);
		if (request && (await freshAuthHandler(request))) {
			response = await send(unsafe ? (getCsrfToken(apiBaseUrl) ?? (await fetchCsrfToken(apiBaseUrl))) : null);
		}
	}

	if (response.status === 401 && typeof window !== 'undefined') {
		window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT, { detail: { apiBaseUrl } }));
	}

	const refresh = response.ok && response.headers.get('X-KratosJs-Refresh-Badges');
	if (refresh) {
		const changed = response.headers.get('X-KratosJs-Changed-Badges')?.split(',');
		window.dispatchEvent(
			new CustomEvent('kratosjs-refresh-badges', { detail: { changed, only: refresh === 'changed' } }),
		);
	}

	return response;
}
