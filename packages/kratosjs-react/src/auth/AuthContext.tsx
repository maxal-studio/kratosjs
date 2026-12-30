import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { AuthUser, LoginCredentials, LoginResult, PendingChallenge } from './types';
import { AuthApiClient } from './authApiClient';
import { UNAUTHORIZED_EVENT } from '../api/authenticatedFetch';
import { hasUnsavedChanges } from '../hooks/useUnsavedChanges';
import { sameApiBaseUrl } from '../api/csrf';

interface AuthContextValue {
	user: AuthUser | null;
	loading: boolean;
	/** The session ended while a form held unsaved input: the user signs in above it */
	sessionExpired: boolean;
	/** A challenge (e.g. 2FA) awaiting the user's response, or null. */
	pendingChallenge: PendingChallenge | null;
	/** Sign in with a method: `{ email, password }`, `{ email, code }` (email code), or the method's fields. */
	login: (provider: string, credentials: LoginCredentials | Record<string, string>) => Promise<void>;
	/** Submit a response to the active `pendingChallenge`. */
	verifyChallenge: (payload: unknown) => Promise<void>;
	/** Abandon the active challenge and return to the login form. */
	cancelChallenge: () => void;
	/** Sign out; `{ everywhere: true }` ends every session of the user. */
	logout: (options?: { everywhere?: boolean }) => Promise<void>;
	/** Re-read the signed-in user (`GET /auth/me`). */
	refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const CHALLENGE_HASH = '#kratos_challenge=';

/**
 * The login challenge an OAuth callback put in the URL fragment
 * (`#kratos_challenge=<json>`: `{ type, data?, csrfToken? }`, `csrfToken` being the pending
 * sign-in's), removed from the address. Null when there is none or it isn't a challenge.
 */
export function takeChallengeFromHash(): PendingChallenge | null {
	if (typeof window === 'undefined' || !window.location.hash.startsWith(CHALLENGE_HASH)) return null;
	const raw = window.location.hash.slice(CHALLENGE_HASH.length);
	window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
	try {
		const parsed = JSON.parse(decodeURIComponent(raw));
		if (parsed && typeof parsed.type === 'string' && parsed.type !== '') {
			return {
				type: parsed.type,
				data: parsed.data,
				...(typeof parsed.csrfToken === 'string' && parsed.csrfToken !== ''
					? { csrfToken: parsed.csrfToken }
					: {}),
			};
		}
	} catch {
		// not a challenge
	}
	return null;
}

/** Remove `?kratos_auth=` (an OAuth outcome the server added) from the address. */
function dropAuthOutcomeParam(): void {
	if (typeof window === 'undefined') return;
	const url = new URL(window.location.href);
	if (!url.searchParams.has('kratos_auth')) return;
	url.searchParams.delete('kratos_auth');
	window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
}

interface AuthProviderProps {
	children: React.ReactNode;
	apiBaseUrl: string;
}

/**
 * The admin session (5.0 session guards): the session is an HttpOnly cookie, restored with
 * `GET /auth/me`. There is no token refresh: a 401 from the panel API (see
 * `authenticatedFetch`) means signed out, and the user goes back to the sign-in page.
 */
export function AuthProvider({ children, apiBaseUrl }: AuthProviderProps) {
	const [user, setUser] = useState<AuthUser | null>(null);
	const [loading, setLoading] = useState(true);
	const [sessionExpired, setSessionExpired] = useState(false);
	const [pendingChallenge, setPendingChallenge] = useState<PendingChallenge | null>(null);
	const apiClient = useRef(new AuthApiClient(apiBaseUrl));

	/** Fetch the current user from /auth/me; signed out (401) or failing → null. */
	const fetchUser = useCallback(async () => {
		try {
			const currentUser = await apiClient.current.getCurrentUser();
			setUser(currentUser);
			return currentUser;
		} catch {
			setUser(null);
			return null;
		}
	}, []);

	/** Apply a login/challenge answer: the user, or the next step and its CSRF token. */
	const applyResult = useCallback((result: LoginResult) => {
		if (result.status === 'authenticated') {
			setPendingChallenge(null);
			setUser(result.user);
			setSessionExpired(false);
		} else {
			// Pause here: a challenge (e.g. 2FA) must be satisfied before the session starts.
			setPendingChallenge({ ...result.challenge, csrfToken: result.csrfToken });
		}
	}, []);

	const login = useCallback(
		async (provider: string, credentials: LoginCredentials | Record<string, string>) => {
			applyResult(await apiClient.current.login(provider, credentials));
		},
		[applyResult],
	);

	const verifyChallenge = useCallback(
		async (payload: unknown) => {
			if (!pendingChallenge) {
				throw new Error('No challenge in progress');
			}
			applyResult(
				await apiClient.current.verifyChallenge(pendingChallenge.type, payload, pendingChallenge.csrfToken),
			);
		},
		[pendingChallenge, applyResult],
	);

	const cancelChallenge = useCallback(() => {
		setPendingChallenge(null);
	}, []);

	const logout = useCallback(async (options?: { everywhere?: boolean }) => {
		try {
			await apiClient.current.logout({ everywhere: options?.everywhere === true });
		} catch {
			// ignore
		} finally {
			setUser(null);
			setSessionExpired(false);
			setPendingChallenge(null);
		}
	}, []);

	const refreshUser = useCallback(async () => {
		await fetchUser();
	}, [fetchUser]);

	// A 401 anywhere in the panel API: the session ended, back to sign-in. Unsaved input is kept
	// below the sign-in page, for the same user
	useEffect(() => {
		const onUnauthorized = (event: Event) => {
			const detail = (event as CustomEvent<{ apiBaseUrl?: string }>).detail;
			if (detail?.apiBaseUrl && !sameApiBaseUrl(detail.apiBaseUrl, apiBaseUrl)) return;
			if (hasUnsavedChanges()) setSessionExpired(true);
			else setUser(null);
		};
		window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
		return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
	}, [apiBaseUrl]);

	useEffect(() => {
		const init = async () => {
			setLoading(true);
			// An OAuth sign-in that needs another step (two-factor) comes back with the
			// challenge in the URL fragment: continue it here, and drop it from the address
			const challenge = takeChallengeFromHash();
			if (challenge) setPendingChallenge(challenge);
			const current = await fetchUser();
			// Signed out with a half-done sign-in (back from an OAuth provider with
			// ?kratos_auth=challenge, or a reload during a challenge): continue its step
			if (!current && !challenge) {
				const pending = await apiClient.current.getPendingChallenge();
				if (pending) setPendingChallenge({ type: pending.type, csrfToken: pending.csrfToken });
			}
			dropAuthOutcomeParam();
			setLoading(false);
		};

		init();
	}, [fetchUser]);

	const value: AuthContextValue = {
		user,
		loading,
		sessionExpired,
		pendingChallenge,
		login,
		verifyChallenge,
		cancelChallenge,
		logout,
		refreshUser,
	};

	return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
	const context = useContext(AuthContext);
	if (!context) {
		throw new Error('useAuth must be used within an AuthProvider');
	}
	return context;
}
