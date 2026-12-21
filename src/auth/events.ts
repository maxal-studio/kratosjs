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
	session_revoked: { userSource: string; userId: string; sessions: number; tokens: number };
	token_created: Who & { userId: string; tokenId: string; name: string; abilities: string[] };
	token_revoked: Who & { userId: string; tokenId: string };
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
