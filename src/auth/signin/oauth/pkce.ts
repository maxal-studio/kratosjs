/**
 * PKCE (RFC 7636, S256 only), `state` and `nonce` values for the OAuth flows. All are 32
 * random bytes, base64url (43 characters).
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** A random 32-byte value, base64url. */
export function randomValue(): string {
	return randomBytes(32).toString('base64url');
}

/** A PKCE verifier and its S256 challenge. */
export function createPkce(): { verifier: string; challenge: string } {
	const verifier = randomValue();
	return { verifier, challenge: pkceChallenge(verifier) };
}

/** `BASE64URL(SHA256(verifier))`. */
export function pkceChallenge(verifier: string): string {
	return createHash('sha256').update(verifier).digest('base64url');
}

/** Constant-time comparison of two strings (false when either is not a string). */
export function sameValue(a: unknown, b: unknown): boolean {
	if (typeof a !== 'string' || typeof b !== 'string') return false;
	const x = Buffer.from(a);
	const y = Buffer.from(b);
	return x.length === y.length && timingSafeEqual(x, y);
}

/** An OAuth failure with the code the callback redirects with (`?kratos_auth_error=<code>`). */
export class OAuthError extends Error {
	constructor(
		readonly code: string,
		message: string = code,
	) {
		super(message);
		this.name = 'OAuthError';
	}
}
