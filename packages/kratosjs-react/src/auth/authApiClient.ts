import { AuthUser, AuthProvider, LoginCredentials, LoginResult } from './types';
import { clearSchemaCache } from '../api/schemaCache';
import { CSRF_HEADER, clearCsrfToken, fetchCsrfToken, getCsrfToken, rememberCsrfToken } from '../api/csrf';

/** An error of an auth request: the server's message, its `code` and the HTTP status. */
export interface AuthRequestError extends Error {
	code?: string;
	status: number;
}

async function readJson(response: Response): Promise<any> {
	try {
		return await response.json();
	} catch {
		return null;
	}
}

function authError(body: any, status: number, fallback: string): AuthRequestError {
	const message = (body && typeof body === 'object' && (body.message || body.error)) || fallback;
	return Object.assign(new Error(message), {
		status,
		code: body && typeof body.code === 'string' ? body.code : undefined,
	});
}

/**
 * API client for the sign-in endpoints (`${apiBaseUrl}/auth/*`, 5.0 session guards).
 *
 * The session is an HttpOnly cookie set by the server: no tokens in JavaScript, no refresh.
 * Each answer that carries a CSRF token (`csrfToken`, or `details.csrfToken` on a signed-out
 * `/auth/me`) is kept in the shared CSRF store the API layer sends on writes.
 */
export class AuthApiClient {
	constructor(private apiBaseUrl: string) {}

	async getProviders(): Promise<AuthProvider[]> {
		const response = await fetch(`${this.apiBaseUrl}/auth/providers`, {
			credentials: 'include',
		});
		if (!response.ok) {
			throw new Error('Failed to fetch providers');
		}
		const data = await response.json();
		return data.providers || [];
	}

	/** POST JSON to an auth endpoint with `X-Kratos-CSRF: <csrfToken>`. */
	private post(path: string, body: unknown, csrfToken: string | null): Promise<Response> {
		const headers: Record<string, string> = { 'Content-Type': 'application/json' };
		if (csrfToken) headers[CSRF_HEADER] = csrfToken;
		return fetch(`${this.apiBaseUrl}/auth/${path}`, {
			method: 'POST',
			headers,
			credentials: 'include',
			body: JSON.stringify(body),
		});
	}

	/**
	 * Attempt login. Fetches the pre-session CSRF token first (`GET /auth/csrf`: login CSRF)
	 * and posts with it. Returns a discriminated result: `authenticated` (session cookie set)
	 * or `challenge` (a verification step like 2FA is required before the session starts).
	 * A 419 (the flow cookie expired meanwhile) fetches the token again and retries once.
	 */
	async login(provider: string, credentials: LoginCredentials | Record<string, unknown>): Promise<LoginResult> {
		// Schemas carry per-user capability flags: never reuse another session's.
		clearSchemaCache();
		const body = { provider, ...credentials };
		let response = await this.post('login', body, await fetchCsrfToken(this.apiBaseUrl));
		if (response.status === 419) {
			response = await this.post('login', body, await fetchCsrfToken(this.apiBaseUrl));
		}
		const data = await readJson(response);
		if (!response.ok) throw authError(data, response.status, 'Login failed');
		rememberCsrfToken(this.apiBaseUrl, data);
		return data as LoginResult;
	}

	/**
	 * Respond to the pending login challenge (`POST /auth/challenge { type, payload }`) with
	 * the pending sign-in's CSRF token (the `csrfToken` of the answer that started the step;
	 * defaults to the last token seen). Returns the next `LoginResult`: `authenticated` (all
	 * steps cleared) or another `challenge` (chained step). Rejects with the server's `code`:
	 * `verification_failed`, `challenge_expired`, `challenge_locked`, `too_many_attempts`,
	 * `csrf_mismatch`.
	 */
	async verifyChallenge(type: string, payload: unknown, csrfToken?: string): Promise<LoginResult> {
		let response = await this.post('challenge', { type, payload }, csrfToken ?? getCsrfToken(this.apiBaseUrl));
		if (response.status === 419) {
			// The page lost the pending sign-in's token (reload, OAuth redirect): ask for it once
			const pending = await this.pendingCsrfToken();
			if (pending) response = await this.post('challenge', { type, payload }, pending);
		}
		const data = await readJson(response);
		if (!response.ok) throw authError(data, response.status, 'Verification failed');
		rememberCsrfToken(this.apiBaseUrl, data);
		return data as LoginResult;
	}

	/** The pending sign-in's CSRF token from `GET /auth/csrf`, if a sign-in is half done. */
	private async pendingCsrfToken(): Promise<string | undefined> {
		try {
			const response = await fetch(`${this.apiBaseUrl}/auth/csrf`, { credentials: 'include' });
			if (!response.ok) return undefined;
			const data = await readJson(response);
			return typeof data?.pendingCsrfToken === 'string' ? data.pendingCsrfToken : undefined;
		} catch {
			return undefined;
		}
	}

	/**
	 * The signed-in user (`GET /auth/me`), keeping the session's CSRF token. Signed out, it
	 * rejects with `status: 401` (and keeps the pre-session token the 401 carries).
	 */
	async getCurrentUser(): Promise<AuthUser | null> {
		const response = await fetch(`${this.apiBaseUrl}/auth/me`, {
			credentials: 'include',
		});
		const data = await readJson(response);
		rememberCsrfToken(this.apiBaseUrl, data);

		if (!response.ok) {
			if (response.status === 401) throw authError(data, 401, 'Unauthorized');
			throw authError(data, response.status, 'Failed to get current user');
		}
		return data?.user || null;
	}

	/**
	 * Sign out (`POST /auth/logout`) with the session's CSRF token; `everywhere` ends every
	 * session of the user. Best-effort: the local state is cleared whatever the answer.
	 */
	async logout(options: { everywhere?: boolean } = {}): Promise<void> {
		clearSchemaCache();
		const body = { everywhere: options.everywhere === true };
		try {
			let token = getCsrfToken(this.apiBaseUrl) ?? (await fetchCsrfToken(this.apiBaseUrl));
			let response = await this.post('logout', body, token);
			if (response.status === 419) {
				token = await fetchCsrfToken(this.apiBaseUrl);
				response = await this.post('logout', body, token);
			}
		} catch {
			// Ignore errors — server-side sign-out is best-effort
		} finally {
			clearCsrfToken(this.apiBaseUrl);
		}
	}

	/**
	 * Headers a custom write to the panel API needs besides the session cookie: the CSRF
	 * token, when one is known. Prefer `authenticatedFetch`, which also retries after a 419.
	 */
	getAuthHeaders(): HeadersInit {
		const token = getCsrfToken(this.apiBaseUrl);
		return token ? { [CSRF_HEADER]: token } : {};
	}
}
