import { getActiveLocale } from '../i18n/activeLocale';
import { CSRF_HEADER, fetchCsrfToken, getCsrfToken, isUnsafeMethod } from './csrf';

/**
 * Window event fired when the panel API answers 401: the session is gone (expired, revoked,
 * signed out elsewhere). `detail` is `{ apiBaseUrl }`; `AuthProvider` listens and goes back to
 * the sign-in page. There is no token refresh in 5.0.
 */
export const UNAUTHORIZED_EVENT = 'kratosjs-unauthorized';

/**
 * Fetch wrapper for the panel API (5.0 session guards).
 *
 * - The session is an HttpOnly cookie (`credentials: 'include'`): no Authorization header.
 * - Writes (POST/PUT/PATCH/DELETE) send the session's CSRF token in `X-Kratos-CSRF`. On a
 *   419 (`csrf_mismatch`: the token rotated, or none was known yet) the token is fetched
 *   again once (`GET /auth/csrf`) and the request retried once.
 * - A 401 means signed out: the response is returned as is and {@link UNAUTHORIZED_EVENT} is
 *   fired, nothing is retried.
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

	if (response.status === 401 && typeof window !== 'undefined') {
		window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT, { detail: { apiBaseUrl } }));
	}

	if (response.ok && response.headers.get('X-KratosJs-Refresh-Badges')) {
		window.dispatchEvent(new CustomEvent('kratosjs-refresh-badges'));
	}

	return response;
}
