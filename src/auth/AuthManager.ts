import { ChallengeAttemptLimiter, type ChallengeAttemptLimits } from './ChallengeAttemptLimiter';
import type { HttpMethod, KratosHandler, KratosReply, KratosRequest } from '../http/types';
import { AuthProvider } from './AuthProvider';
import {
	AuthUser,
	AuthTokens,
	JWTConfig,
	AuthButtonConfig,
	AuthHooks,
	AuthHookContext,
	AuthChallengeProvider,
	LoginResult,
	SerializeUser,
	SerializeUserContext,
} from './types';
import { withNormalizedRole } from './normalizeRole';
import {
	generateAccessToken,
	generateRefreshToken,
	verifyAccessToken,
	verifyRefreshToken,
	getTokenExpiration,
	parseDuration,
	generateChallengeToken,
	verifyChallengeToken,
} from './jwt';
import crypto from 'crypto';
import {
	BadRequestError,
	ForbiddenError,
	HttpError,
	TooManyRequestsError,
	UnauthorizedError,
	isHttpError,
} from '../http/HttpError';
import { codeForStatus } from '../http/errorFormat';
import { sendError } from '../http/errors';
import {
	MemoryRateLimitStore,
	resolveLoginAttemptLimits,
	type LoginAttemptLimits,
	type RateLimitStore,
	type ResolvedLoginAttemptLimits,
} from '../http/rateLimit';
import { t } from '../i18n/serverT';
import { isCrossSiteWrite, trustedOriginsOf } from '../http/crossSite';
import { getLogger } from '../http/logger';

/** Options of the AuthManager (set by `panel.auth()`). */
export interface AuthManagerOptions {
	challengeAttempts?: ChallengeAttemptLimits;
	/** Failed password sign-ins allowed per identifier and per IP; `false` turns the limit off. */
	loginAttempts?: LoginAttemptLimits | false;
	/** Where login attempt counts live (default: in this process). */
	rateLimitStore?: RateLimitStore;
	/**
	 * Whether a user may sign in (e.g. `entity => entity.active`). Called with the raw
	 * entity a provider returns, on password and OAuth sign-in.
	 */
	canSignIn?: (entity: any) => boolean | Promise<boolean>;
	/**
	 * Origins an OAuth `redirect_uri` may point to besides this server (e.g. a separate
	 * SPA). Same-origin paths (`/admin`) are always allowed.
	 */
	oauthRedirectOrigins?: string[];
	/** Where OAuth sends the browser when no `redirect_uri` was given (default `/`). */
	defaultRedirect?: string;
	/** Session versions: read and bump a user's version (see `userFields.sessionVersion`). */
	sessionVersion?: {
		get(userId: string): Promise<number | null | undefined>;
		bump(userId: string): Promise<void>;
	};
}

/**
 * Thrown when a login challenge token has had too many wrong answers (HTTP 429,
 * `challenge_locked`): the user signs in again with the password.
 */
export class ChallengeAttemptsExceededError extends Error {
	readonly code = 'challenge_locked';
}

/**
 * Answer a failed auth request. Typed errors (core's own, or an `HttpError` a hook or
 * provider throws, such as `ForbiddenError('Account disabled')`) keep their message and
 * status. Anything else is logged and answered with a generic message, so driver errors,
 * SQL and stack details never reach the client.
 */
export function sendAuthError(
	reply: { status(code: number): { json(body: unknown): unknown }; header?(name: string, value: string): unknown },
	error: unknown,
	status: number,
	fallbackKey: string,
): void {
	let typed: unknown = error;
	if (error instanceof ChallengeAttemptsExceededError) {
		typed = new HttpError(429, error.message, { code: 'challenge_locked' });
	} else if (!isHttpError(error)) {
		getLogger().error('auth request failed', { error });
		typed = new HttpError(status, t(fallbackKey), { code: codeForStatus(status) });
	}
	sendError(reply, typed, undefined, { legacyErrorField: true });
}

/** Answer an auth route's own refusal (status, message and code) in the panel's error shape. */
function authFailure(reply: KratosReply, req: KratosRequest, status: number, message: string, code: string): void {
	sendError(reply, new HttpError(status, message, { code }), req, { legacyErrorField: true });
}

/**
 * AuthManager - Central manager for authentication
 * Handles provider registration, token generation, and auth routes
 */
export class AuthManager {
	private providers: Map<string, AuthProvider> = new Map();
	private jwtConfig: JWTConfig;
	/** Ordered login-flow lifecycle hooks (run for every provider). */
	private hooks: AuthHooks[] = [];
	/** Registered challenge providers, keyed by challenge type. */
	private challenges: Map<string, AuthChallengeProvider> = new Map();
	/** Maps a raw user entity to the public AuthUser. Identity until the panel configures one. */
	private _serializeUser: SerializeUser = user => user as AuthUser;
	/** Context passed to `_serializeUser`. Injected by the panel via `setUserShaping`. */
	private _serializeCtx: SerializeUserContext = {} as SerializeUserContext;
	/** Request-scoped user lookup by id (for /me, /refresh, /challenge). */
	private _getUserById?: (id: string) => Promise<AuthUser | null>;
	/**
	 * Full URL prefix where the auth router is actually mounted (e.g. `/kratosjs/api/auth`).
	 * The panel injects it via {@link getRoutes} so the refresh-token cookie can be scoped to
	 * the real refresh endpoint. A browser only returns a cookie whose `path` prefixes the
	 * request URL, so this MUST match the mount — otherwise the cookie is never sent and every
	 * refresh silently fails. Defaults to `/auth` (unprefixed mount).
	 */
	private authMountPath = '/auth';
	/** Failed-answer counters for login challenges. */
	private challengeLimiter: ChallengeAttemptLimiter;
	private options: AuthManagerOptions;
	private loginLimits: ResolvedLoginAttemptLimits | null;
	private rateLimitStore: RateLimitStore;

	constructor(jwtConfig: JWTConfig, options: AuthManagerOptions = {}) {
		this.jwtConfig = jwtConfig;
		this.options = options;
		this.challengeLimiter = new ChallengeAttemptLimiter(options.challengeAttempts, () => this.rateLimitStore);
		this.loginLimits = options.loginAttempts === false ? null : resolveLoginAttemptLimits(options.loginAttempts);
		this.rateLimitStore = options.rateLimitStore ?? new MemoryRateLimitStore();
		// A lifetime typo fails here, not as a token and a cookie with different lives
		parseDuration(jwtConfig.accessTokenExpiry || '15m');
		parseDuration(jwtConfig.refreshTokenExpiry || '7d');
	}

	/** Share the panel's rate-limit store (`panel.http({ rateLimitStore })`). */
	setRateLimitStore(store: RateLimitStore): void {
		this.rateLimitStore = store;
	}

	/** Set where OAuth redirects by default (the panel's admin path). */
	setDefaultRedirect(path: string): void {
		this.options.defaultRedirect = path;
	}

	/**
	 * Configure how raw user entities become the public `AuthUser`, and how a user is
	 * loaded by id. Called by the panel during `auth()`. `serializeUser` is the single
	 * source of truth for the shape returned to the client across every provider and
	 * endpoint.
	 */
	setUserShaping(config: {
		serializeUser?: SerializeUser;
		serializeCtx?: SerializeUserContext;
		getUserById?: (id: string) => Promise<AuthUser | null>;
	}): void {
		if (config.serializeUser) this._serializeUser = config.serializeUser;
		if (config.serializeCtx) this._serializeCtx = config.serializeCtx;
		if (config.getUserById) this._getUserById = config.getUserById;
	}

	/** Shape a raw user entity into the public AuthUser, normalizing a role to its id if present. */
	private async serialize(entity: any): Promise<AuthUser> {
		const user = await this._serializeUser(entity, this._serializeCtx);
		return withNormalizedRole(user);
	}

	// ============================================================================
	// Extension registries (login-flow hooks + challenge protocol)
	// ============================================================================

	/**
	 * Register ordered lifecycle hooks around the login flow. Hooks run for every
	 * provider in registration order.
	 */
	registerHook(hooks: AuthHooks): void {
		this.hooks.push(hooks);
	}

	/**
	 * Register a challenge provider (high-level "interrupt with a verification step").
	 * Later registrations of the same `type` win.
	 */
	registerChallenge(challenge: AuthChallengeProvider): void {
		this.challenges.set(challenge.type, challenge);
	}

	/** Run a single lifecycle hook across all registrations, in order, awaiting each. */
	private async runHook(name: keyof AuthHooks, ...args: any[]): Promise<void> {
		for (const hook of this.hooks) {
			const fn = hook[name] as ((...a: any[]) => void | Promise<void>) | undefined;
			if (typeof fn === 'function') {
				await fn(...args);
			}
		}
	}

	private setAuthCookies(reply: KratosReply, tokens: AuthTokens): void {
		const override = this.jwtConfig.cookie ?? {};
		const base: any = {
			httpOnly: override.httpOnly ?? true,
			secure: override.secure ?? process.env.NODE_ENV === 'production',
			sameSite: override.sameSite ?? 'lax',
			path: '/',
		};
		if (override.domain) base.domain = override.domain;

		const accessMaxAge = getTokenExpiration(this.jwtConfig.accessTokenExpiry || '15m') * 1000;
		const refreshMaxAge = getTokenExpiration(this.jwtConfig.refreshTokenExpiry || '7d') * 1000;

		reply.cookie('kratosjs_access_token', tokens.accessToken, { ...base, maxAge: accessMaxAge });
		reply.cookie('kratosjs_refresh_token', tokens.refreshToken, {
			...base,
			maxAge: refreshMaxAge,
			path: this.refreshCookiePath,
		});
	}

	private clearAuthCookies(reply: KratosReply): void {
		const domain = this.jwtConfig.cookie?.domain;
		reply.clearCookie('kratosjs_access_token', { path: '/', domain });
		reply.clearCookie('kratosjs_refresh_token', { path: this.refreshCookiePath, domain });
	}

	/**
	 * Path the refresh-token cookie is scoped to — the actual mounted refresh endpoint
	 * (`{authMountPath}/refresh`, e.g. `/kratosjs/api/auth/refresh`). Must equal the URL the
	 * client POSTs to, or the browser withholds the cookie and refresh always fails.
	 */
	private get refreshCookiePath(): string {
		return `${this.authMountPath}/refresh`;
	}

	/**
	 * Register an authentication provider
	 */
	registerProvider(provider: AuthProvider): void {
		this.providers.set(provider.getName(), provider);
	}

	/**
	 * Get a provider by name
	 */
	getProvider(name: string): AuthProvider | undefined {
		return this.providers.get(name);
	}

	/**
	 * Get all registered providers
	 */
	getAllProviders(): AuthProvider[] {
		return Array.from(this.providers.values());
	}

	/**
	 * Get button configurations for all providers (for frontend)
	 */
	getProviderButtons(): AuthButtonConfig[] {
		return this.getAllProviders().map(provider => provider.getButtonConfig());
	}

	/**
	 * Login with a provider
	 */
	async login(providerName: string, credentials: any): Promise<AuthTokens> {
		const provider = this.providers.get(providerName);
		if (!provider) {
			throw new BadRequestError(t('core:auth.provider_not_found', { provider: providerName }));
		}

		const entity = await provider.authenticate(credentials);
		if (!entity) {
			throw new UnauthorizedError(t('core:auth.invalid_credentials'));
		}

		return this.generateTokens(await this.serialize(entity));
	}

	// ============================================================================
	// Login pipeline (hooks + challenge protocol) — returns LoginResult, no `res`
	// ============================================================================

	/**
	 * Authenticate credentials and shape the raw entity the provider returned into a
	 * canonical AuthUser via `serializeUser` (which also normalizes the role to its id).
	 */
	private async resolveUser(providerName: string, credentials: any, ctx?: AuthHookContext): Promise<AuthUser> {
		const provider = this.providers.get(providerName);
		if (!provider) {
			throw new BadRequestError(t('core:auth.provider_not_found', { provider: providerName }));
		}

		// Attempt limits, per identifier and per client IP. The attempt is counted before
		// the password check, so parallel requests can't all be checked; a success takes
		// its count back.
		const keys = this.loginKeys(credentials, ctx);
		await this.reserveLoginAttempt(keys);

		const entity = await provider.authenticate(credentials);
		if (!entity) {
			throw new UnauthorizedError(t('core:auth.invalid_credentials'));
		}
		await this.releaseLoginAttempt(keys);

		await this.assertCanSignIn(entity);
		return this.serialize(entity);
	}

	/** Refuse a user the app's `canSignIn` turns away (e.g. a deactivated account). */
	private async assertCanSignIn(entity: any): Promise<void> {
		if (this.options.canSignIn && !(await this.options.canSignIn(entity))) {
			throw new ForbiddenError(t('core:auth.account_disabled'), { code: 'account_disabled' });
		}
	}

	/** The rate-limit keys of a sign-in: the identifier (email/username) and the client IP. */
	private loginKeys(credentials: any, ctx?: AuthHookContext): { identifier?: string; ip?: string } {
		if (!this.loginLimits) return {};
		const raw = credentials?.email ?? credentials?.username ?? credentials?.identifier;
		const identifier =
			typeof raw === 'string' && raw.trim() !== ''
				? `login:id:${crypto.createHash('sha256').update(raw.trim().toLowerCase()).digest('base64url')}`
				: undefined;
		const ipValue = ctx?.req?.ip;
		const ip = ipValue ? `login:ip:${ipValue}` : undefined;
		return { identifier, ip };
	}

	/** Count a sign-in attempt; 429 once a key is over its limit (this attempt included). */
	private async reserveLoginAttempt(keys: { identifier?: string; ip?: string }): Promise<void> {
		if (!this.loginLimits) return;
		const now = Date.now();
		for (const [key, max] of [
			[keys.identifier, this.loginLimits.perIdentifier],
			[keys.ip, this.loginLimits.perIp],
		] as const) {
			if (!key) continue;
			const entry = await this.rateLimitStore.increment(key, this.loginLimits.windowMs);
			if (entry.count > max) {
				throw new TooManyRequestsError(t('core:auth.too_many_attempts'), {
					code: 'too_many_attempts',
					retryAfter: (entry.resetAt - now) / 1000,
				});
			}
		}
	}

	/** A sign-in succeeded: clear its identifier's count and take back its IP hit. */
	private async releaseLoginAttempt(keys: { identifier?: string; ip?: string }): Promise<void> {
		if (!this.loginLimits) return;
		if (keys.identifier) await this.rateLimitStore.reset(keys.identifier);
		if (keys.ip) await this.rateLimitStore.decrement?.(keys.ip);
	}

	/**
	 * Full login attempt: run lifecycle hooks, authenticate, then either issue tokens
	 * or return a pending challenge. Provider-agnostic — challenges live above adapters.
	 */
	async attemptLogin(providerName: string, credentials: any, ctx: AuthHookContext): Promise<LoginResult> {
		await this.runHook('beforeAuthenticate', ctx);
		const user = await this.resolveUser(providerName, credentials, ctx);
		await this.runHook('afterAuthenticate', user, ctx);
		return this.resolveOrIssue(user, ctx);
	}

	/** Decide whether any challenge is required; if so pause and return the first one. */
	private async resolveOrIssue(user: AuthUser, ctx: AuthHookContext): Promise<LoginResult> {
		const pending: string[] = [];
		for (const challenge of this.challenges.values()) {
			if (await challenge.isRequired(user, ctx)) {
				pending.push(challenge.type);
			}
		}

		if (pending.length === 0) {
			return this.issueTokens(user, ctx);
		}

		const first = this.challenges.get(pending[0])!;
		const challengeToken = generateChallengeToken(
			{ userId: user.id, provider: ctx.provider, pending },
			this.jwtConfig,
			first.ttlSeconds,
		);
		return {
			status: 'challenge',
			challenge: {
				type: pending[0],
				challengeToken,
				data: await first.getChallengeData?.(user, ctx),
			},
		};
	}

	/**
	 * Verify the user's response to the active challenge. On success, either issue tokens
	 * (no challenges left) or return the next pending challenge.
	 */
	async verifyChallenge(
		challengeToken: string,
		type: string,
		payload: unknown,
		ctx: AuthHookContext,
		getUserById: (id: string) => Promise<AuthUser | null>,
	): Promise<LoginResult> {
		const decoded = verifyChallengeToken(challengeToken, this.jwtConfig.secret);
		if (!decoded || decoded.pending[0] !== type) {
			throw new UnauthorizedError(t('core:auth.challenge_expired'), { code: 'challenge_expired' });
		}

		// Attempt limits: a known password must not make a short code brute-forceable. The
		// answer is counted before it is checked (parallel requests can't slip past the
		// limit), and a token answered correctly can't be used again.
		const userKey = `${decoded.userId}:${type}`;
		const ttlMs = Math.max(0, (decoded.exp ?? 0) * 1000 - Date.now()) || 5 * 60 * 1000;
		const reservation = await this.challengeLimiter.reserve(challengeToken, userKey, ttlMs);
		if (!reservation.allowed) {
			if (reservation.reason === 'user') {
				// Signing in again won't help: say how long to wait
				const retryAfter = Math.ceil(reservation.retryAfterMs / 1000);
				throw new TooManyRequestsError(
					t('core:auth.challenge_wait', { minutes: Math.max(1, Math.ceil(retryAfter / 60)) }),
					{ code: 'too_many_attempts', retryAfter },
				);
			}
			throw new ChallengeAttemptsExceededError(t('core:auth.challenge_locked'));
		}

		const rawUser = await getUserById(decoded.userId);
		const challenge = this.challenges.get(type);
		if (!rawUser || !challenge) {
			throw new UnauthorizedError(t('core:auth.challenge_expired'), { code: 'challenge_expired' });
		}

		const user: AuthUser = withNormalizedRole(rawUser);
		const ok = await challenge.verify(user, payload, ctx);
		if (!ok) {
			throw new UnauthorizedError(t('core:auth.verification_failed'));
		}
		if (!(await this.challengeLimiter.recordSuccess(challengeToken, userKey, ttlMs))) {
			// Another request answered this token first (two right answers at once)
			throw new ChallengeAttemptsExceededError(t('core:auth.challenge_locked'));
		}

		const remaining = decoded.pending.slice(1);
		if (remaining.length === 0) {
			return this.issueTokens(user, ctx);
		}

		const next = this.challenges.get(remaining[0])!;
		const nextToken = generateChallengeToken(
			{ userId: user.id, provider: decoded.provider, pending: remaining },
			this.jwtConfig,
			next.ttlSeconds,
		);
		return {
			status: 'challenge',
			challenge: {
				type: remaining[0],
				challengeToken: nextToken,
				data: await next.getChallengeData?.(user, ctx),
			},
		};
	}

	/** Run the issue-tokens hooks and produce an `authenticated` result. */
	private async issueTokens(user: AuthUser, ctx: AuthHookContext): Promise<LoginResult> {
		await this.runHook('beforeIssueTokens', user, ctx);
		const tokens = this.generateTokens(user, await this.sessionClaims(user.id));
		await this.runHook('afterIssueTokens', user, tokens, ctx);
		await this.runHook('onLoginSuccess', user, ctx);
		return { status: 'authenticated', user, tokens };
	}

	/**
	 * Generate access and refresh tokens for a user
	 */
	generateTokens(user: AuthUser, claims: { sv?: number } = {}): AuthTokens {
		const accessToken = generateAccessToken(user, this.jwtConfig, claims);
		const refreshToken = generateRefreshToken(user, this.jwtConfig, claims);
		const expiresIn = getTokenExpiration(this.jwtConfig.accessTokenExpiry || '15m');

		return {
			accessToken,
			refreshToken,
			expiresIn,
		};
	}

	/**
	 * Get current user from access token
	 */
	async getCurrentUser(accessToken: string): Promise<AuthUser | null> {
		return verifyAccessToken(accessToken, this.jwtConfig.secret);
	}

	/**
	 * Refresh access token using refresh token
	 */
	async refresh(
		refreshToken: string,
		getUserById: (id: string) => Promise<AuthUser | null>,
	): Promise<AuthTokens | null> {
		const decoded = verifyRefreshToken(refreshToken, this.jwtConfig.secret);
		if (!decoded) {
			return null;
		}

		// A session version bumped since (logout everywhere, password change) ends this token
		const claims = await this.sessionClaims(decoded.userId);
		if (claims.sv !== undefined && decoded.sv !== claims.sv) {
			return null;
		}

		const user = await getUserById(decoded.userId);
		if (!user) {
			return null;
		}

		return this.generateTokens(user, claims);
	}

	/** The `sv` claim for a user when the app keeps session versions. */
	private async sessionClaims(userId: string): Promise<{ sv?: number }> {
		if (!this.options.sessionVersion || userId === undefined || userId === null) return {};
		const version = await this.options.sessionVersion.get(String(userId));
		return typeof version === 'number' ? { sv: version } : { sv: 0 };
	}

	/**
	 * End every session of a user: bumps the user's session version, so refresh tokens
	 * issued before stop working (access tokens end at their expiry). Needs
	 * `userFields.sessionVersion` (or a custom `sessionVersion` option).
	 */
	async revokeSessions(userId: string): Promise<void> {
		if (!this.options.sessionVersion) {
			throw new Error(
				'[kratosjs] revokeSessions needs a session version: set auth({ userFields: { sessionVersion: "tokenVersion" } })',
			);
		}
		await this.options.sessionVersion.bump(String(userId));
	}

	/**
	 * Sign this browser in again with fresh tokens (cookies set on `reply`), carrying the
	 * user's current session version. Call it after {@link revokeSessions} in a request of
	 * the user themself (a password change), so the other sessions end and this one stays.
	 */
	async renewSession(reply: KratosReply, user: AuthUser): Promise<AuthTokens> {
		const tokens = this.generateTokens(user, await this.sessionClaims(String(user.id)));
		this.setAuthCookies(reply, tokens);
		return tokens;
	}

	/** Whether this panel keeps session versions (sessions can be revoked). */
	hasSessionVersions(): boolean {
		return !!this.options.sessionVersion;
	}

	/**
	 * Where an OAuth flow may send the browser back to: a same-origin path, a URL on the
	 * request's own origin, or a URL on an origin in `oauthRedirectOrigins`. Anything else
	 * is refused (open redirect).
	 */
	private safeRedirect(value: unknown, req?: KratosRequest): string | null {
		if (typeof value !== 'string' || value === '') return null;
		// A same-site path: one leading slash (not `//host` or `/\\host`), no control characters
		const isPath = value.startsWith('/') && value[1] !== '/' && value[1] !== '\\';
		if (isPath && ![...value].some(ch => ch.charCodeAt(0) < 0x20)) return value;
		try {
			const url = new URL(value);
			// The request's own origin (protocol and host honour forwarded headers only
			// from a trusted proxy)
			const own = req?.host ? `${req.protocol}://${req.host}` : undefined;
			if (
				(url.protocol === 'https:' || url.protocol === 'http:') &&
				(url.origin === own || this.options.oauthRedirectOrigins?.includes(url.origin))
			) {
				return url.toString();
			}
		} catch {
			// not a URL
		}
		return null;
	}

	/**
	 * Extract token from request (header or cookie)
	 */
	private extractToken(req: KratosRequest): string | null {
		// Try Authorization header first
		const authHeader = req.header('authorization');
		if (authHeader && authHeader.startsWith('Bearer ')) {
			return authHeader.substring(7);
		}

		// Try cookie
		if (req.cookies['kratosjs_access_token']) {
			return req.cookies['kratosjs_access_token'];
		}

		return null;
	}

	/**
	 * Send a LoginResult to the client. Cookies are set ONLY for the `authenticated`
	 * branch; a pending `challenge` sets no auth cookies and echoes the challenge back.
	 */
	private respondWithResult(reply: KratosReply, result: LoginResult): void {
		if (result.status === 'authenticated') {
			this.setAuthCookies(reply, result.tokens);
			reply.json({
				status: 'authenticated',
				user: result.user,
				tokens: { expiresIn: result.tokens.expiresIn },
			});
			return;
		}

		// challenge: no cookies, return the continuation token + non-secret data
		reply.json(result);
	}

	/**
	 * Get the auth route definitions (framework-neutral, relative paths).
	 * The panel prefixes them with `${basePath}/auth` and composes each handler
	 * into the shared pipeline (ORM + locale context — auth routes require no auth).
	 *
	 * @param getUserById - request-scoped user lookup (for /me, /refresh, /challenge)
	 * @param getEm - request-scoped EntityManager accessor (passed to auth hooks/challenges)
	 * @param basePath - URL prefix the routes are mounted under (the panel's base path, e.g.
	 *   `/kratosjs/api`). Used to scope the refresh-token cookie to the real refresh endpoint.
	 */
	getRouteDefinitions(
		getUserById?: (id: string) => Promise<AuthUser | null>,
		getEm?: () => any,
		basePath = '',
	): Array<{ method: HttpMethod; path: string; handler: KratosHandler }> {
		// Routes are mounted at `${basePath}/auth`; record the full prefix so the
		// refresh-token cookie's path matches the endpoint the client actually calls.
		this.authMountPath = `${basePath}/auth`;

		// Store getUserById for use in route handlers
		const _getUserById = getUserById || this._getUserById;
		const _getEm = getEm || (() => undefined);

		const routes: Array<{ method: HttpMethod; path: string; handler: KratosHandler }> = [];

		// GET /auth/providers - List available providers
		routes.push({
			method: 'GET',
			path: '/providers',
			handler: (_req, reply) => {
				try {
					const providers = this.getProviderButtons();
					reply.json({ providers });
				} catch (error: any) {
					sendAuthError(reply, error, 500, 'core:auth.request_failed');
				}
			},
		});

		// POST /auth/login - Login with provider (may return a pending challenge)
		routes.push({
			method: 'POST',
			path: '/login',
			handler: async (req, reply) => {
				const body = req.body && typeof req.body === 'object' ? req.body : {};
				const { provider, ...credentials } = body as Record<string, any>;
				const ctx: AuthHookContext = { provider, req, credentials, getEm: _getEm };
				try {
					if (!provider) {
						authFailure(reply, req, 400, t('core:auth.provider_required'), 'provider_required');
						return;
					}

					const result = await this.attemptLogin(provider, credentials, ctx);
					this.respondWithResult(reply, result);
				} catch (error: any) {
					await this.runHook('onLoginFailure', error, ctx);
					sendAuthError(reply, error, 401, 'core:auth.login_failed');
				}
			},
		});

		// POST /auth/challenge - Respond to a pending login challenge (e.g. a one-time code)
		routes.push({
			method: 'POST',
			path: '/challenge',
			handler: async (req, reply) => {
				const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, any>) : {};
				const { challengeToken, type, payload } = body;
				// Derive provider from the (verified) challenge token for the hook context.
				const decoded =
					typeof challengeToken === 'string'
						? verifyChallengeToken(challengeToken, this.jwtConfig.secret)
						: null;
				const ctx: AuthHookContext = {
					provider: decoded?.provider ?? 'unknown',
					req,
					getEm: _getEm,
				};
				try {
					if (typeof challengeToken !== 'string' || typeof type !== 'string' || !challengeToken || !type) {
						authFailure(
							reply,
							req,
							400,
							t('core:auth.challenge_fields_required'),
							'challenge_fields_required',
						);
						return;
					}
					if (!_getUserById) {
						authFailure(
							reply,
							req,
							500,
							t('core:auth.user_lookup_not_configured'),
							'user_lookup_not_configured',
						);
						return;
					}

					const result = await this.verifyChallenge(challengeToken, type, payload, ctx, _getUserById);
					this.respondWithResult(reply, result);
				} catch (error: any) {
					await this.runHook('onLoginFailure', error, ctx);
					sendAuthError(reply, error, 401, 'core:auth.verification_failed');
				}
			},
		});

		// GET /auth/me - Get current user
		routes.push({
			method: 'GET',
			path: '/me',
			handler: async (req, reply) => {
				try {
					const token = this.extractToken(req);
					if (!token) {
						authFailure(reply, req, 401, t('core:auth.no_token'), 'no_token');
						return;
					}

					// Decode token to get user ID
					const tokenUser = await this.getCurrentUser(token);
					if (!tokenUser) {
						authFailure(reply, req, 401, t('core:auth.invalid_token'), 'invalid_token');
						return;
					}

					// If getUserById is provided, fetch full user data (including resolved media URLs)
					// Otherwise, return the user from token
					let user = tokenUser;
					if (_getUserById) {
						const fullUser = await _getUserById(tokenUser.id);
						if (!fullUser) {
							// The user is gone or may no longer sign in: the token alone is not enough
							authFailure(reply, req, 401, t('core:auth.invalid_token'), 'invalid_token');
							return;
						}
						// `role` (if any) may be a relation reference/entity; expose its id consistently.
						user = withNormalizedRole(fullUser);
					}

					reply.json({ user });
				} catch (error: any) {
					sendAuthError(reply, error, 401, 'core:auth.request_failed');
				}
			},
		});

		// POST /auth/refresh - Refresh access token
		routes.push({
			method: 'POST',
			path: '/refresh',
			handler: async (req, reply) => {
				try {
					if (!getUserById) {
						authFailure(
							reply,
							req,
							500,
							t('core:auth.user_lookup_not_configured'),
							'user_lookup_not_configured',
						);
						return;
					}

					const bodyToken = (req.body as any)?.refreshToken;
					// The cookie is not used on a write another site made the browser send
					if (typeof bodyToken !== 'string' && isCrossSiteWrite(req, trustedOriginsOf(req))) {
						authFailure(reply, req, 403, t('core:auth.cross_site_request'), 'cross_site_request');
						return;
					}
					const refreshToken =
						(typeof bodyToken === 'string' ? bodyToken : undefined) ||
						req.cookies['kratosjs_refresh_token'];
					if (!refreshToken) {
						authFailure(reply, req, 400, t('core:auth.refresh_token_required'), 'refresh_token_required');
						return;
					}

					const tokens = await this.refresh(refreshToken, getUserById);
					if (!tokens) {
						authFailure(reply, req, 401, t('core:auth.invalid_refresh_token'), 'invalid_refresh_token');
						return;
					}

					this.setAuthCookies(reply, tokens);

					reply.json({ tokens: { expiresIn: tokens.expiresIn } });
				} catch (error: any) {
					sendAuthError(reply, error, 401, 'core:auth.invalid_refresh_token');
				}
			},
		});

		// POST /auth/logout - Logout (clear tokens)
		routes.push({
			method: 'POST',
			path: '/logout',
			handler: async (req, reply) => {
				const ctx: AuthHookContext = { provider: 'unknown', req, getEm: _getEm };
				if (!req.header('authorization') && isCrossSiteWrite(req, trustedOriginsOf(req))) {
					authFailure(reply, req, 403, t('core:auth.cross_site_request'), 'cross_site_request');
					return;
				}
				await this.runHook('beforeLogout', ctx);
				// `{ everywhere: true }` ends every session of the user (needs session versions)
				if ((req.body as any)?.everywhere === true && this.options.sessionVersion) {
					const token = this.extractToken(req);
					const current = token ? await this.getCurrentUser(token) : null;
					if (current?.id !== undefined) await this.revokeSessions(String(current.id));
				}
				this.clearAuthCookies(reply);
				await this.runHook('afterLogout', ctx);
				reply.json({ message: t('core:auth.logged_out') });
			},
		});

		// GET /auth/oauth/:provider - Initiate OAuth flow
		routes.push({
			method: 'GET',
			path: '/oauth/:provider',
			handler: (req, reply) => {
				try {
					const provider = req.params.provider;
					const authProvider = this.getProvider(provider);

					if (!authProvider) {
						authFailure(
							reply,
							req,
							404,
							t('core:auth.provider_not_found', { provider }),
							'provider_not_found',
						);
						return;
					}

					if (!authProvider.getAuthorizationUrl) {
						authFailure(
							reply,
							req,
							400,
							t('core:auth.provider_no_oauth', { provider }),
							'provider_no_oauth',
						);
						return;
					}

					// Generate state for CSRF protection
					const state = crypto.randomBytes(32).toString('hex');

					// redirect_uri: where to send the browser back to (a same-origin path, or an
					// allowed origin); anything else is refused (open redirect)
					const requested = req.query.redirect_uri;
					const redirectUri = requested ? this.safeRedirect(requested, req) : null;
					if (requested && !redirectUri) {
						authFailure(reply, req, 400, t('core:auth.invalid_redirect'), 'invalid_redirect');
						return;
					}

					// Store state and redirect_uri in cookie for verification
					reply.cookie(`oauth_state_${provider}`, state, {
						httpOnly: true,
						secure: process.env.NODE_ENV === 'production',
						sameSite: 'lax',
						maxAge: 600000, // 10 minutes
						path: '/', // Ensure cookie is accessible from all paths
					});

					// Store redirect_uri in cookie if provided
					if (redirectUri) {
						reply.cookie(`oauth_redirect_uri_${provider}`, redirectUri, {
							httpOnly: true,
							secure: process.env.NODE_ENV === 'production',
							sameSite: 'lax',
							maxAge: 600000, // 10 minutes
							path: '/',
						});
					}

					const authorizationUrl = authProvider.getAuthorizationUrl(state);

					reply.redirect(authorizationUrl);
				} catch (error: any) {
					sendAuthError(reply, error, 500, 'core:auth.oauth_failed');
				}
			},
		});

		// GET /auth/oauth/:provider/callback - Handle OAuth callback
		routes.push({
			method: 'GET',
			path: '/oauth/:provider/callback',
			handler: async (req, reply) => {
				try {
					const provider = req.params.provider;
					const { code, state } = req.query;

					if (!code || !state) {
						authFailure(reply, req, 400, t('core:auth.missing_oauth_params'), 'missing_oauth_params');
						return;
					}

					const authProvider = this.getProvider(provider);
					if (!authProvider) {
						authFailure(
							reply,
							req,
							404,
							t('core:auth.provider_not_found', { provider }),
							'provider_not_found',
						);
						return;
					}

					if (!authProvider.handleCallback) {
						authFailure(
							reply,
							req,
							400,
							t('core:auth.provider_no_oauth_callback', { provider }),
							'provider_no_oauth_callback',
						);
						return;
					}

					// Verify state from cookie
					const storedState = req.cookies[`oauth_state_${provider}`];
					if (!storedState || storedState !== state) {
						authFailure(reply, req, 400, t('core:auth.invalid_state'), 'invalid_state');
						return;
					}

					// Clear state cookie (use same options as when setting)
					reply.clearCookie(`oauth_state_${provider}`, {
						path: '/',
					});

					// Get redirect_uri from cookie (frontend URL to redirect back to)
					const redirectUri = req.cookies[`oauth_redirect_uri_${provider}`] || null;

					// Clear redirect_uri cookie
					if (redirectUri) {
						reply.clearCookie(`oauth_redirect_uri_${provider}`, {
							path: '/',
						});
					}

					// The same pipeline as a password sign-in: beforeAuthenticate, the provider,
					// canSignIn, afterAuthenticate, then challenges (two-factor) or tokens.
					const ctx: AuthHookContext = { provider, req, getEm: _getEm };
					const finalRedirectUri = this.safeRedirect(redirectUri, req) ?? this.options.defaultRedirect ?? '/';
					let result: LoginResult;
					try {
						await this.runHook('beforeAuthenticate', ctx);
						const entity = await authProvider.handleCallback(code as string, state as string);
						if (!entity) {
							throw new UnauthorizedError(t('core:auth.oauth_failed'));
						}
						await this.assertCanSignIn(entity);
						const user = await this.serialize(entity);
						await this.runHook('afterAuthenticate', user, ctx);
						result = await this.resolveOrIssue(user, ctx);
					} catch (error) {
						await this.runHook('onLoginFailure', error, ctx);
						throw error;
					}

					if (result.status === 'challenge') {
						// No session yet: the login page continues with the challenge, passed in
						// the URL fragment (never sent to a server or logged)
						const fragment = encodeURIComponent(JSON.stringify(result.challenge));
						reply.redirect(`${finalRedirectUri.split('#')[0]}#kratos_challenge=${fragment}`);
						return;
					}

					this.setAuthCookies(reply, result.tokens);
					// Redirect to frontend — cookies carry the session, no tokens in URL
					reply.redirect(finalRedirectUri);
				} catch (error: any) {
					sendAuthError(reply, error, 500, 'core:auth.oauth_failed');
				}
			},
		});

		return routes;
	}
}
