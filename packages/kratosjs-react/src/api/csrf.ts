/**
 * The CSRF token of the admin session (5.0 session guards).
 *
 * The session itself is an HttpOnly cookie: JavaScript never sees it. Every write to the panel
 * API (POST/PUT/PATCH/DELETE) must carry the session's CSRF token in `X-Kratos-CSRF`, or the
 * server answers 419 `csrf_mismatch`. The token is learned from the auth answers that carry
 * one (`GET /auth/csrf`, `GET /auth/me` — also in the 401's `details` — `POST /auth/login`,
 * `POST /auth/challenge`) and kept here in memory, per API base URL. It rotates when the
 * session does (sign-in, a challenge done): the latest answer wins.
 */

/** The request header carrying the CSRF token. */
export const CSRF_HEADER = 'X-Kratos-CSRF';

const tokens = new Map<string, string>();
const inFlight = new Map<string, Promise<string | null>>();

/** One key per panel API, however its base URL is written (relative/absolute, trailing `/`). */
function keyOf(apiBaseUrl: string): string {
	let key = apiBaseUrl;
	if (typeof window !== 'undefined') {
		try {
			key = new URL(apiBaseUrl, window.location.href).href;
		} catch {
			// keep it as written
		}
	}
	return key.replace(/\/+$/, '');
}

/** Whether two spellings of an API base URL name the same panel API. */
export function sameApiBaseUrl(a: string, b: string): boolean {
	return keyOf(a) === keyOf(b);
}

/** Whether `method` changes state (and so needs the CSRF token). */
export function isUnsafeMethod(method: string | undefined): boolean {
	const m = (method ?? 'GET').toUpperCase();
	return m !== 'GET' && m !== 'HEAD' && m !== 'OPTIONS';
}

/** The last CSRF token the server gave for this panel API, or null. */
export function getCsrfToken(apiBaseUrl: string): string | null {
	return tokens.get(keyOf(apiBaseUrl)) ?? null;
}

/** Keep `token` as this panel API's CSRF token (null/empty forgets it). */
export function setCsrfToken(apiBaseUrl: string, token: string | null | undefined): void {
	if (typeof token === 'string' && token !== '') tokens.set(keyOf(apiBaseUrl), token);
	else tokens.delete(keyOf(apiBaseUrl));
}

/** Forget the token of one panel API, or of all of them. */
export function clearCsrfToken(apiBaseUrl?: string): void {
	if (apiBaseUrl === undefined) tokens.clear();
	else tokens.delete(keyOf(apiBaseUrl));
}

/**
 * Keep the CSRF token an auth answer carries: `csrfToken`, or `details.csrfToken` (the
 * signed-out 401 of `/auth/me`). Returns it, or null when the body has none.
 */
export function rememberCsrfToken(apiBaseUrl: string, body: unknown): string | null {
	if (!body || typeof body !== 'object') return null;
	const record = body as { csrfToken?: unknown; details?: { csrfToken?: unknown } };
	const token =
		typeof record.csrfToken === 'string'
			? record.csrfToken
			: typeof record.details?.csrfToken === 'string'
				? record.details.csrfToken
				: null;
	if (token) setCsrfToken(apiBaseUrl, token);
	return token;
}

/**
 * Ask the server for the current token (`GET /auth/csrf`): the session's, or, signed out, a
 * pre-session one bound to an HttpOnly flow cookie. Concurrent calls for one panel API share
 * a single request (a burst of writes that all 419 at once fetches the token once). Resolves
 * null when the server gives none.
 */
export function fetchCsrfToken(apiBaseUrl: string): Promise<string | null> {
	const key = keyOf(apiBaseUrl);
	const existing = inFlight.get(key);
	if (existing) return existing;
	const request = (async (): Promise<string | null> => {
		try {
			const response = await fetch(`${apiBaseUrl.replace(/\/+$/, '')}/auth/csrf`, { credentials: 'include' });
			if (!response.ok) return null;
			return rememberCsrfToken(apiBaseUrl, await response.json());
		} catch {
			return null;
		}
	})().finally(() => {
		// Runs as a later microtask: always after the set below
		if (inFlight.get(key) === request) inFlight.delete(key);
	});
	inFlight.set(key, request);
	return request;
}
