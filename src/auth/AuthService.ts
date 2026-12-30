/**
 * The 5.0 auth runtime behind `panel.auth()` (plan section 3): guards over the auth store,
 * sign-in through methods, challenges on pending session rows, session-bound CSRF, revocation,
 * personal access tokens and auth events. `panel.auth()` (no argument) returns this object.
 *
 * Nothing about a session lives in the process (unless `cacheMs` is set): every request finds
 * its session in the store, loads the user through its source, checks `canSignIn` and
 * serializes it, so a revoked session, a disabled user or a changed role takes effect on the
 * next request (Gamnoid #27).
 */
import { randomBytes, randomInt } from 'node:crypto';
import type { KratosReply, KratosRequest } from '../http/types.js';
import { HttpError, TooManyRequestsError, BadRequestError, ConflictError } from '../http/HttpError.js';
import { sendError } from '../http/errors.js';
import { refuseRequest } from '../http/pageErrors.js';
import { isUnsafeMethod, writeOrigin } from '../http/crossSite.js';
import { t } from '../i18n/serverT.js';
import { getLogger } from '../http/logger.js';
import { ChallengeAttemptLimiter, type ChallengeAttemptLimits } from './ChallengeAttemptLimiter.js';
import type { AuthStore, StoredSession, StoredToken } from './store/types.js';
import type {
	AuthChallengeProvider,
	AuthHookContext,
	AuthHooks,
	AuthUser,
	ChallengeVerdict,
	LoginResult,
	RequestAuth,
} from './types.js';
import type { BoundUserSource } from './users.js';
import type { ResolvedGuard, ResolvedSessionGuard, ResolvedTokenGuard } from './guards.js';
import { SignInRefusal, type FactorBudget, type SignInMethod } from './methods.js';
import { AuthEvents, isEnrolmentChallenge, type AuthEventListener, type AuthEventName } from './events.js';
import type { AuthKeys } from './keys.js';
import { parseDuration } from './duration.js';
import { FlowCsrf, isSecureRequest, sessionCsrfData, submittedCsrfToken } from './csrf.js';
import { verifyPassword } from './password.js';
import { isPasswordMethod, MAX_PASSWORD_BYTES } from './signin/password.js';
import { emailCodeInternals } from './signin/emailCode.js';
import { oauthInternals } from './signin/oauth/index.js';
import { OAuthFlows } from './oauthFlows.js';
import { OAuthServer, type OAuthGrantInfo } from './oauthServer/OAuthServer.js';
import type { ResolvedOAuthServer } from './oauthServer/options.js';
import type { OAuthServerStore } from './oauthServer/store.js';
import {
	NOT_A_CONFIRMATION,
	resolveFreshAuth,
	type ConfirmMethod,
	type ConfirmMethodContext,
	type FreshAuthConfig,
	type FreshAuthOptions,
	type ResolvedFreshAuth,
} from './freshAuth.js';

/** 4.x cookies: ignored, and cleared on the first answer that sees them. */
export const LEGACY_COOKIES = ['kratosjs_access_token', 'kratosjs_refresh_token'] as const;

/** Clock skew allowed on session expiry checks. */
const SKEW_MS = 5_000;
/** How long a rotated session id keeps working (parallel requests of a single-page app). */
export const ROTATION_GRACE_MS = 10_000;
const PENDING_MAX_MS = 2 * 60 * 60 * 1000;
const SESSION_ID = /^[A-Za-z0-9_-]{43}$/;
const BASE62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** The session a request was authenticated with (never sent to the client). @internal */
export interface SessionHandle {
	guard: string;
	raw: string;
	idHash: string;
	row: StoredSession;
}
const SESSION_HANDLE = Symbol.for('kratosjs.authSession');

/** Which guards a route accepts, and what it needs. */
export interface AuthRequirement {
	guards: string[];
	mode: 'required' | 'optional';
	abilities?: string[];
}

export interface AuthServiceOptions {
	keys: AuthKeys;
	users: Record<string, BoundUserSource>;
	guards: Record<string, ResolvedGuard>;
	panelGuard: string;
	methods: SignInMethod[];
	store: AuthStore;
	challengeAttempts?: ChallengeAttemptLimits;
	cacheMs?: number;
	oauthRedirectOrigins?: string[];
	/** Step-up settings (`auth({ freshAuth })`). */
	freshAuth?: FreshAuthConfig;
	/** Wrong answers per user per factor (password, totp, ...): default 10 in 15 minutes. */
	factorAttempts?: { max?: number; windowSeconds?: number };
	/** `auth({ oauthServer })`, checked, and where it keeps its grants. */
	oauthServer?: { config: ResolvedOAuthServer; store: OAuthServerStore };
	now?: () => number;
	getEm: () => any;
	getBasePath: () => string;
	/** Where the admin SPA is served (OAuth redirects' default target). */
	getPanelPath?: () => string;
	getTrustedOrigins: () => string[] | '*';
}

export interface CreateTokenInput {
	/** The token guard. Default: the only token guard. */
	guard?: string;
	/** The user: `{ id }` in the guard's source. Or pass `req` to use the request's user. */
	user?: { id: string | number };
	/** The request creating the token: its user, and its token's abilities as the limit. */
	req?: KratosRequest;
	/** A label the user recognises ("CI", "Phone"). */
	name: string;
	/** What the token may do. Default `[]`; `'*'` grants everything (only explicitly). */
	abilities?: string[];
	/** Lifetime (`'30d'`, or seconds). Required unless the guard allows tokens without expiry. */
	expiresIn?: string | number;
}

export interface CreatedToken {
	/** The token, shown once: `kjs_<id>_<secret>`. Only its keyed hash is stored. */
	plainText: string;
	id: string;
	name: string;
	abilities: string[];
	expiresAt: Date | null;
}

/** How many of a user's credentials were ended. */
export interface RevokedCredentials {
	sessions: number;
	tokens: number;
	/** Apps signed out, with `auth({ oauthServer })`. */
	connectedApps?: number;
}

export interface UserRef {
	/** The user source (a key of `auth({ users })`). Default: the panel guard's source. */
	users?: string;
	id: string | number;
}

function base62(length: number): string {
	let out = '';
	for (let i = 0; i < length; i++) out += BASE62[randomInt(BASE62.length)];
	return out;
}

const newSessionId = () => randomBytes(32).toString('base64url');

function authFailure(reply: KratosReply, req: KratosRequest, error: HttpError): void {
	sendError(reply, error, req, { legacyErrorField: true });
}

/** The 5.0 auth runtime. `panel.auth()` returns it. */
export class AuthService {
	readonly events = new AuthEvents();
	private readonly hooks: AuthHooks[] = [];
	private readonly challenges = new Map<string, AuthChallengeProvider>();
	private readonly challengeLimiter: ChallengeAttemptLimiter;
	private readonly cache = new Map<
		string,
		{ until: number; row: StoredSession; user: AuthUser; userSource: string; userId: string }
	>();
	private readonly now: () => number;
	private readonly flow: FlowCsrf;
	private readonly confirmMethods = new Map<string, ConfirmMethod>();
	/** The confirm methods of OAuth methods (Google), by method name. */
	private readonly oauthConfirms = new Map<string, ConfirmMethod>();
	private oauthFlowsInstance?: OAuthFlows;
	/** One attempt budget per user per factor, shared by sign-in, challenges and `/auth/confirm`. */
	readonly factors: FactorBudget;
	/** The OAuth server's grants, with `auth({ oauthServer })`. @internal */
	readonly oauthServer?: OAuthServer;

	constructor(private readonly options: AuthServiceOptions) {
		this.now = options.now ?? (() => Date.now());
		this.flow = new FlowCsrf(options.keys);
		const max = options.factorAttempts?.max ?? 10;
		const windowMs = (options.factorAttempts?.windowSeconds ?? 900) * 1000;
		if (!Number.isInteger(max) || max < 1 || !(windowMs > 0)) {
			throw new Error('[kratosjs] auth({ factorAttempts }) needs a positive max and windowSeconds.');
		}
		const key = (method: string, source: string, id: string) => `factor:${method}:${source}:${id}`;
		const wait = (resetAt: number) => Math.max(1, (resetAt - Date.now()) / 1000);
		this.factors = {
			// One increment counts the attempt before its check: of parallel guesses, at most `max`
			// see a count within the budget (the store's increment is atomic)
			reserve: async (method, source, id) => {
				const entry = await options.store.counters.increment(key(method, source, id), windowMs);
				return entry.count > max ? wait(entry.resetAt) : null;
			},
			release: async (method, source, id) => {
				await options.store.counters.decrement?.(key(method, source, id));
			},
			blocked: async (method, source, id) => {
				const entry = await options.store.counters.get(key(method, source, id));
				return entry && entry.count >= max ? wait(entry.resetAt) : null;
			},
			failed: async (method, source, id) => {
				const entry = await options.store.counters.increment(key(method, source, id), windowMs);
				return entry.count >= max ? wait(entry.resetAt) : null;
			},
			succeeded: async (method, source, id) => {
				await options.store.counters.reset(key(method, source, id));
			},
		};
		if (options.freshAuth?.within !== undefined) resolveFreshAuth({}, options.freshAuth.within);
		const signInCounts = options.freshAuth?.signInCounts;
		if (
			signInCounts !== undefined &&
			typeof signInCounts !== 'boolean' &&
			!(Array.isArray(signInCounts) && signInCounts.every(name => typeof name === 'string' && name !== ''))
		) {
			throw new Error(
				'[kratosjs] auth({ freshAuth: { signInCounts } }) must be true, false or a list of method names.',
			);
		}
		for (const [name, value] of Object.entries(options.freshAuth?.require ?? {})) {
			if (value !== true && value !== false && (typeof value !== 'object' || value === null)) {
				throw new Error(
					`[kratosjs] auth({ freshAuth: { require: { '${name}' } } }) must be true, false or options.`,
				);
			}
			if (typeof value === 'object') resolveFreshAuth(value, options.freshAuth?.within ?? '5m');
		}
		if (options.oauthServer) {
			const { config, store } = options.oauthServer;
			const users = options.users[config.guard.users];
			this.oauthServer = new OAuthServer({
				config,
				store,
				users,
				keys: options.keys,
				events: this.events,
				loadUser: id => this.loadUser(users, id),
				now: this.now,
			});
		}
		this.challengeLimiter = new ChallengeAttemptLimiter(
			options.challengeAttempts,
			() => options.store.counters,
			'challenge',
		);
	}

	// ========================================================================
	// Public API (panel.auth())
	// ========================================================================

	/** Listen to an auth event (ids only). Returns a function that removes the listener. */
	on<E extends AuthEventName>(event: E, listener: AuthEventListener<E>): () => void {
		return this.events.on(event, listener);
	}

	/** The auth store (MikroORM by default). */
	getStore(): AuthStore {
		return this.options.store;
	}

	/** The guard the admin panel's API accepts (`'admin'` by default). */
	getPanelGuard(): string {
		return this.options.panelGuard;
	}

	/** The guard definitions, resolved. */
	getGuard(name: string): ResolvedGuard | undefined {
		return this.options.guards[name];
	}

	getGuardNames(): string[] {
		return Object.keys(this.options.guards);
	}

	/** A user source by name. */
	getUserSource(name: string): BoundUserSource | undefined {
		return this.options.users[name];
	}

	/**
	 * The key for `purpose` derived from the current secret (`HMAC(secret,
	 * "kratosjs:key:<purpose>")`, as in 4.x), and the previous secrets' keys after it.
	 */
	deriveKey(purpose: string): Buffer {
		return this.options.keys.key(purpose);
	}

	deriveKeys(purpose: string): Buffer[] {
		return this.options.keys.keys(purpose);
	}

	/**
	 * End every session of a user (all guards of their source) and, unless `{ tokens: false }`,
	 * every personal access token and connected app. Takes effect on the user's next request.
	 */
	async revokeSessions(user: UserRef, options: { tokens?: boolean } = {}): Promise<RevokedCredentials> {
		const { source, id } = this.ref(user);
		const sessions = await this.options.store.sessions.deleteForUser(source, id);
		const tokens = options.tokens === false ? 0 : await this.options.store.tokens.deleteForUser(source, id);
		// After the sessions: an app being approved now checks its session again
		const apps = await this.endConnectedApps(source, id, options.tokens !== false);
		this.dropCachedUser(source, id);
		await this.events.emit('session_revoked', { userSource: source, userId: id, sessions, tokens, ...apps });
		return { sessions, tokens, ...apps };
	}

	/**
	 * End every session of the request's user except the request's own ("sign out my other
	 * devices", after a password change): the current session is the one whose id the request
	 * presented, never matched by time. Pending sign-ins and OAuth flows of the user end too.
	 * Personal access tokens and connected apps are kept unless `{ tokens: true }`. Takes effect on those sessions'
	 * next request. A request without a session (a token, signed out) answers 401
	 * `missing_credentials`; a session renewed by another request a moment ago (an id in its
	 * 10 s grace) answers 409 `session_rotated`, since its successor would otherwise end too.
	 */
	async revokeOtherSessions(req: KratosRequest, options: { tokens?: boolean } = {}): Promise<RevokedCredentials> {
		const handle = sessionHandleOf(req);
		const auth = req.auth;
		if (!handle || !auth?.session) {
			throw new HttpError(401, t('core:auth.unauthorized_no_token'), { code: 'missing_credentials' });
		}
		if (handle.row.rotatedAt) {
			throw new HttpError(409, t('core:auth.session_rotated'), { code: 'session_rotated' });
		}
		const source = auth.userSource;
		const id = String(auth.user.id);
		const sessions = await this.options.store.sessions.deleteForUser(source, id, { exceptIdHash: handle.idHash });
		const tokens = options.tokens === true ? await this.options.store.tokens.deleteForUser(source, id) : 0;
		const apps = await this.endConnectedApps(source, id, options.tokens === true);
		this.dropCachedUser(source, id);
		if (sessions + tokens + (apps.connectedApps ?? 0) > 0) {
			await this.events.emit('session_revoked', { userSource: source, userId: id, sessions, tokens, ...apps });
		}
		return { sessions, tokens, ...apps };
	}

	/**
	 * Remove everything the store keeps about a user (sessions, tokens, connected apps, linked
	 * identities), for a user your own code deletes. Deleting a user through its resource does this already.
	 */
	async forgetUser(user: UserRef): Promise<void> {
		const { source, id } = this.ref(user);
		// One store call (one transaction on SQL): a crash never leaves a live session behind
		const { sessions, tokens } = await this.options.store.deleteUser(source, id);
		const apps = await this.endConnectedApps(source, id, true);
		this.dropCachedUser(source, id);
		if (sessions + tokens + (apps.connectedApps ?? 0) > 0) {
			await this.events.emit('session_revoked', { userSource: source, userId: id, sessions, tokens, ...apps });
		}
	}

	private async endConnectedApps(source: string, id: string, end: boolean): Promise<{ connectedApps?: number }> {
		if (!this.oauthServer) return {};
		return { connectedApps: end ? await this.oauthServer.endForUser(source, id) : 0 };
	}

	/**
	 * Give the request's session a new id (after a privilege change, say a role change of the
	 * user themself). The old id keeps working for 10 seconds (requests already in flight).
	 * Returns the new CSRF token, or null when the request has no session or another request
	 * rotated it first.
	 */
	async rotateSession(req: KratosRequest, reply: KratosReply): Promise<string | null> {
		const handle = sessionHandleOf(req);
		if (!handle || handle.row.rotatedAt) return null;
		const guard = this.sessionGuard(handle.guard);
		const now = this.now();
		const raw = newSessionId();
		const idHash = this.options.keys.mac('auth:sessions', raw);
		const next: StoredSession = {
			...handle.row,
			idHash,
			lastSeenAt: new Date(now),
			expiresAt: new Date(Math.min(now + guard.idleMs, handle.row.absoluteExpiresAt.getTime())),
		};
		delete next.rotatedAt;
		try {
			await this.options.store.sessions.rotate(handle.idHash, next, ROTATION_GRACE_MS);
		} catch {
			return null; // another request rotated it: answer with the session as it is
		}
		this.cache.delete(handle.idHash);
		this.setSessionCookie(req, reply, guard, raw, next.absoluteExpiresAt.getTime() - now);
		setSessionHandle(req, { guard: guard.name, raw, idHash, row: next });
		return this.sessionCsrfToken(guard.name, raw);
	}

	/** The sessions of a user (every stage, every guard of the source), for a "where you're signed in" page. */
	async listSessions(user: UserRef): Promise<Array<Omit<StoredSession, 'idHash' | 'data'>>> {
		const { source, id } = this.ref(user);
		const rows = await this.options.store.sessions.listForUser(source, id);
		return rows
			.filter(row => row.stage === 'active' && !row.rotatedAt)
			.map(({ idHash: _id, data: _data, ...rest }) => rest);
	}

	/** Personal access tokens. */
	readonly tokens = {
		/**
		 * Create a token for a user of a token guard's source. The plain text is returned once.
		 * Capped per user (`maxPerUser`), rate limited (10 an hour per user), abilities a subset
		 * of what the creating request's token may do, and an expiry unless the guard allows none.
		 */
		create: async (input: CreateTokenInput): Promise<CreatedToken> => this.createToken(input),
		/** A user's tokens (never their secrets). */
		list: async (user: UserRef & { guard?: string }) => {
			const { source, id } = this.ref(user);
			const rows = await this.options.store.tokens.listForUser(source, id);
			return rows
				.filter(row => !user.guard || row.guard === user.guard)
				.map(({ secretHash: _hash, ...rest }) => rest);
		},
		/** Revoke one token. With `user`, only if it is that user's (a user revoking their own). */
		revoke: async (tokenId: string, user?: UserRef): Promise<boolean> => {
			const row = await this.options.store.tokens.find(tokenId);
			if (!row) return this.revokeGrant(tokenId, user);
			if (user) {
				const { source, id } = this.ref(user);
				if (row.userSource !== source || row.userId !== id) return false;
			}
			await this.options.store.tokens.delete(tokenId);
			await this.events.emit('token_revoked', {
				guard: row.guard,
				userSource: row.userSource,
				userId: row.userId,
				tokenId: row.id,
			});
			return true;
		},
	};

	/** The apps users let act for them (`auth({ oauthServer })`). */
	readonly oauth = {
		grants: {
			/** A user's connected apps, newest first. `users` defaults to the source of the access tokens. */
			list: async (user: UserRef): Promise<OAuthGrantInfo[]> => {
				const oauth = this.requireOAuthServer();
				return (user.users ?? oauth.userSource) === oauth.userSource ? oauth.list(String(user.id)) : [];
			},
			/** Sign a connected app out. With `user`, only if it is that user's. */
			revoke: async (grantId: string, user?: UserRef): Promise<boolean> => {
				this.requireOAuthServer();
				return this.revokeGrant(grantId, user);
			},
		},
	};

	private requireOAuthServer(): OAuthServer {
		if (!this.oauthServer) throw new Error('[kratosjs] panel.auth().oauth needs auth({ oauthServer }).');
		return this.oauthServer;
	}

	private async revokeGrant(id: string, user?: UserRef): Promise<boolean> {
		const oauth = this.oauthServer;
		if (!oauth || (user && (user.users ?? oauth.userSource) !== oauth.userSource)) return false;
		return oauth.revoke(id, user ? String(user.id) : undefined);
	}

	// ========================================================================
	// Extension registries
	// ========================================================================

	/** @internal `panel.registerAuthHook()` */
	registerHook(hooks: AuthHooks): void {
		this.hooks.push(hooks);
	}

	/** @internal `panel.registerAuthChallenge()`: a later registration of a type replaces it. */
	registerChallenge(challenge: AuthChallengeProvider): void {
		this.challenges.set(challenge.type, challenge);
	}

	/** @internal `panel.registerConfirmMethod()`: a later registration of a name replaces it. */
	registerConfirmMethod(method: ConfirmMethod): void {
		if (!method || typeof method.name !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/i.test(method.name)) {
			throw new Error(
				'[kratosjs] registerConfirmMethod({ name }) needs a method name (letters, digits, - and _).',
			);
		}
		if (typeof method.verify !== 'function' || typeof method.isAvailable !== 'function') {
			throw new Error('[kratosjs] registerConfirmMethod() needs isAvailable and verify functions.');
		}
		if (NOT_A_CONFIRMATION.has(method.name)) {
			throw new Error(`[kratosjs] "${method.name}" cannot be a confirm method name.`);
		}
		this.confirmMethods.set(method.name, method);
	}

	/** @internal */
	getMethods(): SignInMethod[] {
		return this.options.methods;
	}

	private async runHook(name: keyof AuthHooks, ...args: unknown[]): Promise<void> {
		for (const hook of this.hooks) {
			const fn = hook[name] as ((...a: unknown[]) => void | Promise<void>) | undefined;
			if (typeof fn === 'function') await fn.apply(hook, args);
		}
	}

	// ========================================================================
	// Requests
	// ========================================================================

	/**
	 * Authenticate a request for a route (`requireAuth`/`optionalAuth`, the panel API, views).
	 * An `Authorization` header means token guards only (cookies are ignored; an invalid token
	 * is 401). Otherwise the session guards' cookies, in the order given. A cookie session on a
	 * write must pass the Origin check and carry the CSRF token. Answers the refusal itself and
	 * returns false; true means go on (`req.auth` is set when someone signed in).
	 * @internal
	 */
	async authenticateRequest(req: KratosRequest, reply: KratosReply, requirement: AuthRequirement): Promise<boolean> {
		this.clearLegacyCookies(req, reply);
		const required = requirement.mode === 'required';
		if (req.auth && requirement.guards.includes(req.auth.guard)) {
			return this.checkAbilities(req, reply, requirement);
		}

		// Only a Bearer credential is a token: another scheme (the `Basic` a browser repeats on
		// every request behind a password-protected proxy) is not ours and changes nothing
		const authorization = req.header('authorization');
		if (authorization !== undefined && isBearer(authorization)) {
			const tokenGuards = requirement.guards
				.map(name => this.options.guards[name])
				.filter((guard): guard is ResolvedTokenGuard => guard?.kind === 'token');
			// No token guard here: the header cannot authenticate, and cookies are not consulted
			if (tokenGuards.length === 0) {
				authFailure(
					reply,
					req,
					new HttpError(401, t('core:auth.unauthorized_invalid_token'), { code: 'invalid_token' }),
				);
				return false;
			}
			const auth = await this.authenticateToken(authorization, tokenGuards);
			if (!auth) {
				authFailure(
					reply,
					req,
					new HttpError(401, t('core:auth.unauthorized_invalid_token'), { code: 'invalid_token' }),
				);
				return false;
			}
			setAuth(req, auth);
			return this.checkAbilities(req, reply, requirement);
		}

		let sawInvalid = false;
		for (const name of requirement.guards) {
			const guard = this.options.guards[name];
			if (guard?.kind !== 'session') continue;
			const result = await this.authenticateSession(req, guard);
			if (result === 'none') continue;
			if (result === 'invalid') {
				sawInvalid = true;
				this.clearSessionCookie(req, reply, guard);
				continue;
			}
			// A write that a cookie authenticates: same site and the session's CSRF token
			if (isUnsafeMethod(req.method) && !(await this.checkCsrf(req, reply, result.handle))) return false;
			setSessionHandle(req, result.handle);
			setAuth(req, result.auth);
			return this.checkAbilities(req, reply, requirement);
		}
		if (!required) return true;
		authFailure(
			reply,
			req,
			sawInvalid
				? new HttpError(401, t('core:auth.unauthorized_invalid_token'), { code: 'invalid_session' })
				: new HttpError(401, t('core:auth.unauthorized_no_token'), { code: 'missing_credentials' }),
		);
		return false;
	}

	private checkAbilities(req: KratosRequest, reply: KratosReply, requirement: AuthRequirement): boolean {
		const missing = (requirement.abilities ?? []).filter(ability => !req.auth?.can(ability));
		if (missing.length === 0) return true;
		authFailure(
			reply,
			req,
			new HttpError(403, t('core:auth.missing_ability'), { code: 'missing_ability', details: { missing } }),
		);
		return false;
	}

	/**
	 * The Origin check and the synchronizer token of a cookie-authenticated write: 403
	 * `cross_site_request` from another site or without `Origin`/`Sec-Fetch-Site`, 419
	 * `csrf_mismatch` without the right token (`X-Kratos-CSRF`, or `_csrf` on a form route).
	 */
	private async checkCsrf(req: KratosRequest, reply: KratosReply, handle: SessionHandle | null): Promise<boolean> {
		if (writeOrigin(req, this.options.getTrustedOrigins()) !== 'same') {
			await refuseRequest(
				reply,
				req,
				new HttpError(403, t('core:auth.cross_site_request'), { code: 'cross_site_request' }),
			);
			return false;
		}
		if (!this.csrfTokenMatches(req, handle)) {
			await refuseRequest(
				reply,
				req,
				new HttpError(419, t('core:auth.csrf_mismatch'), { code: 'csrf_mismatch' }),
			);
			return false;
		}
		return true;
	}

	/** Whether the submitted token is the session's (or, without a session, the flow cookie's). @internal */
	csrfTokenMatches(req: KratosRequest, handle: SessionHandle | null): boolean {
		const submitted = submittedCsrfToken(req);
		if (!submitted) return false;
		if (handle) return this.options.keys.verify('auth:csrf', sessionCsrfData(handle.guard, handle.raw), submitted);
		return this.flow.matches(req, submitted);
	}

	/**
	 * The CSRF check for a form route or `csrfProtection()`: the request's session when an auth
	 * step found one (or a session of `guard`), otherwise the flow cookie. @internal
	 */
	async verifyCsrf(req: KratosRequest, reply: KratosReply, guards: string[]): Promise<boolean> {
		if (!isUnsafeMethod(req.method)) return true;
		let handle = sessionHandleOf(req);
		if (!handle) {
			for (const name of guards) {
				const guard = this.options.guards[name];
				if (guard?.kind !== 'session') continue;
				const result = await this.authenticateSession(req, guard);
				if (typeof result === 'object') {
					handle = result.handle;
					break;
				}
			}
		}
		return this.checkCsrf(req, reply, handle ?? null);
	}

	/**
	 * The CSRF token for this request's page or client: bound to its session (the one an auth
	 * step found, or a valid session of one of `guards`), else to the flow cookie (set when
	 * missing). @internal
	 */
	async csrfTokenFor(req: KratosRequest, reply: KratosReply, guards: string[] = []): Promise<string> {
		const handle = sessionHandleOf(req);
		if (handle) return this.sessionCsrfToken(handle.guard, handle.raw);
		for (const name of guards) {
			const guard = this.options.guards[name];
			if (guard?.kind !== 'session') continue;
			const result = await this.authenticateSession(req, guard);
			if (typeof result === 'object') return this.sessionCsrfToken(guard.name, result.handle.raw);
		}
		return this.flow.token(req, reply);
	}

	private sessionCsrfToken(guard: string, raw: string): string {
		return this.options.keys.mac('auth:csrf', sessionCsrfData(guard, raw));
	}

	/**
	 * Set `req.auth` from a valid session cookie of one of `guards` (no CSRF check, nothing
	 * answered): for pages that show who is signed in. An `Authorization` header is ignored.
	 * @internal
	 */
	async resolveSessionUser(req: KratosRequest, reply: KratosReply, guards: string[]): Promise<boolean> {
		this.clearLegacyCookies(req, reply);
		for (const name of guards) {
			const guard = this.options.guards[name];
			if (guard?.kind !== 'session') continue;
			const result = await this.authenticateSession(req, guard);
			if (result === 'invalid') this.clearSessionCookie(req, reply, guard);
			if (typeof result !== 'object') continue;
			setSessionHandle(req, result.handle);
			setAuth(req, result.auth);
			return true;
		}
		return false;
	}

	/** A session guard's session from its cookie. */
	private async authenticateSession(
		req: KratosRequest,
		guard: ResolvedSessionGuard,
	): Promise<'none' | 'invalid' | { handle: SessionHandle; auth: RequestAuth }> {
		const raw = req.cookies[this.cookieName(req, guard.cookieName, guard)];
		if (!raw) return 'none';
		if (!SESSION_ID.test(raw)) return 'invalid';
		const now = this.now();
		const found = await this.findSession(raw);
		if (!found) return 'invalid';
		const { row, idHash } = found;
		if (row.stage !== 'active' || row.guard !== guard.name || row.userId === null) return 'invalid';
		if (now > row.expiresAt.getTime() + SKEW_MS || now > row.absoluteExpiresAt.getTime() + SKEW_MS) {
			this.cache.delete(idHash);
			return 'invalid';
		}
		const source = this.options.users[guard.users];
		if (!source || row.userSource !== source.name) return 'invalid';

		const cached = this.options.cacheMs ? this.cache.get(idHash) : undefined;
		let user: AuthUser | null;
		if (cached && cached.until > now) {
			user = cached.user;
		} else {
			user = await this.loadUser(source, row.userId);
			if (!user) {
				this.cache.delete(idHash);
				return 'invalid';
			}
			if (this.options.cacheMs) {
				this.cache.set(idHash, {
					until: now + this.options.cacheMs,
					row,
					user,
					userSource: source.name,
					userId: row.userId,
				});
			}
		}
		// A page asking by itself (a timer) does not count as use. Claiming it can only end a session sooner.
		const byItself = req.headers['x-kratosjs-background'] === '1';
		if (!row.rotatedAt && !byItself) {
			const expiresAt = new Date(Math.min(now + guard.idleMs, row.absoluteExpiresAt.getTime()));
			await this.options.store.sessions.touch(idHash, new Date(now), expiresAt);
		}
		const handle: SessionHandle = { guard: guard.name, raw, idHash, row };
		return {
			handle,
			auth: {
				guard: guard.name,
				userSource: source.name,
				user,
				session: {
					createdAt: row.createdAt,
					expiresAt: row.expiresAt,
					absoluteExpiresAt: row.absoluteExpiresAt,
					confirmations: { ...row.confirmations },
				},
				can: () => true,
			},
		};
	}

	/** A session row by its raw id: keyed by the current secret, or a previous one. */
	private async findSession(raw: string): Promise<{ row: StoredSession; idHash: string } | null> {
		const cached = this.options.cacheMs ? this.cache.get(this.options.keys.mac('auth:sessions', raw)) : undefined;
		if (cached && cached.until > this.now()) {
			return { row: cached.row, idHash: cached.row.idHash };
		}
		for (const idHash of this.options.keys.macs('auth:sessions', raw)) {
			const row = await this.options.store.sessions.find(idHash);
			if (row) return { row, idHash };
		}
		return null;
	}

	/** Load and serialize a user, or null when gone or refused by `canSignIn`. */
	private async loadUser(source: BoundUserSource, id: string): Promise<AuthUser | null> {
		const found = await source.findById(id);
		if (!found) return null;
		if (source.foundIsSerialized) return found as AuthUser;
		if (!(await source.canSignIn(found))) return null;
		return source.serialize(found);
	}

	/** A bearer token for one of `guards`. */
	private async authenticateToken(authorization: string, guards: ResolvedTokenGuard[]): Promise<RequestAuth | null> {
		const match = /^Bearer\s+([A-Za-z0-9_]+)$/i.exec(authorization.trim());
		if (!match) return null;
		const parts = match[1].split('_');
		if (parts.length !== 3) return null;
		const [prefix, id, secret] = parts;
		const candidates = guards.filter(guard => guard.prefix === prefix);
		if (candidates.length === 0 || !/^[A-Za-z0-9]{20}$/.test(id) || !/^[A-Za-z0-9]{40}$/.test(secret)) return null;
		// The OAuth server's guard has its tokens with its grants, and no others
		const connected = candidates.some(guard => guard.name === this.oauthServer?.guard.name);
		const personal = candidates.filter(guard => guard.name !== this.oauthServer?.guard.name);
		const row = personal.length > 0 ? await this.options.store.tokens.find(id) : null;
		if (!row) return connected ? this.oauthServer!.authenticate(id, secret) : null;
		const guard = personal.find(candidate => candidate.name === row.guard);
		if (!guard) return null;
		if (!this.options.keys.verify('auth:tokens', secret, row.secretHash)) return null;
		const now = this.now();
		if (row.expiresAt && now > row.expiresAt.getTime()) return null;
		const source = this.options.users[guard.users];
		if (!source || row.userSource !== source.name) return null;
		const user = await this.loadUser(source, row.userId);
		if (!user) return null;
		await this.options.store.tokens.touch(row.id, new Date(now));
		const abilities = [...row.abilities];
		return {
			guard: guard.name,
			userSource: source.name,
			user,
			token: { id: row.id, name: row.name, abilities, expiresAt: row.expiresAt },
			can: ability => abilities.includes('*') || abilities.includes(ability),
		};
	}

	// ========================================================================
	// Sign-in (POST /auth/login, /auth/challenge, /auth/logout, GET /auth/me)
	// ========================================================================

	private sessionGuard(name: string): ResolvedSessionGuard {
		const guard = this.options.guards[name];
		if (guard?.kind !== 'session') {
			throw new BadRequestError(t('core:auth.unknown_guard', { guard: name }), { code: 'unknown_guard' });
		}
		return guard;
	}

	/** Whether `name` is a session guard. @internal */
	isSessionGuard(name: string): boolean {
		return this.options.guards[name]?.kind === 'session';
	}

	/** The methods that sign into `guard`. @internal */
	methodsFor(guard: string): SignInMethod[] {
		return this.options.methods.filter(method => !method.guards || method.guards.includes(guard));
	}

	private hookContext(req: KratosRequest, guard: ResolvedSessionGuard, provider: string): AuthHookContext {
		return { provider, req, getEm: this.options.getEm, guard: guard.name, userSource: guard.users };
	}

	/** `POST /auth/login`: run a method, then the guard's challenges, then create the session. @internal */
	async signIn(
		req: KratosRequest,
		reply: KratosReply,
		guardName: string,
		methodName: unknown,
		credentials: Record<string, unknown>,
	): Promise<LoginResult> {
		const guard = this.sessionGuard(guardName);
		const ctx: AuthHookContext = { ...this.hookContext(req, guard, String(methodName ?? '')), credentials };
		const failed = (reason: SignInRefusal['reason'], step: 'request' | 'password' | 'method', userId?: string) =>
			this.events.emit('sign_in_failed', {
				guard: guard.name,
				userSource: guard.users,
				ip: req.ip,
				reason,
				step,
				...(typeof methodName === 'string' && methodName ? { method: methodName } : {}),
				...(userId !== undefined ? { userId } : {}),
			});

		if (typeof methodName !== 'string' || methodName === '') {
			const error = new SignInRefusal(400, t('core:auth.provider_required'), {
				code: 'provider_required',
				reason: 'bad_request',
			});
			await this.runHook('onLoginFailure', error, ctx);
			await failed('bad_request', 'request');
			throw error;
		}
		const method = this.methodsFor(guard.name).find(
			candidate => candidate.name === methodName || candidate.aliases?.includes(methodName),
		);
		if (!method) {
			const error = new SignInRefusal(400, t('core:auth.provider_not_found', { provider: methodName }), {
				code: 'provider_not_found',
				reason: 'unknown_method',
			});
			await this.runHook('onLoginFailure', error, ctx);
			await failed('unknown_method', 'request');
			throw error;
		}
		ctx.provider = method.name;
		const source = this.options.users[guard.users];
		const step = method.name === 'password' ? 'password' : 'method';
		let userId: string | undefined;
		try {
			await this.runHook('beforeAuthenticate', ctx);
			const entity = await method.authenticate({
				credentials,
				req,
				guard: guard.name,
				users: source,
				counters: this.options.store.counters,
				now: this.now(),
				store: this.options.store,
				keys: this.options.keys,
				factors: this.factors,
			});
			if (!entity) {
				throw new SignInRefusal(401, t('core:auth.invalid_credentials'), {
					code: 'invalid_credentials',
					reason: 'invalid_credentials',
				});
			}
			userId = source.idOf(entity);
			if (!(await source.canSignIn(entity))) {
				throw new SignInRefusal(403, t('core:auth.account_disabled'), {
					code: 'account_disabled',
					reason: 'account_disabled',
					userId,
				});
			}
			const user = await source.serialize(entity);
			await this.runHook('afterAuthenticate', user, ctx);
			return await this.challengeOrSession(req, reply, guard, method.name, userId, user, ctx);
		} catch (error) {
			await this.runHook('onLoginFailure', error, ctx);
			const refusal = error instanceof SignInRefusal ? error : undefined;
			const reason = refusal?.reason ?? (error instanceof HttpError ? 'refused' : 'error');
			const failedStep = refusal && refusal.reason === 'bad_request' ? 'request' : step;
			await failed(reason, failedStep, refusal?.userId ?? userId);
			throw error;
		}
	}

	/** Start the guard's challenges on a pending row, or create the session. */
	private async challengeOrSession(
		req: KratosRequest,
		reply: KratosReply,
		guard: ResolvedSessionGuard,
		method: string,
		userId: string,
		user: AuthUser,
		ctx: AuthHookContext,
	): Promise<LoginResult> {
		const pending: string[] = [];
		for (const challenge of this.challenges.values()) {
			if (await challenge.isRequired(user, ctx)) pending.push(challenge.type);
		}
		if (pending.length === 0) return this.completeSignIn(req, reply, guard, method, userId, user, ctx);

		const now = this.now();
		const first = this.challenges.get(pending[0])!;
		const raw = newSessionId();
		const idHash = this.options.keys.mac('auth:sessions', raw);
		const total = pending.reduce((sum, type) => sum + stepMs(this.challenges.get(type)), 0);
		const row: StoredSession = {
			idHash,
			guard: guard.name,
			userSource: guard.users,
			userId,
			stage: 'pending',
			createdAt: new Date(now),
			lastSeenAt: new Date(now),
			expiresAt: new Date(now + stepMs(first)),
			absoluteExpiresAt: new Date(now + Math.min(total, PENDING_MAX_MS)),
			confirmations: {},
			...(req.ip ? { ip: req.ip } : {}),
			data: { pending, method, user },
		};
		await this.deletePending(req, reply, guard);
		await this.options.store.sessions.create(row);
		reply.cookie(this.cookieName(req, pendingCookie(guard), guard), raw, {
			...this.cookieBase(req, guard),
			maxAge: row.absoluteExpiresAt.getTime() - now,
		});
		return {
			status: 'challenge',
			challenge: { type: pending[0], data: await first.getChallengeData?.(user, ctx) },
			csrfToken: this.sessionCsrfToken(guard.name, raw),
		};
	}

	/** The pending sign-in of this browser for `guard`. */
	private async findPending(
		req: KratosRequest,
		guard: ResolvedSessionGuard,
	): Promise<{ raw: string; idHash: string; row: StoredSession } | null> {
		const raw = req.cookies[this.cookieName(req, pendingCookie(guard), guard)];
		if (!raw || !SESSION_ID.test(raw)) return null;
		const found = await this.findSession(raw);
		if (!found) return null;
		const { row } = found;
		const now = this.now();
		if (row.stage !== 'pending' || row.guard !== guard.name || row.userId === null) return null;
		if (now > row.expiresAt.getTime() || now > row.absoluteExpiresAt.getTime()) return null;
		return { raw, idHash: found.idHash, row };
	}

	private async deletePending(req: KratosRequest, reply: KratosReply, guard: ResolvedSessionGuard): Promise<void> {
		const name = this.cookieName(req, pendingCookie(guard), guard);
		const raw = req.cookies[name];
		if (!raw) return;
		if (SESSION_ID.test(raw)) {
			for (const idHash of this.options.keys.macs('auth:sessions', raw)) {
				const row = await this.options.store.sessions.find(idHash);
				if (row?.stage === 'pending') await this.options.store.sessions.delete(idHash);
			}
		}
		reply.clearCookie(name, { path: '/', ...(guard.domain ? { domain: guard.domain } : {}) });
	}

	/**
	 * The CSRF token of this browser's pending sign-in, for a client that reloaded the challenge
	 * page. @internal
	 */
	async pendingCsrfToken(req: KratosRequest, guardName: string): Promise<string | null> {
		const pending = await this.findPending(req, this.sessionGuard(guardName));
		return pending ? this.sessionCsrfToken(guardName, pending.raw) : null;
	}

	/** `POST /auth/challenge`: answer the pending sign-in's current step. @internal */
	async verifyChallenge(
		req: KratosRequest,
		reply: KratosReply,
		guardName: string,
		type: unknown,
		payload: unknown,
	): Promise<LoginResult> {
		const guard = this.sessionGuard(guardName);
		const pendingRow = await this.findPending(req, guard);
		const method = typeof pendingRow?.row.data.method === 'string' ? pendingRow.row.data.method : 'unknown';
		const ctx = this.hookContext(req, guard, method);
		const userId = pendingRow?.row.userId ?? undefined;
		const fail = async (
			error: HttpError,
			reason: SignInRefusal['reason'],
			challenge?: { type: string; failure: 'verification_failed' | 'challenge_locked' | 'rate_limited' },
		): Promise<never> => {
			await this.runHook('onLoginFailure', error, ctx);
			if (challenge && userId) {
				await this.events.emit('challenge_failed', {
					guard: guard.name,
					userSource: guard.users,
					ip: req.ip,
					userId,
					type: challenge.type,
					enrolment: isEnrolmentChallenge(challenge.type),
					reason: challenge.failure,
				});
			}
			await this.events.emit('sign_in_failed', {
				guard: guard.name,
				userSource: guard.users,
				ip: req.ip,
				reason,
				step: reason === 'bad_request' ? 'request' : 'challenge',
				method,
				...(userId ? { userId } : {}),
				...(typeof type === 'string' && type ? { challengeType: type } : {}),
			});
			throw error;
		};

		if (typeof type !== 'string' || type === '') {
			return fail(
				new HttpError(400, t('core:auth.challenge_fields_required'), { code: 'challenge_fields_required' }),
				'bad_request',
			);
		}
		const expired = () => new HttpError(401, t('core:auth.challenge_expired'), { code: 'challenge_expired' });
		if (!pendingRow) return fail(expired(), 'challenge_expired');

		// The pending sign-in's own CSRF token (the challenge page got it with the challenge)
		if (writeOrigin(req, this.options.getTrustedOrigins()) !== 'same') {
			return fail(
				new HttpError(403, t('core:auth.cross_site_request'), { code: 'cross_site_request' }),
				'refused',
			);
		}
		if (
			!this.csrfTokenMatches(req, {
				guard: guard.name,
				raw: pendingRow.raw,
				idHash: pendingRow.idHash,
				row: pendingRow.row,
			})
		) {
			return fail(new HttpError(419, t('core:auth.csrf_mismatch'), { code: 'csrf_mismatch' }), 'refused');
		}

		const { row, idHash } = pendingRow;
		const pending = Array.isArray(row.data.pending) ? (row.data.pending as string[]) : [];
		const challenge = this.challenges.get(type);
		if (pending[0] !== type || !challenge) return fail(expired(), 'challenge_expired');

		// Counted before the answer is checked; a right answer is accepted once
		const attemptKey = `${idHash}:${pending.length}:${type}`;
		const userKey = `${row.userSource}:${row.userId}:${type}`;
		const ttlMs = Math.max(1000, row.expiresAt.getTime() - this.now());
		const reservation = await this.challengeLimiter.reserve(attemptKey, userKey, ttlMs);
		if (!reservation.allowed) {
			if (reservation.reason === 'user') {
				const retryAfter = Math.ceil(reservation.retryAfterMs / 1000);
				return fail(
					new TooManyRequestsError(
						t('core:auth.challenge_wait', { minutes: Math.max(1, Math.ceil(retryAfter / 60)) }),
						{ code: 'too_many_attempts', retryAfter },
					),
					'rate_limited',
					{ type, failure: 'rate_limited' },
				);
			}
			await this.deletePending(req, reply, guard);
			return fail(
				new HttpError(429, t('core:auth.challenge_locked'), { code: 'challenge_locked' }),
				'challenge_locked',
				{ type, failure: 'challenge_locked' },
			);
		}

		// A challenge of a confirm method's factor (TOTP) shares that factor's budget per user
		const factor = this.confirmMethodForChallenge(type);
		if (factor) {
			// Reserved before the check: parallel answers can't each find the budget open
			const blocked = await this.factors.reserve(factor.name, row.userSource, row.userId!);
			if (blocked !== null) {
				return fail(
					new TooManyRequestsError(
						t('core:auth.challenge_wait', { minutes: Math.max(1, Math.ceil(blocked / 60)) }),
						{ code: 'too_many_attempts', retryAfter: blocked },
					),
					'rate_limited',
					{ type, failure: 'rate_limited' },
				);
			}
		}

		const source = this.options.users[guard.users];
		const entity = await source.findById(row.userId!);
		if (!entity || (!source.foundIsSerialized && !(await source.canSignIn(entity)))) {
			if (factor) await this.factors.release(factor.name, row.userSource, row.userId!);
			await this.deletePending(req, reply, guard);
			return fail(
				new HttpError(403, t('core:auth.account_disabled'), { code: 'account_disabled' }),
				'account_disabled',
			);
		}
		// The user as the sign-in left it (afterAuthenticate changes are kept)
		const user = (row.data.user as AuthUser) ?? (await source.serialize(entity));
		let verdict: boolean | ChallengeVerdict;
		try {
			verdict = await challenge.verify(user, payload, ctx);
		} catch (error) {
			// A check that throws still spends the attempt reserved in the factor's budget
			await this.runHook('onLoginFailure', error, ctx);
			await this.events.emit('sign_in_failed', {
				guard: guard.name,
				userSource: guard.users,
				ip: req.ip,
				reason: error instanceof HttpError ? 'refused' : 'error',
				step: 'challenge',
				method,
				userId: row.userId!,
				challengeType: type,
			});
			throw error;
		}
		// `{ passed, confirms }`: an object is judged by `passed` (never by being truthy)
		const ok = typeof verdict === 'object' && verdict !== null ? verdict.passed === true : !!verdict;
		if (!ok) {
			// The attempt was counted by the reservation
			return fail(
				new HttpError(401, t('core:auth.verification_failed'), { code: 'verification_failed' }),
				'verification_failed',
				{ type, failure: 'verification_failed' },
			);
		}
		if (factor) await this.factors.succeeded(factor.name, row.userSource, row.userId!);
		if (!(await this.challengeLimiter.recordSuccess(attemptKey, userKey, ttlMs))) {
			return fail(
				new HttpError(429, t('core:auth.challenge_locked'), { code: 'challenge_locked' }),
				'challenge_locked',
				{ type, failure: 'challenge_locked' },
			);
		}
		await this.events.emit('challenge_passed', {
			guard: guard.name,
			userSource: guard.users,
			ip: req.ip,
			userId: row.userId!,
			type,
			enrolment: isEnrolmentChallenge(type),
		});

		const remaining = pending.slice(1);
		const passedBefore = Array.isArray(row.data.passed) ? (row.data.passed as string[]) : [];
		const passed = [...passedBefore, type];
		// What the step counts as fresh: its factor's confirm method, unless the verdict says
		// otherwise (a recovery code is a way back in, not a TOTP confirmation)
		// A verdict can only narrow what the step proves: it may name its own factor's method or a
		// name that is no confirm method ('recovery'), never another confirm method (a challenge
		// must not stamp `password` or `emailCode` it did not check)
		const confirms = typeof verdict === 'object' && verdict !== null ? verdict.confirms : undefined;
		const own = this.confirmMethodForChallenge(type)?.name;
		const stamp =
			confirms === false
				? undefined
				: typeof confirms === 'string' && confirms !== ''
					? NOT_A_CONFIRMATION.has(confirms) || (confirms !== own && this.confirmMethods.has(confirms))
						? undefined
						: confirms
					: own;
		const stamps = [
			...(Array.isArray(row.data.stamps)
				? (row.data.stamps as string[])
				: passedBefore.flatMap(passedType => {
						const confirm = this.confirmMethodForChallenge(passedType);
						return confirm ? [confirm.name] : [];
					})),
			...(stamp ? [stamp] : []),
		];
		if (remaining.length > 0) {
			const next = this.challenges.get(remaining[0]);
			const now = this.now();
			await this.options.store.sessions.update(idHash, {
				data: { ...row.data, pending: remaining, passed, stamps },
				lastSeenAt: new Date(now),
				expiresAt: new Date(Math.min(now + stepMs(next), row.absoluteExpiresAt.getTime())),
			});
			return {
				status: 'challenge',
				challenge: { type: remaining[0], data: await next?.getChallengeData?.(user, ctx) },
				csrfToken: this.sessionCsrfToken(guard.name, pendingRow.raw),
			};
		}
		// Promoted under a new id: the pending row never authenticates
		await this.options.store.sessions.delete(idHash);
		reply.clearCookie(this.cookieName(req, pendingCookie(guard), guard), {
			path: '/',
			...(guard.domain ? { domain: guard.domain } : {}),
		});
		// The challenges passed count as fresh for the confirm methods of their factor (`stamps`)
		return this.completeSignIn(req, reply, guard, method, row.userId!, user, ctx, stamps);
	}

	/** The sign-in's stamps that `auth({ freshAuth: { signInCounts } })` counts as fresh. */
	private signInStamps(names: string[]): string[] {
		const counts = this.options.freshAuth?.signInCounts ?? true;
		if (counts === true) return names;
		if (counts === false) return [];
		return names.filter(name => counts.includes(name));
	}

	/**
	 * When a confirmation made now is stamped: later than the session's sign-in, so a stamp
	 * newer than `createdAt` always comes from `POST /auth/confirm` (the 2FA plugin relies on it).
	 */
	private confirmationTime(row: StoredSession): number {
		return Math.max(this.now(), row.createdAt.getTime() + 1);
	}

	/** Create the session: a new id (the browser's earlier session of this guard is deleted). */
	private async completeSignIn(
		req: KratosRequest,
		reply: KratosReply,
		guard: ResolvedSessionGuard,
		method: string,
		userId: string,
		user: AuthUser,
		ctx: AuthHookContext,
		stamps: string[] = [],
	): Promise<LoginResult> {
		await this.runHook('beforeIssueTokens', user, ctx);
		const previous = req.cookies[this.cookieName(req, guard.cookieName, guard)];
		if (previous && SESSION_ID.test(previous)) {
			for (const idHash of this.options.keys.macs('auth:sessions', previous)) {
				await this.options.store.sessions.delete(idHash);
				this.cache.delete(idHash);
			}
		}
		const now = this.now();
		const raw = newSessionId();
		const idHash = this.options.keys.mac('auth:sessions', raw);
		const row: StoredSession = {
			idHash,
			guard: guard.name,
			userSource: guard.users,
			userId,
			stage: 'active',
			createdAt: new Date(now),
			lastSeenAt: new Date(now),
			expiresAt: new Date(now + guard.idleMs),
			absoluteExpiresAt: new Date(now + guard.absoluteMs),
			// The sign-in method (and the challenges' factors) count as a fresh authentication,
			// as far as `freshAuth.signInCounts` lets them
			confirmations: Object.fromEntries(this.signInStamps([method, ...stamps]).map(name => [name, now])),
			...(req.ip ? { ip: req.ip } : {}),
			...(req.header('user-agent') ? { userAgent: req.header('user-agent')!.slice(0, 512) } : {}),
			data: {},
		};
		await this.options.store.sessions.create(row);
		this.setSessionCookie(req, reply, guard, raw, guard.absoluteMs);
		setSessionHandle(req, { guard: guard.name, raw, idHash, row });
		await this.runHook(
			'afterIssueTokens',
			user,
			{
				guard: guard.name,
				userSource: guard.users,
				expiresAt: row.expiresAt,
				absoluteExpiresAt: row.absoluteExpiresAt,
			},
			ctx,
		);
		await this.runHook('onLoginSuccess', user, ctx);
		await this.events.emit('signed_in', { guard: guard.name, userSource: guard.users, userId, method, ip: req.ip });
		return { status: 'authenticated', user, csrfToken: this.sessionCsrfToken(guard.name, raw) };
	}

	/**
	 * `POST /auth/logout`: delete this browser's session (and its pending sign-in), or with
	 * `everywhere` every session of the user in this source. A cookie session needs the CSRF
	 * token. @internal
	 */
	async logout(req: KratosRequest, reply: KratosReply, guardName: string, everywhere: boolean): Promise<boolean> {
		const guard = this.sessionGuard(guardName);
		const ctx = this.hookContext(req, guard, 'unknown');
		const result = await this.authenticateSession(req, guard);
		const session = typeof result === 'object' ? result : null;
		if (session && !(await this.checkCsrf(req, reply, session.handle))) return false;
		if (!session && writeOrigin(req, this.options.getTrustedOrigins()) === 'cross') {
			authFailure(
				reply,
				req,
				new HttpError(403, t('core:auth.cross_site_request'), { code: 'cross_site_request' }),
			);
			return false;
		}
		await this.runHook('beforeLogout', ctx);
		if (session) {
			const { row, idHash } = session.handle;
			if (everywhere) {
				await this.options.store.sessions.deleteForUser(row.userSource, row.userId!);
				this.dropCachedUser(row.userSource, row.userId!);
			} else {
				await this.options.store.sessions.delete(idHash);
				this.cache.delete(idHash);
			}
		}
		await this.deletePending(req, reply, guard);
		this.clearSessionCookie(req, reply, guard);
		this.clearLegacyCookies(req, reply);
		await this.runHook('afterLogout', ctx);
		if (session) {
			await this.events.emit('signed_out', {
				guard: guard.name,
				userSource: guard.users,
				userId: session.handle.row.userId!,
				everywhere,
				ip: req.ip,
			});
		}
		return true;
	}

	/** `GET /auth/me`: the user of `guard`'s session, or null. @internal */
	async currentUser(req: KratosRequest, reply: KratosReply, guardName: string): Promise<AuthUser | null> {
		const guard = this.sessionGuard(guardName);
		this.clearLegacyCookies(req, reply);
		const result = await this.authenticateSession(req, guard);
		if (result === 'none') return null;
		if (result === 'invalid') {
			this.clearSessionCookie(req, reply, guard);
			return null;
		}
		setSessionHandle(req, result.handle);
		setAuth(req, result.auth);
		return result.auth.user;
	}

	/**
	 * Create a session for a user without signing in (the test client's `actingAs`): returns
	 * the cookie to send and the session's CSRF token. The user must exist in the guard's
	 * source. Challenges do not run. @internal
	 */
	async createSessionFor(
		guardName: string,
		userId: string | number,
		options: { secure?: boolean } = {},
	): Promise<{ cookieName: string; value: string; csrfToken: string }> {
		const guard = this.sessionGuard(guardName);
		const source = this.options.users[guard.users];
		const id = String(userId);
		if (!(await source.findById(id))) {
			throw new Error(`[kratosjs] actingAs: no user "${id}" in the user source "${source.name}".`);
		}
		const now = this.now();
		const raw = newSessionId();
		await this.options.store.sessions.create({
			idHash: this.options.keys.mac('auth:sessions', raw),
			guard: guard.name,
			userSource: source.name,
			userId: id,
			stage: 'active',
			createdAt: new Date(now),
			lastSeenAt: new Date(now),
			expiresAt: new Date(now + guard.idleMs),
			absoluteExpiresAt: new Date(now + guard.absoluteMs),
			confirmations: { acting_as: now },
			data: {},
		});
		const secure = guard.secure ?? options.secure ?? false;
		return {
			cookieName: guard.prefix && secure ? `__Host-${guard.cookieName}` : guard.cookieName,
			value: raw,
			csrfToken: this.sessionCsrfToken(guard.name, raw),
		};
	}

	// ========================================================================
	// Fresh authentication (step-up: requireFreshAuth, POST /auth/confirm)
	// ========================================================================

	/** The requirement of options or of a named operation, or null when it is turned off. @internal */
	freshAuthRequirement(options: FreshAuthOptions | string = {}): ResolvedFreshAuth | null {
		const within = this.options.freshAuth?.within ?? '5m';
		if (typeof options === 'string') {
			const configured = this.options.freshAuth?.require?.[options];
			if (configured === false) return null;
			return resolveFreshAuth(typeof configured === 'object' ? configured : {}, within);
		}
		return resolveFreshAuth(options, within);
	}

	/**
	 * Throw unless the request's session proved who its user is recently enough (a sign-in or
	 * `POST /auth/confirm`): 403 `fresh_auth_required` with the methods the user can confirm
	 * with, or 403 `enrolment_required` when they have none of the required methods. A token is
	 * never fresh. Pass options or the name of an operation of the fresh-auth list.
	 */
	async assertFreshAuth(req: KratosRequest, options: FreshAuthOptions | string = {}): Promise<void> {
		const requirement = this.freshAuthRequirement(options);
		if (!requirement) return;
		const auth = req.auth;
		if (!auth) {
			throw new HttpError(401, t('core:auth.unauthorized_no_token'), { code: 'missing_credentials' });
		}
		const within = Math.round(requirement.withinMs / 1000);
		if (!auth.session) {
			throw new HttpError(403, t('core:auth.fresh_auth_required'), {
				code: 'fresh_auth_required',
				details: { methods: [], within, reason: 'token' },
			});
		}
		if (this.isFresh(auth.session.confirmations, requirement)) return;
		const available = await this.availableConfirmMethods(req, requirement.methods);
		if (available.length === 0) {
			throw new HttpError(403, t('core:auth.enrolment_required'), {
				code: 'enrolment_required',
				details: { methods: requirement.methods ?? [] },
			});
		}
		throw new HttpError(403, t('core:auth.fresh_auth_required'), {
			code: 'fresh_auth_required',
			details: { methods: available.map(describeConfirmMethod), within },
		});
	}

	/** Whether a new sign-in can satisfy an operation (`signInCounts` and the operation's `methods`). @internal */
	signInCanConfirm(action: string): boolean {
		const methods = this.freshAuthRequirement(action)?.methods;
		const counts = this.options.freshAuth?.signInCounts ?? true;
		if (!methods || counts === true) return true;
		return counts !== false && methods.some(method => counts.includes(method));
	}

	private isFresh(confirmations: Record<string, number> | undefined, requirement: ResolvedFreshAuth): boolean {
		const now = this.now();
		for (const [method, at] of Object.entries(confirmations ?? {})) {
			if (NOT_A_CONFIRMATION.has(method)) continue;
			if (requirement.methods && !requirement.methods.includes(method)) continue;
			if (typeof at === 'number' && at <= now + SKEW_MS && now - at <= requirement.withinMs) return true;
		}
		return false;
	}

	/**
	 * Every confirm method of a guard: password, email code, the OAuth methods whose provider
	 * forces a re-login (Google), and the registered ones.
	 */
	private confirmMethodsOf(guardName: string): ConfirmMethod[] {
		const out = new Map<string, ConfirmMethod>();
		const methods = this.methodsFor(guardName);
		if (methods.some(isPasswordMethod)) out.set('password', this.passwordConfirm);
		for (const method of methods) {
			const oauth = oauthInternals(method);
			if (oauth?.spec.reauthenticates) {
				let confirm = this.oauthConfirms.get(oauth.name);
				if (!confirm) {
					confirm = this.oauthFlows().confirmMethod(oauth);
					this.oauthConfirms.set(oauth.name, confirm);
				}
				out.set(oauth.name, confirm);
				continue;
			}
			const internals = emailCodeInternals(method);
			if (!internals) continue;
			out.set(
				method.name,
				internals.confirmMethod(
					{ keys: this.options.keys, store: this.options.store, now: this.now },
					() => method.guards ?? this.getGuardNames(),
				),
			);
		}
		for (const [name, method] of this.confirmMethods) out.set(name, method);
		return [...out.values()];
	}

	private readonly passwordConfirm: ConfirmMethod = {
		name: 'password',
		isAvailable: async (user, ctx) => {
			if (!ctx.users.passwordHashOf) return false;
			const entity = await ctx.users.findById(String(user.id));
			return !!entity && !!ctx.users.passwordHashOf(entity);
		},
		verify: async (user, payload, ctx) => {
			const plain = (payload as { password?: unknown } | null)?.password;
			if (typeof plain !== 'string' || plain === '' || Buffer.byteLength(plain, 'utf8') > MAX_PASSWORD_BYTES) {
				return false;
			}
			const entity = await ctx.users.findById(String(user.id));
			const hash = entity ? ctx.users.passwordHashOf?.(entity) : undefined;
			if (!hash) return false;
			return (ctx.users.verifyPassword ?? verifyPassword)(plain, hash);
		},
	};

	/** The confirm method whose factor a sign-in challenge type proves. */
	private confirmMethodForChallenge(type: string): ConfirmMethod | undefined {
		for (const method of this.confirmMethods.values()) if (method.challengeTypes?.includes(type)) return method;
		return undefined;
	}

	private confirmContext(req: KratosRequest): ConfirmMethodContext {
		const auth = req.auth!;
		return { req, guard: auth.guard, userSource: auth.userSource, users: this.options.users[auth.userSource] };
	}

	/** The confirm methods the request's user can use (of `only`, when given). */
	private async availableConfirmMethods(req: KratosRequest, only?: string[]): Promise<ConfirmMethod[]> {
		const auth = req.auth;
		if (!auth?.session) return [];
		const ctx = this.confirmContext(req);
		const out: ConfirmMethod[] = [];
		for (const method of this.confirmMethodsOf(auth.guard)) {
			if (only && !only.includes(method.name)) continue;
			try {
				if (await method.isAvailable(auth.user, ctx)) out.push(method);
			} catch (error) {
				getLogger().error(`[kratosjs] confirm method "${method.name}" isAvailable failed`, { error });
			}
		}
		return out;
	}

	/** `GET /auth/confirm`: the methods the signed-in user can confirm with. @internal */
	async listConfirmMethods(req: KratosRequest): Promise<ReturnType<typeof describeConfirmMethod>[]> {
		return (await this.availableConfirmMethods(req)).map(describeConfirmMethod);
	}

	/**
	 * `POST /auth/confirm/start { method }`: a method's first step (an email code; for a redirect
	 * method, `{ status: 'redirect', url }`). @internal
	 */
	async startConfirm(req: KratosRequest, methodName: unknown, reply?: KratosReply): Promise<unknown> {
		const method = await this.confirmMethodNamed(req, methodName);
		if (!method.start) return { status: 'ready' };
		if (method.redirect) {
			// A spent budget is not worth a trip to the provider
			const auth = req.auth!;
			const blocked = await this.factors.blocked(method.name, auth.userSource, String(auth.user.id));
			if (blocked !== null) {
				throw new TooManyRequestsError(t('core:auth.too_many_attempts'), {
					code: 'too_many_attempts',
					retryAfter: blocked,
				});
			}
		}
		return (await method.start(req.auth!.user, { ...this.confirmContext(req), reply })) ?? { status: 'ready' };
	}

	/** The OAuth flows (the confirm methods of OAuth providers start them). */
	private oauthFlows(): OAuthFlows {
		this.oauthFlowsInstance ??= new OAuthFlows(this);
		return this.oauthFlowsInstance;
	}

	/** The keyed hash of the request's session (the auth step found it), or undefined. @internal */
	sessionIdHashOf(req: KratosRequest): string | undefined {
		return sessionHandleOf(req)?.idHash;
	}

	/**
	 * Stamp a stored session as freshly confirmed with `method` and give it a new id, as
	 * `POST /auth/confirm` does (an OAuth confirmation: the provider's callback does not carry
	 * the SameSite=Strict session cookie, so the session that started the flow is found by its
	 * id; the flow cookie proved it is this browser). The new id's cookie is set on the
	 * callback's answer; the old id keeps working unconfirmed for the rotation grace, so a copy
	 * of it held elsewhere is never made fresh. @internal
	 */
	async confirmSessionByRedirect(
		req: KratosRequest,
		reply: KratosReply,
		idHash: string,
		method: string,
	): Promise<void> {
		const store = this.options.store;
		const row = await store.sessions.find(idHash);
		if (!row || row.stage !== 'active' || row.rotatedAt) {
			throw new HttpError(401, t('core:auth.unauthorized_no_token'), { code: 'missing_credentials' });
		}
		const guard = this.sessionGuard(row.guard);
		const now = this.now();
		const raw = newSessionId();
		const next: StoredSession = {
			...row,
			idHash: this.options.keys.mac('auth:sessions', raw),
			lastSeenAt: new Date(now),
			expiresAt: new Date(Math.min(now + guard.idleMs, row.absoluteExpiresAt.getTime())),
			confirmations: { ...row.confirmations, [method]: this.confirmationTime(row) },
		};
		delete next.rotatedAt;
		// Throws when another request rotated it first: the confirmation is then not kept
		await store.sessions.rotate(idHash, next, ROTATION_GRACE_MS);
		this.cache.delete(idHash);
		this.setSessionCookie(req, reply, guard, raw, next.absoluteExpiresAt.getTime() - now);
	}

	private async confirmMethodNamed(req: KratosRequest, methodName: unknown): Promise<ConfirmMethod> {
		const auth = req.auth;
		if (!auth?.session) {
			throw new HttpError(401, t('core:auth.unauthorized_no_token'), { code: 'missing_credentials' });
		}
		if (typeof methodName !== 'string' || methodName === '') {
			throw new BadRequestError(t('core:auth.confirm_method_required'), { code: 'confirm_method_required' });
		}
		const method = this.confirmMethodsOf(auth.guard).find(candidate => candidate.name === methodName);
		if (!method) {
			throw new BadRequestError(t('core:auth.confirm_method_unknown', { method: methodName }), {
				code: 'confirm_method_unknown',
			});
		}
		if (!(await method.isAvailable(auth.user, this.confirmContext(req)))) {
			await this.events.emit('fresh_auth_failed', {
				guard: auth.guard,
				userSource: auth.userSource,
				userId: String(auth.user.id),
				method: method.name,
				reason: 'unavailable',
				ip: req.ip,
			});
			throw new BadRequestError(t('core:auth.confirm_method_unavailable', { method: methodName }), {
				code: 'confirm_method_unavailable',
			});
		}
		return method;
	}

	/**
	 * `POST /auth/confirm { method, payload }`: check the answer on the factor's budget, stamp the
	 * session for the method and give it a new id. @internal
	 */
	async confirm(
		req: KratosRequest,
		reply: KratosReply,
		methodName: unknown,
		payload: unknown,
	): Promise<{ status: 'confirmed'; method: string; csrfToken: string }> {
		const method = await this.confirmMethodNamed(req, methodName);
		// A redirect method (an OAuth re-login) answers through the provider's callback
		if (method.redirect) {
			throw new BadRequestError(t('core:auth.confirm_use_start', { method: method.name }), {
				code: 'confirm_use_start',
			});
		}
		const auth = req.auth!;
		const userId = String(auth.user.id);
		const who = { guard: auth.guard, userSource: auth.userSource, userId, method: method.name, ip: req.ip };
		// Reserved before the check (one atomic increment): parallel wrong answers can't each
		// find the budget open
		const blocked = await this.factors.reserve(method.name, auth.userSource, userId);
		if (blocked !== null) {
			await this.events.emit('fresh_auth_failed', { ...who, reason: 'rate_limited' });
			throw new TooManyRequestsError(t('core:auth.too_many_attempts'), {
				code: 'too_many_attempts',
				retryAfter: blocked,
			});
		}
		// A check that fails with an error is a wrong answer for the budget (a method that
		// throws on some payloads must not give unlimited tries); an HttpError keeps its answer
		let ok: boolean;
		let thrown: unknown;
		try {
			ok = await method.verify(auth.user, payload, this.confirmContext(req));
		} catch (error) {
			ok = false;
			thrown = error;
			if (!(error instanceof HttpError)) {
				getLogger().error(`[kratosjs] confirm method "${method.name}" verify failed`, { error });
			}
		}
		if (!ok) {
			// Already counted by the reservation
			await this.events.emit('fresh_auth_failed', { ...who, reason: 'verification_failed' });
			if (thrown instanceof HttpError) throw thrown;
			throw new HttpError(401, t('core:auth.verification_failed'), { code: 'verification_failed' });
		}
		await this.factors.succeeded(method.name, auth.userSource, userId);
		const csrfToken = await this.stampFreshAuth(req, reply, method.name);
		await this.events.emit('fresh_auth_passed', who);
		return { status: 'confirmed', method: method.name, csrfToken };
	}

	/**
	 * Record a fresh authentication with `method` on the request's session and give it a new id
	 * (a confirmation is a privilege change). Returns the session's new CSRF token. @internal
	 */
	async stampFreshAuth(req: KratosRequest, reply: KratosReply, method: string): Promise<string> {
		const handle = sessionHandleOf(req);
		if (!handle) throw new HttpError(401, t('core:auth.unauthorized_no_token'), { code: 'missing_credentials' });
		handle.row = {
			...handle.row,
			confirmations: { ...handle.row.confirmations, [method]: this.confirmationTime(handle.row) },
		};
		if (req.auth?.session) req.auth.session.confirmations = { ...handle.row.confirmations };
		const rotated = await this.rotateSession(req, reply);
		if (rotated) return rotated;
		await this.options.store.sessions.update(handle.idHash, { confirmations: handle.row.confirmations });
		this.cache.delete(handle.idHash);
		return this.sessionCsrfToken(handle.guard, handle.raw);
	}

	// ========================================================================
	// Helpers for the sign-in routes (email codes, password reset, OAuth)
	// ========================================================================

	/** What the code routes need. @internal */
	codeRuntime() {
		return {
			keys: this.options.keys,
			store: this.options.store,
			now: this.now,
			events: this.events,
			revokeAll: async (userSource: string, userId: string) => {
				await this.revokeSessions({ users: userSource, id: userId });
			},
		};
	}

	/** The type of this browser's pending sign-in step, for a page that reloaded it. @internal */
	async pendingChallengeType(req: KratosRequest, guardName: string): Promise<string | null> {
		const pending = await this.findPending(req, this.sessionGuard(guardName));
		const list = pending && Array.isArray(pending.row.data.pending) ? (pending.row.data.pending as string[]) : [];
		return list[0] ?? null;
	}

	/** Whether a sign-in of `entity` to `guard` would run a challenge (two-factor). @internal */
	async hasRequiredChallenge(req: KratosRequest, guardName: string, entity: unknown): Promise<boolean> {
		const guard = this.sessionGuard(guardName);
		const source = this.options.users[guard.users];
		const user = await source.serialize(entity);
		const ctx = this.hookContext(req, guard, 'oauth');
		for (const challenge of this.challenges.values()) {
			if (await challenge.isRequired(user, ctx)) return true;
		}
		return false;
	}

	/** The keys (keyed hashes of flow ids). @internal */
	getKeys(): AuthKeys {
		return this.options.keys;
	}

	/** Origins OAuth may redirect to besides same-origin paths. @internal */
	getOAuthRedirectOrigins(): string[] {
		return this.options.oauthRedirectOrigins ?? [];
	}

	/** The admin SPA's path (the default OAuth target). @internal */
	getPanelPath(): string {
		return this.options.getPanelPath?.() ?? '/';
	}

	/** `${basePath}`. @internal */
	getBasePath(): string {
		return this.options.getBasePath();
	}

	/** The serialized user of a raw one of a guard's source. @internal */
	async serializeFor(guardName: string, entity: unknown): Promise<AuthUser> {
		return this.options.users[this.sessionGuard(guardName).users].serialize(entity);
	}

	/** The session of a guard's cookie on this request (no CSRF check, nothing set). @internal */
	async sessionFromCookie(req: KratosRequest, guardName: string): Promise<SessionHandle | null> {
		const result = await this.authenticateSession(req, this.sessionGuard(guardName));
		return typeof result === 'object' ? result.handle : null;
	}

	/** The keyed hashes a raw session cookie value could be stored under. @internal */
	sessionHashesOf(raw: string): string[] {
		return SESSION_ID.test(raw) ? this.options.keys.macs('auth:sessions', raw) : [];
	}

	/** The session cookie value of a guard on this request. @internal */
	sessionCookieValue(req: KratosRequest, guardName: string): string | undefined {
		const guard = this.sessionGuard(guardName);
		return req.cookies[this.cookieName(req, guard.cookieName, guard)];
	}

	// ========================================================================
	// Tokens
	// ========================================================================

	private async createToken(input: CreateTokenInput): Promise<CreatedToken> {
		const reserved = this.oauthServer?.guard.name;
		if (reserved !== undefined && input.guard === reserved) {
			throw new Error(
				`[kratosjs] tokens.create: "${reserved}" is the token guard of auth({ oauthServer }). Its tokens come ` +
					'from a sign-in only: use another token guard for personal access tokens.',
			);
		}
		const tokenGuards = Object.values(this.options.guards).filter(
			(guard): guard is ResolvedTokenGuard => guard.kind === 'token' && guard.name !== reserved,
		);
		const guard = input.guard
			? tokenGuards.find(candidate => candidate.name === input.guard)
			: tokenGuards.length === 1
				? tokenGuards[0]
				: undefined;
		if (!guard) {
			throw new Error(
				input.guard
					? `[kratosjs] tokens.create: "${input.guard}" is not a token guard.`
					: '[kratosjs] tokens.create needs { guard } (the token guard to create the token for).',
			);
		}
		if (typeof input.name !== 'string' || input.name.trim() === '' || input.name.length > 100) {
			throw new BadRequestError(t('core:auth.token_name_required'), { code: 'token_name_required' });
		}
		const source = this.options.users[guard.users];
		const reqAuth = input.req?.auth;
		if (reqAuth?.token?.clientId !== undefined) {
			// A personal token would go on working after the user disconnected the app
			throw new HttpError(403, t('core:auth.fresh_auth_required'), {
				code: 'fresh_auth_required',
				details: { methods: [], reason: 'token' },
			});
		}
		// Minting a credential from a request needs a recent sign-in or confirmation (Gamnoid #8)
		if (input.req) await this.assertFreshAuth(input.req, 'tokens.create');
		if (reqAuth && reqAuth.userSource !== source.name) {
			throw new HttpError(403, t('core:auth.token_wrong_source'), { code: 'token_wrong_source' });
		}
		const userId = input.user ? String(input.user.id) : reqAuth ? String(reqAuth.user.id) : undefined;
		if (userId === undefined) throw new Error('[kratosjs] tokens.create needs { user: { id } } or { req }.');
		const entity = await source.findById(userId);
		if (!entity) throw new BadRequestError(t('core:auth.token_user_missing'), { code: 'token_user_missing' });

		const abilities = [...new Set(input.abilities ?? [])];
		if (abilities.some(ability => typeof ability !== 'string' || ability === '' || ability.length > 100)) {
			throw new BadRequestError(t('core:auth.token_bad_abilities'), { code: 'token_bad_abilities' });
		}
		// A token can only grant what its creator holds
		const limitTo = async (allowed: string[] | '*') => {
			if (allowed === '*' || allowed.includes('*')) return;
			const extra = abilities.filter(ability => !allowed.includes(ability));
			if (extra.length > 0) {
				throw new HttpError(403, t('core:auth.token_abilities_not_held'), {
					code: 'token_abilities_not_held',
					details: { abilities: extra },
				});
			}
		};
		if (reqAuth?.token) await limitTo(reqAuth.token.abilities);
		if (guard.grantable) await limitTo(await guard.grantable(entity));

		const now = this.now();
		let expiresAt: Date | null = null;
		if (input.expiresIn === undefined || input.expiresIn === null) {
			if (!guard.allowNoExpiry) {
				throw new BadRequestError(t('core:auth.token_expiry_required'), { code: 'token_expiry_required' });
			}
		} else {
			const ms = parseDuration(input.expiresIn) * 1000;
			if (ms > guard.maxLifetimeMs) {
				throw new BadRequestError(t('core:auth.token_lifetime_too_long'), { code: 'token_lifetime_too_long' });
			}
			expiresAt = new Date(now + ms);
		}

		const limit = await this.options.store.counters.increment(`token:create:${source.name}:${userId}`, 3_600_000);
		if (limit.count > 10) {
			throw new TooManyRequestsError(t('core:auth.too_many_attempts'), {
				code: 'too_many_attempts',
				retryAfter: (limit.resetAt - Date.now()) / 1000,
			});
		}
		const held = await this.options.store.tokens.countForUser(source.name, userId);
		if (held >= guard.maxPerUser) {
			throw new ConflictError(t('core:auth.too_many_tokens', { max: guard.maxPerUser }), {
				code: 'too_many_tokens',
			});
		}

		const id = base62(20);
		const secret = base62(40);
		const row: StoredToken = {
			id,
			guard: guard.name,
			userSource: source.name,
			userId,
			name: input.name.trim(),
			secretHash: this.options.keys.mac('auth:tokens', secret),
			abilities,
			createdAt: new Date(now),
			lastUsedAt: null,
			expiresAt,
		};
		await this.options.store.tokens.create(row);
		await this.events.emit('token_created', {
			guard: guard.name,
			userSource: source.name,
			userId,
			tokenId: id,
			name: row.name,
			abilities,
		});
		return { plainText: `${guard.prefix}_${id}_${secret}`, id, name: row.name, abilities, expiresAt };
	}

	// ========================================================================
	// Cookies
	// ========================================================================

	private isSecure(req: KratosRequest, guard?: ResolvedSessionGuard): boolean {
		return guard?.secure ?? isSecureRequest(req);
	}

	/** A cookie's name on this request: `__Host-` + name when the cookie is Secure. @internal */
	cookieName(req: KratosRequest, base: string, guard?: ResolvedSessionGuard): string {
		const prefix = guard ? guard.prefix : true;
		return prefix && this.isSecure(req, guard) ? `__Host-${base}` : base;
	}

	/** The session cookie names of a guard, both spellings (for presence checks before the body). @internal */
	sessionCookieNames(guardName: string): string[] {
		const guard = this.options.guards[guardName];
		if (guard?.kind !== 'session') return [];
		return [guard.cookieName, `__Host-${guard.cookieName}`];
	}

	private cookieBase(req: KratosRequest, guard: ResolvedSessionGuard) {
		return {
			httpOnly: true,
			secure: this.isSecure(req, guard),
			sameSite: guard.sameSite,
			path: '/',
			...(guard.domain ? { domain: guard.domain } : {}),
		};
	}

	private setSessionCookie(
		req: KratosRequest,
		reply: KratosReply,
		guard: ResolvedSessionGuard,
		raw: string,
		maxAgeMs: number,
	): void {
		req.cookies[this.cookieName(req, guard.cookieName, guard)] = raw;
		reply.cookie(this.cookieName(req, guard.cookieName, guard), raw, {
			...this.cookieBase(req, guard),
			maxAge: Math.max(1000, maxAgeMs),
		});
	}

	private clearSessionCookie(req: KratosRequest, reply: KratosReply, guard: ResolvedSessionGuard): void {
		const name = this.cookieName(req, guard.cookieName, guard);
		delete req.cookies[name];
		clearedSessions.add(req);
		reply.clearCookie(name, { path: '/', ...(guard.domain ? { domain: guard.domain } : {}) });
	}

	private clearLegacyCookies(req: KratosRequest, reply: KratosReply): void {
		if (!req.cookies) return;
		if (req.cookies[LEGACY_COOKIES[0]] !== undefined) {
			delete req.cookies[LEGACY_COOKIES[0]];
			reply.clearCookie(LEGACY_COOKIES[0], { path: '/' });
		}
		if (req.cookies[LEGACY_COOKIES[1]] !== undefined) {
			delete req.cookies[LEGACY_COOKIES[1]];
			reply.clearCookie(LEGACY_COOKIES[1], { path: `${this.options.getBasePath()}/auth/refresh` });
		}
	}

	// ========================================================================
	// Helpers
	// ========================================================================

	private ref(user: UserRef): { source: string; id: string } {
		const source = user.users ?? (this.options.guards[this.options.panelGuard] as ResolvedGuard | undefined)?.users;
		if (!source || !this.options.users[source]) {
			throw new Error(
				`[kratosjs] No user source "${user.users}" (auth({ users }) has ${Object.keys(this.options.users).join(', ')}).`,
			);
		}
		if (user.id === undefined || user.id === null || String(user.id) === '') {
			throw new Error('[kratosjs] A user reference needs an id.');
		}
		return { source, id: String(user.id) };
	}

	private dropCachedUser(source: string, id: string): void {
		for (const [key, entry] of this.cache) {
			if (entry.userSource === source && entry.userId === id) this.cache.delete(key);
		}
	}

	/** Drop every cached session (tests, or after a bulk change). */
	clearCache(): void {
		this.cache.clear();
	}

	/** @internal: forget users of an entity deleted through its resource. */
	async forgetEntityUsers(entity: unknown, ids: Array<string | number>): Promise<void> {
		for (const source of Object.values(this.options.users)) {
			if (!source.entity || source.entity !== entity) continue;
			for (const id of ids) {
				try {
					await this.forgetUser({ users: source.name, id });
				} catch (error) {
					getLogger().error('[kratosjs] Could not remove the sessions of a deleted user', { error });
				}
			}
		}
	}
}

/**
 * Whether an `Authorization` header carries a bearer token (the token guards' credential).
 * Other schemes (`Basic` from a password-protected proxy) are left to whoever uses them. @internal
 */
export function isBearer(authorization: string): boolean {
	return /^bearer(?:\s|$)/i.test(authorization.trim());
}

function describeConfirmMethod(method: ConfirmMethod): {
	name: string;
	challengeType?: string;
	label?: string;
	redirect?: true;
} {
	return {
		name: method.name,
		...(method.challengeTypes?.[0] ? { challengeType: method.challengeTypes[0] } : {}),
		...(typeof method.label === 'string' ? { label: method.label } : {}),
		...(method.redirect ? { redirect: true as const } : {}),
	};
}

function pendingCookie(guard: ResolvedSessionGuard): string {
	return `${guard.cookieName}_pending`;
}

/** A challenge step's time to answer, 60 s to 1 h (default 5 min). */
function stepMs(challenge: AuthChallengeProvider | undefined): number {
	const seconds = challenge?.ttlSeconds ?? 300;
	return Math.min(3600, Math.max(60, Number.isFinite(seconds) ? seconds : 300)) * 1000;
}

function setAuth(req: KratosRequest, auth: RequestAuth): void {
	req.auth = auth;
	req.authUser = auth.user;
}

const clearedSessions = new WeakSet<KratosRequest>();

/** Whether this request's answer clears a session cookie (no shared cache may keep it). @internal */
export function clearedSession(req: KratosRequest): boolean {
	return clearedSessions.has(req);
}

function setSessionHandle(req: KratosRequest, handle: SessionHandle): void {
	Object.defineProperty(req, SESSION_HANDLE, {
		value: handle,
		configurable: true,
		enumerable: false,
		writable: true,
	});
}

/** The session an auth step found for this request. @internal */
export function sessionHandleOf(req: KratosRequest): SessionHandle | undefined {
	return (req as unknown as Record<symbol, SessionHandle | undefined>)[SESSION_HANDLE];
}
