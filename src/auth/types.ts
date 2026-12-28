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
	_auth?: {
		provider: string;
		providerId?: string;
		[key: string]: any;
	};
	/** Additional custom fields */
	[key: string]: any;
}

/**
 * Maps the conventional user fields the default email/credential flow reads to the
 * actual property names on your user entity. Every field is optional; unset fields
 * fall back to the convention shown.
 */
export interface UserFieldMap {
	/** Email / login field. Default: `email`. */
	email?: string;
	/** Hashed password field. Default: `password`. */
	password?: string;
	/** First name field (used to build the display name). Default: `firstname`. */
	firstname?: string;
	/** Last name field (used to build the display name). Default: `lastname`. */
	lastname?: string;
	/** Avatar / profile image field (a media value). Default: `profileMediaImage`. */
	image?: string;
	/** Role field (relation or scalar). Default: `role`. */
	role?: string;
	/**
	 * @deprecated 4.x only: `auth()` throws when it is set. Sessions live in the auth store and
	 * `panel.auth().revokeSessions(...)` deletes them; drop the column when you are ready.
	 */
	sessionVersion?: string;
}

/** Resolved field map with every key present (defaults applied). */
export type ResolvedUserFieldMap = Required<Omit<UserFieldMap, 'sessionVersion'>>;

/**
 * Context handed to a `serializeUser` mapper: everything it needs to turn a raw
 * user entity into the public {@link AuthUser}. The same context is used for the
 * sign-in, and for every request (the user is loaded and serialized per request).
 */
export interface SerializeUserContext {
	/** Resolved field-name map (email/password/firstname/lastname/image/role). */
	fields: ResolvedUserFieldMap;
	/** Resolve a stored media value (e.g. the avatar field) to a URL. */
	resolveMediaUrl: (value: any) => Promise<string | undefined>;
	/** Request-scoped EntityManager accessor. */
	getEm: () => any;
}

/**
 * Turns a raw user entity (the DB row a provider authenticated, or a row loaded by
 * id) into the public {@link AuthUser} returned to the client. Configure it once on
 * `panel.auth({ serializeUser })` to shape the user for every provider and every
 * endpoint — adding a column is a one-line change here, not per provider.
 */
export type SerializeUser = (user: any, ctx: SerializeUserContext) => AuthUser | Promise<AuthUser>;

/**
 * Additive counterpart to {@link SerializeUser}: return extra fields to **merge over** the
 * base serialized user, instead of rewriting the whole mapping. Configure it once on
 * `panel.auth({ extendUser })` to expose a couple of extra columns without copying the
 * default shape. Runs after the base serializer (default or a custom `serializeUser`) and
 * can override its keys. The returned fields are sent to the client (`/auth/me`, views'
 * `auth.user`), so keep them non-secret.
 */
export type ExtendUser = (user: any, ctx: SerializeUserContext) => Record<string, any> | Promise<Record<string, any>>;

/**
 * Context passed to every auth hook and challenge callback. Lives at the AuthManager
 * level, so it is provider-agnostic — the same hooks run for email, OAuth, or any custom
 * provider.
 */
export interface AuthHookContext {
	/** The sign-in method that authenticated (or attempted to): `'password'`, ... */
	provider: string;
	/** The guard being signed into (`'admin'` for the admin panel). */
	guard?: string;
	/** The guard's user source. */
	userSource?: string;
	/**
	 * Framework-neutral request (ip, headers, body, cookies) — for rate-limit / audit /
	 * captcha. The framework-native request is available as `req.raw`.
	 */
	req: import('../http/types').KratosRequest;
	/** Login credentials. Only populated for `beforeAuthenticate`. */
	credentials?: any;
	/** Request-scoped EntityManager accessor. */
	getEm: () => any;
}

/**
 * Ordered lifecycle hooks around the login flow. All optional and all async-capable.
 * Hooks run for every provider because they are registered on the AuthManager, not on
 * any individual adapter. Throwing from `beforeAuthenticate` rejects the login.
 */
export interface AuthHooks {
	/** Optional name (for debugging / ordering insight). */
	name?: string;
	/** Before credentials are checked. May throw to reject (e.g. rate limit, captcha). */
	beforeAuthenticate?(ctx: AuthHookContext): void | Promise<void>;
	/** After credentials verified, before challenge resolution. May mutate the user. */
	afterAuthenticate?(user: AuthUser, ctx: AuthHookContext): void | Promise<void>;
	/** After all challenges pass, before the session is created. */
	beforeIssueTokens?(user: AuthUser, ctx: AuthHookContext): void | Promise<void>;
	/** After the session is created (before the answer is sent). */
	afterIssueTokens?(user: AuthUser, session: SignInSessionInfo, ctx: AuthHookContext): void | Promise<void>;
	/** Login fully succeeded (session created). */
	onLoginSuccess?(user: AuthUser, ctx: AuthHookContext): void | Promise<void>;
	/** Login failed at any point. */
	onLoginFailure?(error: Error, ctx: AuthHookContext): void | Promise<void>;
	/** Before the session is deleted and its cookie cleared. */
	beforeLogout?(ctx: AuthHookContext): void | Promise<void>;
	/** After the session is deleted and its cookie cleared. */
	afterLogout?(ctx: AuthHookContext): void | Promise<void>;
}

/**
 * High-level "interrupt the login with a verification step" provider, built on top of the
 * hook + challenge engine. A plugin registers one of these (via
 * `panel.registerAuthChallenge`) to add a verification step without touching any AuthProvider.
 */
/**
 * A challenge answer with what it proved. A passed step of a confirm method's factor (the
 * method whose `challengeTypes` include the step's type) stamps that method as freshly
 * confirmed on the new session; `confirms` changes that: a name stamps that name instead
 * (`'recovery'`: a recovery code signs the user in but is not a fresh `totp`), `false` stamps
 * nothing. A verdict only narrows what the step proves: the name of another registered confirm
 * method (`'password'`, `'emailCode'`) is not stamped.
 */
export interface ChallengeVerdict {
	passed: boolean;
	confirms?: string | false;
}

export interface AuthChallengeProvider {
	/** Unique challenge type identifier, e.g. 'email-code'. */
	type: string;
	/** Whether this challenge must be satisfied for the given user. */
	isRequired(user: AuthUser, ctx: AuthHookContext): boolean | Promise<boolean>;
	/**
	 * Verify the user's response to the challenge. Return true to pass, or a
	 * {@link ChallengeVerdict} to say what the answer proved (a recovery code is not a TOTP code).
	 */
	verify(
		user: AuthUser,
		payload: unknown,
		ctx: AuthHookContext,
	): boolean | ChallengeVerdict | Promise<boolean | ChallengeVerdict>;
	/** Optional non-secret data sent to the client with the challenge. Never secrets. */
	getChallengeData?(user: AuthUser, ctx: AuthHookContext): unknown | Promise<unknown>;
	/**
	 * How long the user has to answer this step, in seconds (60 to 3600). Default 300. A
	 * longer step (setting something up) can ask for more, so people who need more time
	 * aren't sent back to the password.
	 */
	ttlSeconds?: number;
}

/** What `afterIssueTokens` learns about the session a sign-in created. */
export interface SignInSessionInfo {
	guard: string;
	userSource: string;
	expiresAt: Date;
	absoluteExpiresAt: Date;
}

/**
 * The answer of `POST /auth/login` and `POST /auth/challenge`.
 * - `authenticated`: the session cookie is set; `csrfToken` goes in `X-Kratos-CSRF` on writes.
 * - `challenge`: a step (two-factor) remains. The pending sign-in lives in the store, its id
 *   in a short-lived HttpOnly cookie; `csrfToken` (bound to it) goes with the answer.
 */
export type LoginResult =
	| { status: 'authenticated'; user: AuthUser; csrfToken: string }
	| { status: 'challenge'; challenge: { type: string; data?: unknown }; csrfToken: string };

/**
 * Who a request is authenticated as (`req.auth`), set by the auth step of a route.
 * `req.authUser` is the same `user`.
 */
export interface RequestAuth {
	/** The guard that authenticated the request (`'admin'`, `'web'`, `'api'`). */
	guard: string;
	/** The guard's user source (`'default'`, `'admins'`, `'players'`). */
	userSource: string;
	/** The public user, loaded and serialized for this request. */
	user: AuthUser;
	/** The session, for a session guard (its id is never exposed). */
	session?: { expiresAt: Date; absoluteExpiresAt: Date; createdAt: Date; confirmations: Record<string, number> };
	/** The personal access token, for a token guard. */
	token?: {
		id: string;
		name: string;
		abilities: string[];
		expiresAt: Date | null;
		/** The app the token was issued to, for an access token of the OAuth server. */
		clientId?: string;
	};
	/**
	 * Whether the request may do `ability`: a session may do everything; a token only what it
	 * was granted (`'*'` grants everything, only when granted explicitly).
	 */
	can(ability: string): boolean;
}

/**
 * Configuration for an authentication provider
 */
export interface AuthProviderConfig {
	/** Unique provider identifier */
	name: string;
	/** Display label for login button */
	label?: string;
	/** Icon name (Lucide) for login button */
	icon?: string;
	/** Button color/style */
	buttonStyle?: {
		backgroundColor?: string;
		textColor?: string;
		borderColor?: string;
	};
	/** Auto-create users on first login */
	autoCreateUser?: boolean;
}

/**
 * Button configuration for frontend display
 */
export interface AuthButtonConfig {
	/** Provider name */
	name: string;
	/** Display label */
	label: string;
	/** Icon name */
	icon?: string;
	/**
	 * Provider type: `credentials` (a form of `fields`), `oauth` (a redirect to the provider),
	 * `email_code` (email, then a mailed code), `password_reset` (a "forgot password" link).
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
 * @deprecated The 4.x `auth({ jwt })` option. 5.0 takes `auth({ secret })`; the 4.x shape is
 * still accepted (the secret is taken from `jwt.secret`, the lifetimes are ignored).
 */
export interface JWTConfig {
	secret: string;
	accessTokenExpiry?: string;
	refreshTokenExpiry?: string;
	cookie?: {
		httpOnly?: boolean;
		secure?: boolean;
		sameSite?: 'strict' | 'lax' | 'none';
		domain?: string;
	};
}
