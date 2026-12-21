import type { ComponentType } from 'react';

/**
 * Authenticated user interface
 */
export interface AuthUser {
	/** Unique identifier */
	id: string;
	/** Email address */
	email: string;
	/** Display name */
	name?: string;
	/** Role/title (e.g., 'admin', 'editor') */
	role?: string;
	/** Avatar image URL */
	avatarUrl?: string;
	/** Preferred theme */
	theme?: string;
	/** Provider-specific metadata */
	_auth?: Record<string, any>;
	/** Additional custom fields */
	[key: string]: any;
}

/**
 * Authentication provider configuration
 */
export interface AuthProvider {
	/** Provider name */
	name: string;
	/** Display label */
	label: string;
	/** Icon name (Lucide) */
	icon?: string;
	/**
	 * Provider type: `credentials` (a form of `fields`), `oauth` (a redirect to the provider),
	 * `email_code` (an email, then the mailed code), `password_reset` ("forgot your password").
	 */
	type: 'credentials' | 'oauth' | 'email_code' | 'password_reset';
	/** Button styling */
	buttonStyle?: {
		backgroundColor?: string;
		textColor?: string;
		borderColor?: string;
	};
	/** Required fields for credentials type */
	fields?: string[];
}

/**
 * Login credentials
 */
export interface LoginCredentials {
	email: string;
	password: string;
}

/**
 * A pending login challenge returned by the server (e.g. 2FA). The pending sign-in itself
 * lives in an HttpOnly cookie; `data` carries non-secret hints for the challenge UI.
 */
export interface PendingChallenge {
	type: string;
	data?: unknown;
	/**
	 * The pending sign-in's CSRF token, sent in `X-Kratos-CSRF` on `/auth/challenge` (the
	 * `csrfToken` of the answer that started this step).
	 */
	csrfToken?: string;
}

/**
 * Discriminated result of a login attempt or a challenge verification, mirroring the
 * backend `LoginResult`. `authenticated` → the session cookie is set and `csrfToken` is the
 * session's; `challenge` → one or more steps remain, no session yet, and `csrfToken` is the
 * pending sign-in's (to send on `/auth/challenge`).
 */
export type LoginResult =
	| { status: 'authenticated'; user: AuthUser; csrfToken: string }
	| { status: 'challenge'; challenge: Omit<PendingChallenge, 'csrfToken'>; csrfToken: string };

/**
 * Props passed to a challenge UI component registered under `authChallenges`.
 */
export interface AuthChallengeProps {
	/** Non-secret data sent by the server with the challenge. */
	data?: unknown;
	/** Submit the user's response; resolves when verified (or rejects on error). */
	onSubmit: (payload: unknown) => Promise<void>;
	/** Abandon the challenge and return to the login form. */
	onCancel: () => void;
	/** Verification error to display, if any. */
	error?: string | null;
	/**
	 * The error's code from the server, if any: `challenge_expired` or `challenge_locked`
	 * (the step can't be retried: offer "Back to sign in"), `too_many_attempts` (wait),
	 * any other code is a wrong answer to retry.
	 */
	errorCode?: string | null;
	/** Whether a verification request is in flight. */
	submitting?: boolean;
}

/** A React component that renders a challenge step. */
export type AuthChallengeComponent = ComponentType<AuthChallengeProps>;

/** A way the signed-in user can confirm who they are (`GET /auth/confirm`, a 403 `fresh_auth_required`). */
export interface ConfirmMethodInfo {
	/** `password`, `emailCode`, `totp`, ... */
	name: string;
	/**
	 * The sign-in challenge type of the same factor (`2fa-totp`): the confirm dialog renders the
	 * challenge component registered for it (`AuthChallengeProps`).
	 */
	challengeType?: string;
	/** The name to show (an OAuth method's button label). */
	label?: string;
	/**
	 * Confirmed through a redirect (an OAuth provider's re-login, `oauth.google()`): the dialog
	 * sends the browser to the provider, which comes back to this page.
	 */
	redirect?: boolean;
}

/** What a 403 `fresh_auth_required` asks for. */
export interface FreshAuthRequest {
	methods: ConfirmMethodInfo[];
	/** Seconds the confirmation counts for. */
	within?: number;
	/** The panel API that asked. */
	apiBaseUrl: string;
}
