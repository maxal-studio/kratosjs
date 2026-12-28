/**
 * Auth events (`panel.auth().on(event, listener)`), for audit logs (the logging plugin) and
 * alerts. Events carry ids only, never a password, a code, a token or a session id. Listeners
 * run in registration order and are awaited; a listener that throws is logged and never fails
 * the request.
 */
import { getLogger } from '../http/logger.js';

interface Who {
	/** The guard (`'admin'`, `'web'`, `'api'`). */
	guard: string;
	/** The guard's user source. */
	userSource: string;
}

interface Where {
	/** The client's IP (`req.ip`, through `trustProxy`). */
	ip?: string;
}

/** Why a sign-in was refused. */
export type SignInFailureReason =
	| 'bad_request' // a required field is missing or not a string
	| 'unknown_method' // no such sign-in method for the guard
	| 'invalid_credentials' // wrong password, or no such user
	| 'password_too_long'
	| 'account_disabled' // canSignIn refused
	| 'rate_limited' // too many attempts (429)
	| 'challenge_expired' // the pending sign-in is gone or expired
	| 'challenge_locked' // too many wrong answers for this pending sign-in
	| 'verification_failed' // a wrong challenge answer
	| 'refused' // a hook or the method refused
	| 'error'; // an unexpected error

/** The step of a sign-in that failed. */
export type SignInStep = 'request' | 'password' | 'method' | 'challenge';

export interface AuthEventMap {
	signed_in: Who & Where & { userId: string; method: string };
	sign_in_failed: Partial<Who> &
		Where & {
			reason: SignInFailureReason;
			step: SignInStep;
			method?: string;
			/** The user, when it is known (a wrong password for an existing account, a challenge). */
			userId?: string;
			/** The challenge type, on the `challenge` step. */
			challengeType?: string;
		};
	signed_out: Who & Where & { userId: string; everywhere: boolean };
	challenge_passed: Who & Where & { userId: string; type: string; enrolment: boolean };
	challenge_failed: Who &
		Where & {
			userId: string;
			type: string;
			enrolment: boolean;
			reason: 'verification_failed' | 'challenge_locked' | 'rate_limited';
		};
	/** `connectedApps`: the apps signed out with it, with `auth({ oauthServer })`. */
	session_revoked: {
		userSource: string;
		userId: string;
		sessions: number;
		tokens: number;
		connectedApps?: number;
	};
	token_created: Who & { userId: string; tokenId: string; name: string; abilities: string[] };
	token_revoked: Who & { userId: string; tokenId: string };
	/** An OAuth identity was linked to the user (the link flow, a verified-email link or `onNewIdentity`). */
	identity_linked: Who & Where & { userId: string; provider: string };
	identity_unlinked: Who & Where & { userId: string; provider: string };
	/** `POST /auth/confirm` passed: the session is fresh for `method`. */
	fresh_auth_passed: Who & Where & { userId: string; method: string };
	fresh_auth_failed: Who &
		Where & { userId: string; method: string; reason: 'verification_failed' | 'rate_limited' | 'unavailable' };
	/** A reset link was mailed (known addresses only; the answer is the same for unknown ones). */
	password_reset_requested: Who & Where & { userId: string };
	/** A wrong, used or expired reset token (no user id: the token names nobody). */
	password_reset_failed: Who & Where & { reason: string };
	/** The password was reset: every session and token of the user was revoked. */
	password_reset_completed: Who & Where & { userId: string };
	email_change_requested: Who & Where & { userId: string };
	email_changed: Who & Where & { userId: string };
	/** `auth({ oauthServer })`: a user let an app act for them (`guard`: the one they signed in with). */
	oauth_authorized: Who & Where & { userId: string; clientId: string; grantId: string; scopes: string[] };
	oauth_denied: Who & Where & { userId: string; clientId: string };
	/** A connected app was signed out (`guard`: the token guard of its access tokens). */
	oauth_grant_revoked: Who & {
		userId: string;
		clientId: string;
		grantId: string;
		reason:
			| 'user' // disconnected by the user or your code
			| 'client' // the app signed out
			| 'code_reused' // its code came twice: it may have been stolen
			| 'refresh_reused' // a used refresh token came again: it may have been stolen
			| 'signed_out' // with every session and token of the user
			| 'user_refused' // the user is gone, or canSignIn refuses them
			| 'too_many'; // the longest unused one, over the limit per user
	};
}

export type AuthEventName = keyof AuthEventMap;
export type AuthEventListener<E extends AuthEventName> = (event: AuthEventMap[E]) => void | Promise<void>;

/** Whether a challenge type sets something up (two-factor enrolment) rather than checks it. */
export function isEnrolmentChallenge(type: string): boolean {
	return /(^|[-_:.])(enrol|enroll|enrolment|enrollment|setup)$/i.test(type);
}

export class AuthEvents {
	private readonly listeners = new Map<AuthEventName, Array<AuthEventListener<any>>>();

	on<E extends AuthEventName>(event: E, listener: AuthEventListener<E>): () => void {
		const list = this.listeners.get(event) ?? [];
		list.push(listener);
		this.listeners.set(event, list);
		return () => {
			const current = this.listeners.get(event) ?? [];
			this.listeners.set(
				event,
				current.filter(l => l !== listener),
			);
		};
	}

	async emit<E extends AuthEventName>(event: E, payload: AuthEventMap[E]): Promise<void> {
		for (const listener of this.listeners.get(event) ?? []) {
			try {
				await listener(payload);
			} catch (error) {
				getLogger().error(`auth event listener for "${event}" failed`, { error });
			}
		}
	}
}
