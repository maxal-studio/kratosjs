/**
 * `panel.auth(config)`: the 5.0 config, and the 4.x shim (plan section 3, "Migration path").
 *
 * | 4.x                                                   | 5.0                                              |
 * | ----------------------------------------------------- | ------------------------------------------------ |
 * | `jwt: { secret, accessTokenExpiry, refreshTokenExpiry, cookie }` | `secret` (one-time warning); expiries ignored (warning); `cookie.secure`/`domain`/`sameSite` mapped |
 * | `userEntity`, `userFields`, `canSignIn`, `serializeUser`, `extendUser`, `getUserById`, `verifyPassword` | `users.default = entityUsers(…)` (`getUserById` → `findById`) |
 * | `providers: [new EmailAuthProvider(…)]`              | `password()`                                     |
 * | `providers: [new GitHubAuthProvider(…)]`             | throws: use `oauth.github({ link, onNewIdentity })` |
 * | `loginAttempts`, `challengeAttempts`, `oauthRedirectOrigins` | same names                               |
 * | `userFields.sessionVersion`                          | throws (sessions are deleted instead)            |
 * | default guard                                        | `guards.admin = sessionGuard({ users: 'default' })`, `panelGuard: 'admin'` |
 */
import { getLogger } from '../http/logger.js';
import type { LoginAttemptLimits } from '../http/rateLimit.js';
import type { ChallengeAttemptLimits } from './ChallengeAttemptLimiter.js';
import type { AuthStore } from './store/types.js';
import type { FreshAuthConfig } from './freshAuth.js';
import type { AuthUser, ExtendUser, JWTConfig, SerializeUser, UserFieldMap } from './types.js';
import { entityUsers, isUserSource, type UserSource } from './users.js';
import { sessionGuard, type GuardDefinition } from './guards.js';
import type { OAuthServerDefinition } from './oauthServer/options.js';
import { isSignInMethod, defineSignInMethod, type SignInMethod } from './methods.js';
import { password, isPasswordMethod } from './signin/password.js';
import { AuthProvider, EmailAuthProvider, GitHubAuthProvider } from './legacy.js';

/** `panel.auth(config)` (5.0). */
export interface AuthConfig {
	/**
	 * The app secret (32+ characters), or `[current, ...previous]` while rotating: every key
	 * (sessions, tokens, CSRF, media URLs, `panel.deriveKey`) derives from the current one,
	 * and values made with a previous one still verify.
	 */
	secret?: string | string[];
	/** Where users live: `{ admins: entityUsers({ entity: User }) }`. Default from `userEntity`. */
	users?: Record<string, UserSource>;
	/** The guards. Default `{ admin: sessionGuard({ users: <the only source> }) }`. */
	guards?: Record<string, GuardDefinition>;
	/** The session guard the admin panel and its API use. Default `'admin'`. */
	panelGuard?: string;
	/** How users sign in. Default `[password()]`. */
	methods?: SignInMethod[];
	/** Where sessions and tokens live. Default: the panel's database (MikroORM). */
	store?: AuthStore;
	/**
	 * Cache each session and its serialized user in this process for this long (ms). Default 0:
	 * every request reads both, so revocation and `canSignIn` take effect at once. With a cache,
	 * other instances may lag by `cacheMs`.
	 */
	cacheMs?: number;
	/** Wrong answers allowed on challenges (two-factor codes). Default 5 per challenge, 10 per user in 15 min. */
	challengeAttempts?: ChallengeAttemptLimits;
	/** Failed password sign-ins allowed: per email (10) and per IP (100) in 15 minutes, or false. */
	loginAttempts?: LoginAttemptLimits | false;
	/**
	 * Origins an OAuth flow may send the browser back to besides same-origin paths
	 * (`['https://app.example']`): the `redirect` of `POST /auth/oauth/:provider/start`.
	 */
	oauthRedirectOrigins?: string[];
	/**
	 * Step-up (`requireFreshAuth`): the default `within` (`'5m'`) and the operations of the
	 * fresh-auth list, each on by default (`tokens.create`, `identities.link`,
	 * `identities.unlink`, `password.change`, `email.change`, `oauth.authorize`, `2fa.setup`,
	 * `2fa.disable`, `2fa.regenerate`, `2fa.reset`, `permissions.save`): `false` turns one off, options tune it.
	 */
	freshAuth?: FreshAuthConfig;
	/** Wrong answers per user per factor (password, totp, email code): default `{ max: 10, windowSeconds: 900 }`. */
	factorAttempts?: { max?: number; windowSeconds?: number };
	/** Let your own desktop and phone apps sign their users in through this website: `oauthServer({ ... })`. */
	oauthServer?: OAuthServerDefinition;

	// ---- 4.x (deprecated, mapped by the shim) ----
	/** @deprecated 5.0: use `secret`. Expiries are ignored (sessions are idle 2h / absolute 12h). */
	jwt?: JWTConfig;
	/** @deprecated 5.0: use `methods`. `EmailAuthProvider` maps to `password()`; `GitHubAuthProvider` throws. */
	providers?: AuthProvider[];
	/** @deprecated 5.0: use `users: { default: entityUsers({ entity }) }`. */
	userEntity?: unknown;
	/** @deprecated 5.0: `entityUsers({ fields })`. */
	userFields?: UserFieldMap;
	/** @deprecated 5.0: `entityUsers({ serializeUser })`. */
	serializeUser?: SerializeUser;
	/** @deprecated 5.0: `entityUsers({ extendUser })`. */
	extendUser?: ExtendUser;
	/** @deprecated 5.0: `entityUsers({ findById })` (returns the raw entity). */
	getUserById?: (id: string) => Promise<AuthUser | null>;
	/** @deprecated 5.0: `entityUsers({ verifyPassword })`. */
	verifyPassword?: (plain: string, hash: string | undefined | null) => Promise<boolean>;
	/** @deprecated 5.0: `entityUsers({ canSignIn })`. */
	canSignIn?: (user: any) => boolean | Promise<boolean>;
}

/** The config after the shim. @internal */
export interface ResolvedAuthConfig {
	secrets: string[];
	users: Record<string, UserSource>;
	guards: Record<string, GuardDefinition>;
	panelGuard: string;
	methods: SignInMethod[];
	store?: AuthStore;
	cacheMs: number;
	challengeAttempts?: ChallengeAttemptLimits;
	oauthRedirectOrigins?: string[];
	freshAuth?: FreshAuthConfig;
	factorAttempts?: { max?: number; windowSeconds?: number };
	oauthServer?: OAuthServerDefinition;
}

const warned = new Set<string>();
/** Warn once per process and message. @internal */
export function warnOnce(key: string, message: string): void {
	if (warned.has(key)) return;
	warned.add(key);
	getLogger().warn(message);
}
/** Forget which warnings were given (tests). @internal */
export function resetAuthShimWarnings(): void {
	warned.clear();
}

const LEGACY_USER_KEYS = [
	'userEntity',
	'userFields',
	'serializeUser',
	'extendUser',
	'getUserById',
	'verifyPassword',
	'canSignIn',
] as const;

/** Map a 5.0 or 4.x config to the 5.0 settings. Throws on what 5.0 refuses. @internal */
export function resolveAuthConfig(config: AuthConfig): ResolvedAuthConfig {
	if (!config || typeof config !== 'object') throw new Error('[kratosjs] panel.auth(config) needs a config object.');

	// ---- secret ----
	let secret = config.secret;
	if (config.jwt) {
		if (secret === undefined) {
			secret = config.jwt.secret;
			warnOnce(
				'jwt.secret',
				'[kratosjs] auth({ jwt: { secret } }) is deprecated in 5.0: pass auth({ secret }). Sessions replace JWTs; every user signs in once after the upgrade.',
			);
		}
		if (config.jwt.accessTokenExpiry !== undefined || config.jwt.refreshTokenExpiry !== undefined) {
			warnOnce(
				'jwt.expiry',
				'[kratosjs] auth({ jwt: { accessTokenExpiry, refreshTokenExpiry } }) is ignored in 5.0: sessions end after 2 hours idle or 12 hours (sessionGuard({ idle, absolute })).',
			);
		}
	}
	if (secret === undefined) throw new Error('[kratosjs] panel.auth({ secret }) needs the app secret.');
	const secrets = Array.isArray(secret) ? [...secret] : [secret];

	// ---- users ----
	if (config.userFields && (config.userFields as { sessionVersion?: string }).sessionVersion !== undefined) {
		throw new Error(
			'[kratosjs] auth({ userFields: { sessionVersion } }) was removed in 5.0: sessions live in the database and ' +
				'panel.auth().revokeSessions({ id }) deletes them. Remove the option (and drop the column when ready).',
		);
	}
	let users = config.users;
	const legacyUserKeys = LEGACY_USER_KEYS.filter(key => config[key] !== undefined);
	if (users) {
		if (legacyUserKeys.length > 0) {
			throw new Error(
				`[kratosjs] auth({ users }) and the 4.x options ${legacyUserKeys.join(', ')} cannot be combined: ` +
					'pass them to entityUsers({ ... }).',
			);
		}
		for (const [name, source] of Object.entries(users)) {
			if (!isUserSource(source)) {
				throw new Error(
					`[kratosjs] auth({ users: { ${name} } }) must be entityUsers(...), memoryUsers(...) or defineUserSource(...).`,
				);
			}
		}
	} else if (config.userEntity !== undefined || config.getUserById !== undefined) {
		users = {
			default: entityUsers({
				entity: config.userEntity,
				...(config.userFields ? { fields: config.userFields } : {}),
				...(config.canSignIn ? { canSignIn: config.canSignIn } : {}),
				...(config.serializeUser ? { serializeUser: config.serializeUser } : {}),
				...(config.extendUser ? { extendUser: config.extendUser } : {}),
				...(config.verifyPassword ? { verifyPassword: config.verifyPassword } : {}),
				...(config.getUserById ? { getSerializedUserById: config.getUserById } : {}),
			}),
		};
	} else {
		throw new Error(
			'[kratosjs] panel.auth() needs users: auth({ secret, users: { default: entityUsers({ entity: User }) } }) ' +
				'(or the 4.x auth({ userEntity })).',
		);
	}
	const sourceNames = Object.keys(users);
	if (sourceNames.length === 0) throw new Error('[kratosjs] auth({ users }) needs at least one user source.');

	// ---- guards ----
	const panelGuard = config.panelGuard ?? 'admin';
	let guards = config.guards;
	if (!guards) {
		if (sourceNames.length > 1) {
			throw new Error(
				'[kratosjs] auth({ users }) has several sources: name the guards, e.g. ' +
					"auth({ guards: { admin: sessionGuard({ users: 'admins' }) } }).",
			);
		}
		const cookie: { domain?: string; secure?: boolean; prefix?: boolean } = {};
		const jwtCookie = config.jwt?.cookie;
		if (jwtCookie?.secure !== undefined) cookie.secure = jwtCookie.secure;
		if (jwtCookie?.domain !== undefined) {
			cookie.domain = jwtCookie.domain;
			cookie.prefix = false; // a __Host- cookie cannot have a domain
		}
		guards = {
			[panelGuard]: sessionGuard({
				users: sourceNames[0],
				...(Object.keys(cookie).length ? { cookie } : {}),
				// 4.x `cookie.sameSite` still applies (a cross-site admin set 'none')
				...(jwtCookie?.sameSite !== undefined ? { sameSite: jwtCookie.sameSite } : {}),
			}),
		};
	}
	const panel = guards[panelGuard];
	if (!panel) throw new Error(`[kratosjs] auth({ panelGuard: '${panelGuard}' }) names no guard of auth({ guards }).`);
	if (panel.kind !== 'session')
		throw new Error(`[kratosjs] auth({ panelGuard }) must be a session guard ("${panelGuard}" is a token guard).`);
	for (const [name, guard] of Object.entries(guards)) {
		if (!users[guard.users]) {
			throw new Error(
				`[kratosjs] Guard "${name}" uses the user source "${guard.users}", which auth({ users }) does not define.`,
			);
		}
	}

	// ---- methods ----
	if (config.methods && config.providers) {
		throw new Error('[kratosjs] auth({ methods }) and the 4.x auth({ providers }) cannot be combined.');
	}
	let methods: SignInMethod[];
	if (config.methods) {
		methods = [...config.methods];
		for (const method of methods) {
			if (!isSignInMethod(method))
				throw new Error('[kratosjs] auth({ methods }) takes password(), defineSignInMethod(...) and the like.');
		}
	} else if (config.providers) {
		methods = config.providers.map(providerToMethod);
	} else {
		methods = [password()];
	}
	const names = new Set<string>();
	for (const method of methods) {
		for (const name of [method.name, ...(method.aliases ?? [])]) {
			if (names.has(name) && !method.aliases?.includes(name)) {
				throw new Error(`[kratosjs] Two sign-in methods are named "${name}".`);
			}
			names.add(name);
		}
		if (isPasswordMethod(method)) method.configureLimits(config.loginAttempts);
	}

	const cacheMs = config.cacheMs ?? 0;
	if (typeof cacheMs !== 'number' || !Number.isFinite(cacheMs) || cacheMs < 0) {
		throw new Error('[kratosjs] auth({ cacheMs }) must be a number of milliseconds (0 to turn the cache off).');
	}

	return {
		secrets,
		users,
		guards,
		panelGuard,
		methods,
		...(config.store ? { store: config.store } : {}),
		cacheMs,
		...(config.challengeAttempts ? { challengeAttempts: config.challengeAttempts } : {}),
		...(config.oauthRedirectOrigins
			? { oauthRedirectOrigins: checkRedirectOrigins(config.oauthRedirectOrigins) }
			: {}),
		...(config.freshAuth ? { freshAuth: config.freshAuth } : {}),
		...(config.factorAttempts ? { factorAttempts: config.factorAttempts } : {}),
		...(config.oauthServer !== undefined ? { oauthServer: config.oauthServer } : {}),
	};
}

/** `oauthRedirectOrigins` must be origins (`https://app.example`), no paths. */
function checkRedirectOrigins(origins: string[]): string[] {
	if (!Array.isArray(origins))
		throw new Error('[kratosjs] auth({ oauthRedirectOrigins }) must be a list of origins.');
	return origins.map(origin => {
		let parsed: URL;
		try {
			parsed = new URL(origin);
		} catch {
			throw new Error(`[kratosjs] auth({ oauthRedirectOrigins }): "${origin}" is not an origin.`);
		}
		if (!/^https?:$/.test(parsed.protocol) || parsed.origin !== origin.replace(/\/$/, '')) {
			throw new Error(
				`[kratosjs] auth({ oauthRedirectOrigins }): "${origin}" must be an origin such as https://app.example.`,
			);
		}
		return parsed.origin;
	});
}

/** A 4.x provider as a 5.0 sign-in method. */
function providerToMethod(provider: AuthProvider): SignInMethod {
	if (provider instanceof GitHubAuthProvider || typeof provider.getAuthorizationUrl === 'function') {
		throw new Error(
			`[kratosjs] auth({ providers: [${provider.constructor?.name ?? 'an OAuth provider'}] }) is not supported in 5.0. ` +
				'GitHub sign-in moves to oauth.github({ link, onNewIdentity }), which links accounts by GitHub id ' +
				'through stored identities instead of findUser. See the 5.0 migration guide, "GitHub sign-in".',
		);
	}
	if (provider instanceof EmailAuthProvider) {
		warnOnce(
			'providers.email',
			'[kratosjs] auth({ providers: [new EmailAuthProvider()] }) is deprecated in 5.0: use auth({ methods: [password()] }) (the default).',
		);
		const button = provider.getButtonConfig();
		const method = password({
			name: 'email',
			...(provider.validateCredentials ? { validateCredentials: provider.validateCredentials } : {}),
		});
		return Object.assign(Object.create(null), method, {
			button: { ...method.button, label: button.label, ...(button.icon ? { icon: button.icon } : {}) },
		});
	}
	warnOnce(
		`providers.${provider.getName()}`,
		`[kratosjs] auth({ providers: [${provider.getName()}] }) is deprecated in 5.0: use defineSignInMethod({ name, authenticate }).`,
	);
	const { name: _name, ...button } = provider.getButtonConfig();
	return defineSignInMethod({
		name: provider.getName(),
		button,
		authenticate: ({ credentials }) => provider.authenticate(credentials),
	});
}
