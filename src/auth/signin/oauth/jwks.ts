/**
 * OIDC ID tokens (plan section 3, "OAuth/OIDC details"): the provider's keys from its JWKS,
 * and the checks on a token.
 *
 * - Pinned to RS256: `none`, `HS*` and anything else are refused (no algorithm confusion).
 * - The key is picked by `kid`. The JWKS is cached as its `Cache-Control: max-age` says (5
 *   minutes without one, at most a day); an unknown `kid` refetches it, at most once a minute
 *   (a key rotation is picked up, a flood of made-up kids is not a flood of requests); an
 *   expired cache fetched for the token is not fetched again for its unknown kid.
 * - `iss` in the allowed issuers, `aud` the client id (with several audiences, `azp` must be
 *   the client id; a present `azp` must always be), `exp` and `iat` with 60 s of skew, the
 *   flow's `nonce`, a `sub`.
 */
import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import { OAuthError, sameValue } from './pkce.js';

const UNKNOWN_KID_REFETCH_MS = 60_000;
const DEFAULT_MAX_AGE_MS = 5 * 60_000;
const MAX_MAX_AGE_MS = 24 * 60 * 60_000;
const SKEW_SECONDS = 60;

/** The most a provider answer may be (token, user, emails, JWKS): 1 MiB. */
export const MAX_PROVIDER_BODY_BYTES = 1024 * 1024;

/** A response body as text, refused past `max` bytes (read in chunks, never all at once). */
export async function readBody(res: Response, max = MAX_PROVIDER_BODY_BYTES): Promise<string> {
	const tooLarge = () => new OAuthError('provider_error', `The provider's answer is over ${max} bytes`);
	if (Number(res.headers.get('content-length')) > max) throw tooLarge();
	if (!res.body) return '';
	const reader = res.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > max) {
			await reader.cancel().catch(() => undefined);
			throw tooLarge();
		}
		chunks.push(value);
	}
	return Buffer.concat(chunks).toString('utf8');
}

/** The `max-age` of a Cache-Control header in ms (0 for no-store/no-cache), or undefined. */
export function cacheMaxAge(header: string | null): number | undefined {
	if (!header) return undefined;
	if (/(?:^|,)\s*no-(?:store|cache)\b/i.test(header)) return 0;
	const match = /(?:^|,)\s*max-age\s*=\s*(\d+)/i.exec(header);
	return match ? Math.min(Number(match[1]) * 1000, MAX_MAX_AGE_MS) : undefined;
}

/** A provider's JWKS, cached. */
export class JwksCache {
	private keys = new Map<string, KeyObject>();
	private expiresAt = 0;
	private lastUnknownKidFetch = -Infinity;
	private inFlight?: Promise<void>;

	constructor(
		private readonly url: string,
		private readonly fetchFn: () => typeof fetch,
		private readonly now: () => number = () => Date.now(),
	) {}

	/** The RS256 key `kid`, or null. */
	async key(kid: string): Promise<KeyObject | null> {
		// An expired (or cold) cache is fetched once: that fetch already has every current key,
		// so an unknown kid is not fetched for a second time in the same call
		const expired = this.now() >= this.expiresAt;
		if (expired) await this.refresh();
		let key = this.keys.get(kid);
		if (!key && !expired && this.now() - this.lastUnknownKidFetch >= UNKNOWN_KID_REFETCH_MS) {
			this.lastUnknownKidFetch = this.now();
			await this.refresh();
			key = this.keys.get(kid);
		}
		return key ?? null;
	}

	private refresh(): Promise<void> {
		this.inFlight ??= this.load().finally(() => {
			this.inFlight = undefined;
		});
		return this.inFlight;
	}

	private async load(): Promise<void> {
		const res = await this.fetchFn()(this.url, { headers: { Accept: 'application/json' } });
		if (!res.ok) throw new OAuthError('jwks_unavailable', `JWKS answered ${res.status}`);
		let body: { keys?: Array<Record<string, unknown>> };
		try {
			body = JSON.parse(await readBody(res));
		} catch (error) {
			if (error instanceof OAuthError) throw error;
			throw new OAuthError('jwks_unavailable', 'The JWKS is not JSON');
		}
		const keys = new Map<string, KeyObject>();
		for (const jwk of Array.isArray(body?.keys) ? body.keys : []) {
			if (jwk.kty !== 'RSA' || typeof jwk.kid !== 'string') continue;
			if (jwk.alg !== undefined && jwk.alg !== 'RS256') continue;
			if (jwk.use !== undefined && jwk.use !== 'sig') continue;
			try {
				keys.set(jwk.kid, createPublicKey({ key: jwk as any, format: 'jwk' }));
			} catch {
				// a key we cannot read is skipped
			}
		}
		this.keys = keys;
		this.expiresAt = this.now() + (cacheMaxAge(res.headers.get('cache-control')) ?? DEFAULT_MAX_AGE_MS);
	}
}

export interface IdTokenChecks {
	jwks: JwksCache;
	issuers: string[];
	clientId: string;
	nonce: string;
	/** Epoch ms. */
	now: number;
}

const part = (value: string): Record<string, unknown> => {
	try {
		const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
		return parsed;
	} catch {
		throw new OAuthError('invalid_id_token', 'The ID token is not a JWT');
	}
};

/** Verify an ID token; its claims, or an `OAuthError('invalid_id_token')`. */
export async function verifyIdToken(token: unknown, checks: IdTokenChecks): Promise<Record<string, unknown>> {
	const refuse = (why: string) => new OAuthError('invalid_id_token', `ID token refused: ${why}`);
	if (typeof token !== 'string') throw refuse('missing');
	const parts = token.split('.');
	if (parts.length !== 3 || parts.some(p => !/^[A-Za-z0-9_-]*$/.test(p))) throw refuse('not a JWS');
	const header = part(parts[0]);
	if (header.alg !== 'RS256') throw refuse(`alg ${String(header.alg)}`);
	if (typeof header.kid !== 'string' || header.kid === '') throw refuse('no kid');
	const key = await checks.jwks.key(header.kid);
	if (!key) throw refuse('unknown kid');
	const signature = Buffer.from(parts[2], 'base64url');
	if (signature.length === 0 || !verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, signature)) {
		throw refuse('bad signature');
	}
	const claims = part(parts[1]);
	if (typeof claims.iss !== 'string' || !checks.issuers.includes(claims.iss)) throw refuse('issuer');
	const aud = claims.aud;
	const audiences = typeof aud === 'string' ? [aud] : Array.isArray(aud) ? aud : [];
	if (!audiences.includes(checks.clientId)) throw refuse('audience');
	if (audiences.length > 1 && claims.azp !== checks.clientId) throw refuse('azp');
	if (claims.azp !== undefined && claims.azp !== checks.clientId) throw refuse('azp');
	const nowSeconds = checks.now / 1000;
	if (typeof claims.exp !== 'number' || nowSeconds > claims.exp + SKEW_SECONDS) throw refuse('expired');
	if (typeof claims.iat !== 'number' || claims.iat > nowSeconds + SKEW_SECONDS) throw refuse('issued in the future');
	if (!sameValue(claims.nonce, checks.nonce)) throw refuse('nonce');
	if (typeof claims.sub !== 'string' || claims.sub === '' || claims.sub.length > 255) throw refuse('subject');
	return claims;
}
