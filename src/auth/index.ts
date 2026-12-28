// Types
export type {
	AuthUser,
	AuthProviderConfig,
	AuthButtonConfig,
	JWTConfig,
	UserFieldMap,
	ResolvedUserFieldMap,
	SerializeUser,
	SerializeUserContext,
	ExtendUser,
	AuthHooks,
	AuthHookContext,
	AuthChallengeProvider,
	ChallengeVerdict,
	LoginResult,
	RequestAuth,
	SignInSessionInfo,
} from './types';

// Config (5.0) and the 4.x shim
export type { AuthConfig } from './shim';

// Runtime: panel.auth() returns it
export { AuthService, ROTATION_GRACE_MS } from './AuthService';
export type { AuthRequirement, CreateTokenInput, CreatedToken, UserRef } from './AuthService';

// User sources
export { entityUsers, defineUserSource, isUserSource, defaultVerifyPassword } from './users';
export type {
	UserSource,
	UserSourceContext,
	BoundUserSource,
	EntityUsersOptions,
	MemoryUser,
	MemoryUsersOptions,
	MemoryUserSource,
} from './users';

// Guards
export { sessionGuard, tokenGuard } from './guards';
export type {
	GuardDefinition,
	SessionGuardDefinition,
	SessionGuardOptions,
	SessionGuardCookieOptions,
	TokenGuardDefinition,
	TokenGuardOptions,
	SameSite,
} from './guards';

// Sign-in methods
export { defineSignInMethod, isSignInMethod, SignInRefusal } from './methods';
export type { SignInMethod, SignInMethodDefinition, SignInMethodContext } from './methods';
export { password, MAX_PASSWORD_BYTES } from './signin/password';
export type { PasswordOptions } from './signin/password';
export type { FactorBudget } from './methods';
export { emailCode } from './signin/emailCode';
export type { EmailCodeOptions, EmailCodeMessage } from './signin/emailCode';
export { passwordReset } from './signin/passwordReset';
export type { PasswordResetOptions, PasswordResetMessage } from './signin/passwordReset';
export { oauth, OAuthError } from './signin/oauth/index';
export type { OAuthProfile, OAuthNotice, GitHubOAuthOptions, GoogleOAuthOptions } from './signin/oauth/index';
export type { CodeLimits } from './codes';

// Step-up (fresh authentication)
export { requireFreshAuth, DEFAULT_FRESH_AUTH_ACTIONS } from './freshAuth';
export type {
	FreshAuthOptions,
	FreshAuthAction,
	FreshAuthConfig,
	ConfirmMethod,
	ConfirmMethodContext,
} from './freshAuth';

// Events
export { isEnrolmentChallenge } from './events';
export type { AuthEventMap, AuthEventName, AuthEventListener, SignInFailureReason, SignInStep } from './events';

// OAuth server: your own apps sign in through this site
export {
	oauthServer,
	oauthServerEntities,
	oauthServerMigrations,
	OAUTH_SERVER_MIGRATION_NAME,
	OAUTH_SERVER_SCHEMA,
	oauthServerSchema,
	MikroOrmOAuthServerStore,
	runOAuthServerStoreContract,
} from './oauthServer/index';
export type {
	OAuthAccessToken,
	OAuthClientOptions,
	OAuthConsentProps,
	OAuthGrantInfo,
	OAuthGrantPatch,
	OAuthServerDefinition,
	OAuthServerOptions,
	OAuthServerStore,
	StoredOAuthGrant,
} from './oauthServer/index';

// Keys and CSRF
export { AuthKeys, assertStrongSecret, deriveKeyFromSecret } from './keys';
export { CSRF_HEADER as AUTH_CSRF_HEADER, FLOW_COOKIE, submittedCsrfToken } from './csrf';
export { parseDuration } from './duration';

// Route auth step
export { authStep } from './middleware';
export type { AuthStepOptions } from './middleware';

// Login challenge attempt limits
export { ChallengeAttemptLimiter } from './ChallengeAttemptLimiter';
export type { ChallengeAttemptLimits, ChallengeAttemptReservation } from './ChallengeAttemptLimiter';

// 4.x providers (deprecated; mapped by the shim)
export { AuthProvider, EmailAuthProvider, GitHubAuthProvider } from './legacy';
export type { EmailAuthProviderConfig, GitHubAuthProviderConfig } from './legacy';

// Default user serializer (raw entity -> AuthUser)
export { defaultSerializeUser } from './serializeUser';

// Role helpers
export { normalizeRoleId } from './normalizeRole';

// Password helpers
export { hashPassword, verifyPassword } from './password';
