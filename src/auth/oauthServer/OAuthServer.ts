/**
 * The OAuth server's grants: codes, tokens and how they end (see `docs/modules/oauth-server.md`).
 *
 * | Value         | Form                              | What the grant's row keeps        |
 * | ------------- | --------------------------------- | --------------------------------- |
 * | code          | `<grant id>.<43 random>`          | its keyed hash                    |
 * | access token  | `<guard prefix>_<grant id>_<40>`  | its keyed hash, scopes and expiry |
 * | refresh token | `kjr_<grant id>.<number>.<mac>`   | the current number, a random seed |
 *
 * A refresh token is the MAC of the grant, its number and the row's seed: the database alone
 * can't make one, nor the secret alone. A genuine token with an old number proves that it was
 * used before, without keeping the old ones. An app that lost an answer (or refreshed twice at
 * once) gets the same current token again within the grace period.
 */
import { createHash, randomBytes, randomInt } from 'node:crypto';
import type { AuthEventMap, AuthEvents } from '../events.js';
import type { ResolvedTokenGuard } from '../guards.js';
import { safeEqual, type AuthKeys } from '../keys.js';
import type { AuthUser, RequestAuth } from '../types.js';
import type { BoundUserSource } from '../users.js';
import { OAuthRequestError } from './errors.js';
import type { OAuthClientOptions, ResolvedOAuthServer } from './options.js';
import type { OAuthAccessToken, OAuthServerStore, StoredOAuthGrant } from './store.js';

/** A code is exchanged by a program, at once. */
export const CODE_TTL_MS = 60_000;
/** How long a used code still ends its grant when it comes again. */
export const CODE_MEMORY_MS = 10 * 60_000;
export const MAX_GRANTS_PER_USER = 20;
/** Live access tokens of one grant (one, or two around a refresh, for an app that behaves). */
const MAX_ACCESS_TOKENS = 5;
const RACE_RETRIES = 10;

const CODE = /^([A-Za-z0-9]{20})\.([A-Za-z0-9_-]{43})$/;
const REFRESH = /^kjr_([A-Za-z0-9]{20})\.([1-9]\d{0,8})\.([A-Za-z0-9_-]{43})$/;
const ACCESS = /^([a-z0-9]{1,16})_([A-Za-z0-9]{20})_([A-Za-z0-9]{40})$/;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

const BASE62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const base62 = (length: number) => Array.from({ length }, () => BASE62[randomInt(BASE62.length)]).join('');

type RevokeReason = AuthEventMap['oauth_grant_revoked']['reason'];

/** What the token endpoint answers. */
export interface OAuthTokenAnswer {
	access_token: string;
	token_type: 'Bearer';
	expires_in: number;
	refresh_token: string;
	scope: string;
}

/** A connected app of a user (`panel.auth().oauth.grants.list(user)`). */
export interface OAuthGrantInfo {
	id: string;
	clientId: string;
	/** The client's name. */
	name: string;
	scopes: Array<{ name: string; description: string }>;
	createdAt: Date;
	lastUsedAt: Date | null;
	/** Signed out then, unless the app refreshes before. */
	expiresAt: Date;
}

export interface OAuthServerDeps {
	config: ResolvedOAuthServer;
	store: OAuthServerStore;
	keys: AuthKeys;
	events: AuthEvents;
	users: BoundUserSource;
	/** The user as `canSignIn` and the serializer give it, or null (gone, refused). */
	loadUser: (id: string) => Promise<AuthUser | null>;
	now: () => number;
}

/** @internal */
export class OAuthServer {
	readonly config: ResolvedOAuthServer;
	readonly store: OAuthServerStore;

	constructor(private readonly deps: OAuthServerDeps) {
		this.config = deps.config;
		this.store = deps.store;
	}

	get guard(): ResolvedTokenGuard {
		return this.config.guard;
	}

	/** Every user reference here is one of this source. */
	get userSource(): string {
		return this.guard.users;
	}

	now(): number {
		return this.deps.now();
	}

	client(id: string): Readonly<OAuthClientOptions> | undefined {
		return this.config.clients.get(id);
	}

	// ---------------------------------------------------------------- issuing

	/** The scopes out of `wanted` that `client` and the user (the guard's `grantable`) may still have. */
	async allowedScopes(
		wanted: readonly string[],
		client: Readonly<OAuthClientOptions>,
		userId: string,
	): Promise<string[]> {
		const scopes = wanted.filter(scope => client.scopes.includes(scope));
		if (!this.guard.grantable || scopes.length === 0) return scopes;
		const entity = await this.deps.users.findById(userId);
		if (!entity) return [];
		const grantable = await this.guard.grantable(entity);
		if (grantable === '*' || grantable.includes('*')) return scopes;
		return scopes.filter(scope => grantable.includes(scope));
	}

	/** Store an approval. Returns its id and the code for the client. */
	async approve(input: {
		client: Readonly<OAuthClientOptions>;
		userId: string;
		scopes: string[];
		redirectUri: string;
		codeChallenge: string;
	}): Promise<{ id: string; code: string }> {
		const now = this.deps.now();
		const id = base62(20);
		const secret = randomBytes(32).toString('base64url');
		await this.store.create({
			id,
			clientId: input.client.id,
			guard: this.guard.name,
			userSource: this.userSource,
			userId: input.userId,
			scopes: input.scopes,
			redirectUri: input.redirectUri,
			codeChallenge: input.codeChallenge,
			codeHash: this.deps.keys.mac('oauth:code', secret),
			codeExpiresAt: new Date(now + CODE_TTL_MS),
			codeUsedAt: null,
			version: 0,
			generation: 0,
			refreshSeed: randomBytes(32).toString('base64url'),
			rotatedAt: null,
			access: [],
			createdAt: new Date(now),
			lastUsedAt: null,
			expiresAt: new Date(now + CODE_TTL_MS),
			endsAt: new Date(now + this.config.grantMs),
		});
		return { id, code: `${id}.${secret}` };
	}

	/** Keep a user within the limit: the apps unused for longest are signed out, never `keep`. */
	private async enforceLimit(userId: string, keep: string): Promise<void> {
		const grants = (await this.store.listForUser(this.userSource, userId)).filter(grant => grant.generation > 0);
		const usedAt = (grant: StoredOAuthGrant) => (grant.lastUsedAt ?? grant.createdAt).getTime();
		const others = grants.filter(grant => grant.id !== keep).sort((a, b) => usedAt(b) - usedAt(a));
		for (const grant of others.slice(MAX_GRANTS_PER_USER - 1)) await this.end(grant, 'too_many');
	}

	/** `grant_type=authorization_code`. */
	async exchange(input: {
		client: Readonly<OAuthClientOptions>;
		code: string;
		redirectUri: string;
		verifier: string;
	}): Promise<OAuthTokenAnswer> {
		const invalid = () => new OAuthRequestError('invalid_grant', 'The code is not valid (any more).');
		const [, id, secret] = CODE.exec(input.code) ?? [];
		if (!id) throw invalid();
		for (let attempt = 0; attempt < RACE_RETRIES; attempt++) {
			const now = this.deps.now();
			const grant = await this.store.find(id);
			if (!grant || !this.deps.keys.verify('oauth:code', secret, grant.codeHash)) throw invalid();
			if (grant.codeUsedAt) {
				if (now - grant.codeUsedAt.getTime() < CODE_MEMORY_MS) await this.end(grant, 'code_reused');
				throw invalid();
			}
			if (now >= grant.codeExpiresAt.getTime()) throw invalid();
			const proven =
				VERIFIER.test(input.verifier) &&
				safeEqual(createHash('sha256').update(input.verifier).digest('base64url'), grant.codeChallenge);
			if (!proven || grant.clientId !== input.client.id || grant.redirectUri !== input.redirectUri) {
				// A wrong attempt spends the code (unless it was exchanged just now: look again)
				if (await this.store.delete(id, grant.version)) throw invalid();
				continue;
			}
			const scopes = await this.currentScopes(grant, input.client);
			if (!scopes) throw invalid();
			const expiresAt = Math.min(now + this.config.refreshTokenMs, grant.endsAt.getTime());
			const access = this.newAccessToken(id, scopes, Math.min(now + this.config.accessTokenMs, expiresAt));
			const won = await this.store.advance(id, grant.version, {
				codeUsedAt: new Date(now),
				generation: 1,
				rotatedAt: new Date(now),
				access: [access.stored],
				lastUsedAt: new Date(now),
				expiresAt: new Date(expiresAt),
			});
			if (!won) continue;
			await this.enforceLimit(grant.userId, id);
			return this.answer(grant, 1, access, now);
		}
		throw new OAuthRequestError('temporarily_unavailable', 'The grant keeps changing; try again.');
	}

	/** `grant_type=refresh_token`. */
	async refresh(input: {
		client: Readonly<OAuthClientOptions>;
		token: string;
		scopes?: string[];
	}): Promise<OAuthTokenAnswer> {
		const invalid = () => new OAuthRequestError('invalid_grant', 'The refresh token is not valid (any more).');
		for (let attempt = 0; attempt < RACE_RETRIES; attempt++) {
			const now = this.deps.now();
			const found = await this.findRefreshToken(input.token);
			if (!found || found.grant.clientId !== input.client.id) throw invalid();
			const { grant, number } = found;
			if (now >= grant.expiresAt.getTime() || now >= grant.endsAt.getTime()) throw invalid();
			const repeated =
				number === grant.generation - 1 &&
				grant.rotatedAt !== null &&
				now - grant.rotatedAt.getTime() < this.config.refreshGraceMs;
			if (number < grant.generation && !repeated) {
				await this.end(grant, 'refresh_reused');
				throw invalid();
			}
			const allowed = await this.currentScopes(grant, input.client);
			if (!allowed) throw invalid();
			const scopes = input.scopes ?? allowed;
			if (scopes.some(scope => !allowed.includes(scope))) {
				throw new OAuthRequestError('invalid_scope', 'A refresh can only ask for scopes the user approved.');
			}
			const expiresAt = repeated
				? grant.expiresAt.getTime()
				: Math.min(now + this.config.refreshTokenMs, grant.endsAt.getTime());
			const access = this.newAccessToken(grant.id, scopes, Math.min(now + this.config.accessTokenMs, expiresAt));
			const generation = repeated ? grant.generation : grant.generation + 1;
			const won = await this.store.advance(grant.id, grant.version, {
				access: [access.stored, ...grant.access.filter(token => token.expiresAt > now)].slice(
					0,
					MAX_ACCESS_TOKENS,
				),
				lastUsedAt: new Date(now),
				...(repeated ? {} : { generation, rotatedAt: new Date(now), expiresAt: new Date(expiresAt) }),
			});
			if (won) return this.answer(grant, generation, access, now);
		}
		throw new OAuthRequestError('temporarily_unavailable', 'The grant keeps changing; try again.');
	}

	/**
	 * What the grant may still do, or null: the user is gone or refused (the grant ends), or
	 * nothing of what they approved is allowed any more.
	 */
	private async currentScopes(
		grant: StoredOAuthGrant,
		client: Readonly<OAuthClientOptions>,
	): Promise<string[] | null> {
		if (!(await this.deps.loadUser(grant.userId))) {
			await this.end(grant, 'user_refused');
			return null;
		}
		const scopes = await this.allowedScopes(grant.scopes, client, grant.userId);
		return scopes.length > 0 ? scopes : null;
	}

	private newAccessToken(
		id: string,
		scopes: string[],
		expiresAt: number,
	): { plain: string; stored: OAuthAccessToken } {
		const secret = base62(40);
		return {
			plain: `${this.guard.prefix}_${id}_${secret}`,
			stored: { hash: this.deps.keys.mac('oauth:access', secret), expiresAt, scopes },
		};
	}

	private answer(
		grant: StoredOAuthGrant,
		generation: number,
		access: { plain: string; stored: OAuthAccessToken },
		now: number,
	): OAuthTokenAnswer {
		const mac = this.deps.keys.mac('oauth:refresh', refreshData(grant, generation));
		return {
			access_token: access.plain,
			token_type: 'Bearer',
			expires_in: Math.max(1, Math.floor((access.stored.expiresAt - now) / 1000)),
			refresh_token: `kjr_${grant.id}.${generation}.${mac}`,
			scope: access.stored.scopes.join(' '),
		};
	}

	/** The grant of a genuine refresh token, current or old, and the token's number. */
	private async findRefreshToken(token: string): Promise<{ grant: StoredOAuthGrant; number: number } | null> {
		const [, id, digits, mac] = REFRESH.exec(token) ?? [];
		if (!id) return null;
		const number = Number(digits);
		const grant = await this.store.find(id);
		// A number that was not given out yet: the database was restored from an older backup
		if (!grant || number > grant.generation) return null;
		return this.deps.keys.verify('oauth:refresh', refreshData(grant, number), mac) ? { grant, number } : null;
	}

	// ---------------------------------------------------------------- using

	/** The live access token `<grant id>_<secret>`, or null. */
	private accessTokenOf(grant: StoredOAuthGrant | null, secret: string): OAuthAccessToken | null {
		if (!grant || grant.guard !== this.guard.name || grant.userSource !== this.userSource) return null;
		const now = this.deps.now();
		if (now >= grant.expiresAt.getTime()) return null;
		const token = grant.access.find(candidate => this.deps.keys.verify('oauth:access', secret, candidate.hash));
		return token && now < token.expiresAt ? token : null;
	}

	/** Who a request with an access token of this server is. @internal */
	async authenticate(id: string, secret: string): Promise<RequestAuth | null> {
		const grant = await this.store.find(id);
		const token = this.accessTokenOf(grant, secret);
		const client = grant && this.client(grant.clientId);
		if (!grant || !token || !client) return null;
		const user = await this.deps.loadUser(grant.userId);
		if (!user) return null;
		await this.store.touch(id, new Date(this.deps.now()));
		const abilities = token.scopes.filter(scope => client.scopes.includes(scope));
		return {
			guard: this.guard.name,
			userSource: this.userSource,
			user,
			token: { id, name: client.name, abilities, expiresAt: new Date(token.expiresAt), clientId: client.id },
			can: ability => abilities.includes(ability),
		};
	}

	// ---------------------------------------------------------------- ending

	/** `POST /oauth/revoke`: a genuine token of either kind ends its grant. */
	async revokeToken(token: string, clientId?: string): Promise<void> {
		let grant: StoredOAuthGrant | null = (await this.findRefreshToken(token))?.grant ?? null;
		if (!grant) {
			const [, prefix, id, secret] = ACCESS.exec(token) ?? [];
			if (!id || prefix !== this.guard.prefix) return;
			grant = await this.store.find(id);
			if (!this.accessTokenOf(grant, secret)) return;
		}
		if (!grant || (clientId !== undefined && clientId !== grant.clientId)) return;
		await this.end(grant, 'client');
	}

	/** End a grant. Only the caller that ended it reports the event. */
	async end(grant: StoredOAuthGrant, reason: RevokeReason): Promise<boolean> {
		if (!(await this.store.delete(grant.id))) return false;
		await this.reportEnd(grant, reason);
		return true;
	}

	/** End one grant, with `userId` only one of that user. */
	async revoke(id: string, userId?: string): Promise<boolean> {
		const grant = await this.store.find(id);
		if (!grant || grant.userSource !== this.userSource) return false;
		if (userId !== undefined && grant.userId !== userId) return false;
		return this.end(grant, 'user');
	}

	/** End every grant of a user of any source (nothing for another source's). */
	async endForUser(userSource: string, userId: string): Promise<number> {
		if (userSource !== this.userSource) return 0;
		const grants = await this.store.listForUser(userSource, userId);
		const ended = await this.store.deleteForUser(userSource, userId);
		for (const grant of grants) await this.reportEnd(grant, 'signed_out');
		return ended;
	}

	private async reportEnd(grant: StoredOAuthGrant, reason: RevokeReason): Promise<void> {
		if (grant.generation === 0) return; // approved, never used: no app was connected
		await this.deps.events.emit('oauth_grant_revoked', {
			guard: this.guard.name,
			userSource: grant.userSource,
			userId: grant.userId,
			clientId: grant.clientId,
			grantId: grant.id,
			reason,
		});
	}

	/** A user's connected apps, newest first. */
	async list(userId: string): Promise<OAuthGrantInfo[]> {
		const now = this.deps.now();
		const grants = await this.store.listForUser(this.userSource, userId);
		return grants
			.filter(grant => grant.generation > 0 && now < grant.expiresAt.getTime() && this.client(grant.clientId))
			.reverse()
			.map(grant => ({
				id: grant.id,
				clientId: grant.clientId,
				name: this.client(grant.clientId)!.name,
				scopes: this.describe(grant.scopes),
				createdAt: grant.createdAt,
				lastUsedAt: grant.lastUsedAt,
				expiresAt: grant.expiresAt,
			}));
	}

	/** Scopes with their descriptions. */
	describe(scopes: readonly string[]): Array<{ name: string; description: string }> {
		return scopes.map(name => ({ name, description: this.config.scopes.get(name) ?? name }));
	}
}

function refreshData(grant: StoredOAuthGrant, number: number): string {
	return `${grant.id}\u0000${number}\u0000${grant.refreshSeed}`;
}
