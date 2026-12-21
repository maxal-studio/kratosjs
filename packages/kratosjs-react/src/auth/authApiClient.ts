import { AuthUser, AuthProvider, ConfirmMethodInfo, LoginCredentials, LoginResult } from './types';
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
	 * POST with the pre-session token (login CSRF: `GET /auth/csrf` first); a 419 fetches it
	 * again and retries once. Rejects with the server's message and `code`.
	 */
	private async postSignedOut<T>(path: string, body: unknown, fallback: string): Promise<T> {
		let response = await this.post(path, body, await fetchCsrfToken(this.apiBaseUrl));
		if (response.status === 419) response = await this.post(path, body, await fetchCsrfToken(this.apiBaseUrl));
		const data = await readJson(response);
		if (!response.ok) throw authError(data, response.status, fallback);
		return data as T;
	}

	/** POST with the session's CSRF token; a 419 fetches it again and retries once. */
	private async postSignedIn<T>(path: string, body: unknown, fallback: string): Promise<T> {
		let response = await this.post(
			path,
			body,
			getCsrfToken(this.apiBaseUrl) ?? (await fetchCsrfToken(this.apiBaseUrl)),
		);
		if (response.status === 419) response = await this.post(path, body, await fetchCsrfToken(this.apiBaseUrl));
		const data = await readJson(response);
		if (!response.ok) throw authError(data, response.status, fallback);
		rememberCsrfToken(this.apiBaseUrl, data);
		return data as T;
	}

	/** Mail a sign-in code (`POST /auth/email-code`). Answers the same for unknown addresses. */
	async requestEmailCode(email: string): Promise<void> {
		await this.postSignedOut('email-code', { email }, 'Could not send a code');
	}

	/** Mail a password reset link (`POST /auth/password-reset`). Answers the same for unknown addresses. */
	async requestPasswordReset(email: string): Promise<void> {
		await this.postSignedOut('password-reset', { email }, 'Could not send a reset link');
	}

	/** Set a new password with the mailed token (`POST /auth/password-reset/confirm`). Signs nobody in. */
	async confirmPasswordReset(input: { email: string; token: string; password: string }): Promise<void> {
		await this.postSignedOut('password-reset/confirm', input, 'Could not reset the password');
	}

	/**
	 * Start an OAuth sign-in (`POST /auth/oauth/:provider/start`): the URL to send the browser
	 * to. `redirect` is where it comes back after the provider (a path of this site).
	 */
	async startOAuth(provider: string, redirect: string): Promise<string> {
		const data = await this.postSignedOut<{ url: string }>(
			`oauth/${encodeURIComponent(provider)}/start`,
			{ redirect },
			'Could not start the sign-in',
		);
		// Only a web address (the provider's page): never `javascript:` or another scheme
		if (typeof data?.url !== 'string' || !/^https?:\/\//i.test(data.url)) {
			throw new Error('Could not start the sign-in');
		}
		return data.url;
	}

	/**
	 * This browser's half-done sign-in (after an OAuth redirect, or a reload during a
	 * challenge): its step type and CSRF token from `GET /auth/csrf`, or null.
	 */
	async getPendingChallenge(): Promise<{ type: string; csrfToken: string } | null> {
		try {
			const response = await fetch(`${this.apiBaseUrl}/auth/csrf`, { credentials: 'include' });
			if (!response.ok) return null;
			const data = await readJson(response);
			rememberCsrfToken(this.apiBaseUrl, data);
			if (typeof data?.pendingCsrfToken !== 'string' || typeof data?.pendingChallenge?.type !== 'string')
				return null;
			return { type: data.pendingChallenge.type, csrfToken: data.pendingCsrfToken };
		} catch {
			return null;
		}
	}

	/** The ways the signed-in user can confirm who they are (`GET /auth/confirm`). */
	async getConfirmMethods(): Promise<ConfirmMethodInfo[]> {
		const response = await fetch(`${this.apiBaseUrl}/auth/confirm`, { credentials: 'include' });
		const data = await readJson(response);
		if (!response.ok) throw authError(data, response.status, 'Could not load the confirmation methods');
		return Array.isArray(data?.methods) ? data.methods : [];
	}

	/** A confirm method's first step (`POST /auth/confirm/start`): an email code is mailed. */
	async startConfirm(method: string): Promise<unknown> {
		return this.postSignedIn('confirm/start', { method }, 'Could not start the confirmation');
	}

	/**
	 * Start a redirect confirm method (an OAuth re-login): the provider's URL to go to. The
	 * provider comes back to `redirect` (a path of this site) with `?kratos_auth=confirmed`.
	 */
	async startRedirectConfirm(method: string, redirect: string): Promise<string> {
		const data = await this.postSignedIn<{ url?: unknown }>(
			'confirm/start',
			{ method, redirect },
			'Could not start the confirmation',
		);
		// Only a web address (the provider's page): never `javascript:` or another scheme
		if (typeof data?.url !== 'string' || !/^https?:\/\//i.test(data.url)) {
			throw new Error('Could not start the confirmation');
		}
		return data.url;
	}

	/**
	 * Confirm who you are (`POST /auth/confirm { method, payload }`): the session counts as
	 * fresh and gets a new id (its new CSRF token is kept). Rejects with `code`
	 * `verification_failed` (401), `too_many_attempts` (429), `confirm_method_unavailable` (400).
	 */
	async confirm(method: string, payload: unknown): Promise<void> {
		await this.postSignedIn('confirm', { method, payload }, 'Confirmation failed');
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
