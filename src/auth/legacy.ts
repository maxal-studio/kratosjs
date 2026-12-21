/**
 * 4.x sign-in providers, kept so 4.x configs still compile and start (the 4.x shim in
 * `./shim.ts` maps them). New code uses sign-in methods: `password()` and
 * `defineSignInMethod()` (`oauth.github()` / `oauth.google()` arrive with G2).
 */
import type { AuthButtonConfig, AuthProviderConfig } from './types.js';

/**
 * @deprecated 5.0: write a sign-in method with `defineSignInMethod({ name, authenticate })`.
 * A credentials provider passed to `auth({ providers })` still works: its `authenticate` runs
 * as the method's check (then `canSignIn`, the challenges and the session, as for every method).
 */
export abstract class AuthProvider {
	protected config: AuthProviderConfig;

	constructor(config: AuthProviderConfig) {
		this.config = config;
	}

	/** Check the credentials; return the raw user (the entity), or null. */
	abstract authenticate(credentials: any): Promise<any | null>;

	/** OAuth only (refused in 5.0: see `GitHubAuthProvider`). */
	getAuthorizationUrl?(state: string): string;

	/** OAuth only (refused in 5.0). */
	handleCallback?(code: string, state: string): Promise<any | null>;

	getButtonConfig(): AuthButtonConfig {
		return {
			name: this.config.name,
			label: this.config.label || this.config.name,
			icon: this.config.icon,
			type: 'credentials',
			buttonStyle: this.config.buttonStyle,
		};
	}

	getName(): string {
		return this.config.name;
	}
}

export interface EmailAuthProviderConfig extends Omit<AuthProviderConfig, 'name'> {
	/** Replace the lookup and the password check: return the raw user, or null. */
	validateCredentials?: (email: string, password: string) => Promise<any | null>;
}

/**
 * @deprecated 5.0: use `password()` (`auth({ methods: [password()] })`, the default). The
 * 4.x shim maps `providers: [new EmailAuthProvider()]` to `password()`, keeping a
 * `validateCredentials` function.
 */
export class EmailAuthProvider extends AuthProvider {
	readonly validateCredentials?: (email: string, password: string) => Promise<any | null>;

	constructor(config: EmailAuthProviderConfig = {}) {
		super({ label: config.label || 'Sign in with Email', icon: config.icon || 'Mail', ...config, name: 'email' });
		this.validateCredentials = config.validateCredentials;
	}

	async authenticate(): Promise<any | null> {
		throw new Error('[kratosjs] EmailAuthProvider runs as password() in 5.0; it is not called directly.');
	}

	/** The 4.x options, for the shim. @internal */
	getLegacyConfig(): AuthProviderConfig {
		return this.config;
	}
}

export interface GitHubAuthProviderConfig extends Omit<AuthProviderConfig, 'name'> {
	clientId: string;
	clientSecret: string;
	redirectUri: string;
	baseUrl: string;
	findUser: (githubProfile: {
		id: string;
		email: string;
		name?: string;
		avatar_url?: string;
		login: string;
	}) => Promise<any | null>;
}

/**
 * @deprecated 5.0: `auth({ providers: [new GitHubAuthProvider(...)] })` throws. GitHub sign-in
 * moves to `oauth.github({ link, onNewIdentity })`, which links accounts by GitHub's numeric id
 * through stored identities instead of `findUser` (matching on email let anyone with a GitHub
 * account using your email address sign in as you).
 */
export class GitHubAuthProvider extends AuthProvider {
	constructor(config: GitHubAuthProviderConfig) {
		super({
			label: config.label || 'Sign in with GitHub',
			icon: config.icon || 'Github',
			...config,
			name: 'github',
		});
	}

	async authenticate(): Promise<any | null> {
		return null;
	}

	getAuthorizationUrl(): string {
		throw new Error('[kratosjs] GitHubAuthProvider is not supported in 5.0: use oauth.github().');
	}
}
