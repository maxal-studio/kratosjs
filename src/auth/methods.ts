/**
 * Sign-in methods (plan section 3): how a user proves who they are at `POST /auth/login`.
 * Core ships `password()`; G2 adds email codes, password reset and OAuth on the same seam,
 * `defineSignInMethod()`. A method only finds and checks the user: core then runs
 * `canSignIn`, the hooks, **every challenge of the guard** (two-factor; a method cannot opt
 * out) and creates the session.
 */
import type { KratosRequest } from '../http/types.js';
import type { RateLimitStore } from '../http/rateLimit.js';
import { HttpError } from '../http/HttpError.js';
import type { AuthButtonConfig } from './types.js';
import type { BoundUserSource } from './users.js';
import type { SignInFailureReason } from './events.js';
import type { AuthStore } from './store/types.js';
import type { AuthKeys } from './keys.js';

/** What a sign-in method gets for one attempt. */
export interface SignInMethodContext {
	/** The request body without `provider`/`method`/`guard`. */
	credentials: Record<string, unknown>;
	req: KratosRequest;
	/** The guard being signed into. */
	guard: string;
	/** The guard's user source. */
	users: BoundUserSource;
	/**
	 * Auth-critical counters in the auth store (database-backed: they survive restarts and
	 * are shared by every instance). Count attempts here, not in the panel's rate-limit store.
	 */
	counters: RateLimitStore;
	/** The current time (epoch ms), from the auth clock. */
	now: number;
	/** The auth store (one-time codes in `store.codes`). */
	store: AuthStore;
	/** The keys derived from the app secret (`keys.mac(purpose, data)` for keyed hashes). */
	keys: AuthKeys;
	/**
	 * The attempt budget of a factor for a user (`factor:<method>:<source>:<id>`), shared with
	 * `POST /auth/confirm` and plugins: `reserve` before the check answers the seconds to wait,
	 * or null.
	 */
	factors: FactorBudget;
}

/**
 * One attempt budget per user per factor (password, totp, emailCode, ...) on `store.counters`.
 *
 * Check an answer with `reserve` first: it counts the attempt in one atomic `increment`, so of
 * parallel guesses at most `max` are checked (a `blocked` read followed by `failed` lets every
 * guess that started before the first failure through). Then `succeeded` on a right answer
 * (clears the budget); a wrong answer needs nothing more; `release` gives the attempt back when
 * nothing was checked after all.
 *
 * ```ts
 * const wait = await auth.factors.reserve('totp', userSource, userId);
 * if (wait !== null) throw new TooManyRequestsError('Too many attempts', { retryAfter: wait });
 * if (!(await checkCode(code))) throw new HttpError(401, 'Wrong code');
 * await auth.factors.succeeded('totp', userSource, userId);
 * ```
 */
export interface FactorBudget {
	/**
	 * Count an attempt before checking it. Answers null when it is within the budget (go on and
	 * check it), or the seconds to wait (do not check it). Atomic across requests and instances.
	 */
	reserve(method: string, userSource: string, userId: string): Promise<number | null>;
	/** Give back an attempt `reserve` counted when the answer was not checked after all. */
	release(method: string, userSource: string, userId: string): Promise<void>;
	/**
	 * Seconds until the user may try the factor again, or null when not blocked. A read only:
	 * use `reserve` before a check (a `blocked`/`failed` pair races under parallel guesses).
	 */
	blocked(method: string, userSource: string, userId: string): Promise<number | null>;
	/**
	 * Count a failure without a reservation; answers the seconds to wait when this one used up the
	 * budget, else null. After `reserve`, a wrong answer is already counted: do not call this too.
	 */
	failed(method: string, userSource: string, userId: string): Promise<number | null>;
	/** A success clears the budget. */
	succeeded(method: string, userSource: string, userId: string): Promise<void>;
}

export interface SignInMethodDefinition {
	/** The method's name, sent as `provider` (or `method`) to `POST /auth/login`. */
	name: string;
	/** Other names it answers to (`password()` answers to `'email'`, the 4.x name). */
	aliases?: string[];
	/** The session guards it may sign into. Default: every session guard. */
	guards?: string[];
	/** The sign-in button `GET /auth/providers` lists (name and type are filled in). */
	button?: Partial<Omit<AuthButtonConfig, 'name'>>;
	/**
	 * Find and check the user. Return the user (as the guard's source returns it), or null for
	 * "invalid credentials". Throw a {@link SignInRefusal} (or an `HttpError`) to refuse
	 * otherwise.
	 */
	authenticate(ctx: SignInMethodContext): Promise<unknown | null>;
}

const SIGN_IN_METHOD = Symbol.for('kratosjs.signInMethod');

/** A sign-in method, from {@link defineSignInMethod} or a built-in factory. */
export interface SignInMethod extends Readonly<SignInMethodDefinition> {
	readonly [SIGN_IN_METHOD]: true;
}

/** Whether `value` is a sign-in method. */
export function isSignInMethod(value: unknown): value is SignInMethod {
	return !!value && typeof value === 'object' && (value as any)[SIGN_IN_METHOD] === true;
}

const METHOD_NAME = /^[a-z0-9][a-z0-9_-]*$/i;

/**
 * Define a sign-in method of your own.
 *
 * ```ts
 * const pin = defineSignInMethod({
 *   name: 'pin',
 *   button: { label: 'Sign in with a PIN', type: 'credentials', fields: ['email', 'pin'] },
 *   async authenticate({ credentials, users }) {
 *     const user = await users.findForSignIn?.(String(credentials.email ?? ''));
 *     return user && (await checkPin(user, credentials.pin)) ? user : null;
 *   },
 * });
 * panel.auth({ secret, methods: [password(), pin] });
 * ```
 */
export function defineSignInMethod(definition: SignInMethodDefinition): SignInMethod {
	if (!definition || typeof definition.authenticate !== 'function') {
		throw new Error('[kratosjs] defineSignInMethod({ name, authenticate }) needs an authenticate function.');
	}
	for (const name of [definition.name, ...(definition.aliases ?? [])]) {
		if (typeof name !== 'string' || !METHOD_NAME.test(name)) {
			throw new Error(`[kratosjs] defineSignInMethod: "${name}" is not a valid method name.`);
		}
	}
	return Object.freeze({ ...definition, [SIGN_IN_METHOD]: true as const });
}

/**
 * A refused sign-in with what the audit log should know: the reason, and the user when the
 * method found one (a wrong password for an existing account).
 */
export class SignInRefusal extends HttpError {
	readonly reason: SignInFailureReason;
	readonly userId?: string;

	constructor(
		status: number,
		message: string,
		options: { code: string; reason: SignInFailureReason; userId?: string; retryAfter?: number },
	) {
		super(status, message, {
			code: options.code,
			...(options.retryAfter !== undefined
				? { headers: { 'Retry-After': String(Math.max(1, Math.ceil(options.retryAfter))) } }
				: {}),
		});
		this.reason = options.reason;
		if (options.userId !== undefined) this.userId = options.userId;
	}
}
