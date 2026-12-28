/**
 * Where the OAuth server keeps its grants (`auth({ oauthServer: { store } })`; the panel's
 * database by default). One grant is one approval on one device: one row, which holds the
 * code, the state of the refresh token and the live access tokens issued with it. Every
 * change is one conditional statement on that row, so several servers behind a load balancer
 * decide each race in the database.
 */

/** An access token of a grant. Only its keyed hash is stored. */
export interface OAuthAccessToken {
	hash: string;
	/** Epoch ms. */
	expiresAt: number;
	/** Its scopes (a refresh may ask for fewer than the grant has). */
	scopes: string[];
}

export interface StoredOAuthGrant {
	/** 20 letters and digits. The codes and tokens of the grant carry it. */
	id: string;
	clientId: string;
	/** The token guard of its access tokens. */
	guard: string;
	userSource: string;
	userId: string;
	/** What the user approved. */
	scopes: string[];
	redirectUri: string;
	/** PKCE, always S256. */
	codeChallenge: string;
	codeHash: string;
	codeExpiresAt: Date;
	/** Set when the code was exchanged. */
	codeUsedAt: Date | null;
	/** Counts every {@link OAuthServerStore.advance}. */
	version: number;
	/** The number of the current refresh token; 0 until the code is exchanged. */
	generation: number;
	/** Random; part of what the refresh tokens are the MAC of. Never leaves the store. */
	refreshSeed: string;
	/** When the current refresh token replaced the previous one. */
	rotatedAt: Date | null;
	access: OAuthAccessToken[];
	createdAt: Date;
	lastUsedAt: Date | null;
	/** Over then: the code's end, later the refresh token's. Pruned after it. */
	expiresAt: Date;
	/** Never extended past this. */
	endsAt: Date;
}

/** What {@link OAuthServerStore.advance} may change. */
export type OAuthGrantPatch = Partial<
	Pick<StoredOAuthGrant, 'codeUsedAt' | 'generation' | 'rotatedAt' | 'access' | 'lastUsedAt' | 'expiresAt'>
>;

export interface OAuthServerStore {
	create(grant: StoredOAuthGrant): Promise<void>;
	/** The grant, expired or not (the server checks), or null. */
	find(id: string): Promise<StoredOAuthGrant | null>;
	/**
	 * Change the grant only while its `version` is still `version`, and count the version up, in
	 * one atomic statement. False when it changed or ended in between: of parallel calls with
	 * one version, exactly one gets true.
	 */
	advance(id: string, version: number, patch: OAuthGrantPatch): Promise<boolean>;
	/** Set `lastUsedAt`, at most once a minute. Does not count as a change. */
	touch(id: string, now: Date): Promise<void>;
	/**
	 * End a grant (with `version`: only while it is still that one). True for the one caller
	 * that ended it.
	 */
	delete(id: string, version?: number): Promise<boolean>;
	/** A user's grants, oldest first, the expired ones included. */
	listForUser(userSource: string, userId: string): Promise<StoredOAuthGrant[]>;
	/** End all of a user's grants. Returns how many. */
	deleteForUser(userSource: string, userId: string): Promise<number>;
	/** Remove the expired grants. Returns how many. */
	prune(now: Date): Promise<number>;
}
