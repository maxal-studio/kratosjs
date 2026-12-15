import crypto from 'crypto';

/**
 * CSRF tokens for view routes (double-submit cookie). With a secret the token is
 * `<random>.<signature>`: a cookie planted from another subdomain ("cookie tossing")
 * has no valid signature, so it can't be paired with a header the attacker chose.
 */
export function mintCsrfToken(secret?: string): string {
	const nonce = crypto.randomBytes(32).toString('hex');
	return secret ? `${nonce}.${sign(nonce, secret)}` : nonce;
}

/** Whether a cookie token was minted with `secret` (always true without a secret). */
export function isCsrfTokenSigned(token: string | undefined, secret?: string): boolean {
	if (!token) return false;
	if (!secret) return true;
	const dot = token.lastIndexOf('.');
	if (dot <= 0) return false;
	return safeEqual(token.slice(dot + 1), sign(token.slice(0, dot), secret));
}

/**
 * Verify a submitted token against the cookie: they must match, and with a secret the
 * cookie must carry a valid signature.
 */
export function verifyCsrfToken(
	cookieToken: string | undefined,
	headerToken: string | undefined,
	secret?: string,
): boolean {
	if (!cookieToken || !headerToken) {
		return false;
	}
	if (!safeEqual(cookieToken, headerToken)) return false;
	return isCsrfTokenSigned(cookieToken, secret);
}

function sign(nonce: string, secret: string): string {
	return crypto.createHmac('sha256', secret).update(`kratosjs:csrf:${nonce}`).digest('base64url');
}

function safeEqual(a: string, b: string): boolean {
	const x = Buffer.from(a);
	const y = Buffer.from(b);
	return x.length === y.length && crypto.timingSafeEqual(x, y);
}
