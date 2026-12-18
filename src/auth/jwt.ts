import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { AuthUser, JWTConfig } from './types';
import { normalizeRoleId } from './normalizeRole';
import { getLogger } from '../http/logger';

/** The one algorithm KratosJS signs and accepts. */
const ALGORITHM = 'HS256' as const;

type TokenPurpose = 'access' | 'refresh' | 'challenge';
const keyCache = new Map<string, string>();

/**
 * A signing key per token type, derived from the configured secret. A token of one type
 * can never verify as another (an access token is not a refresh token), whatever its
 * claims say. Changing the derivation logs every user out once.
 */
function keyFor(secret: string, purpose: TokenPurpose): string {
	const cacheKey = `${purpose}\u0000${secret}`;
	let key = keyCache.get(cacheKey);
	if (!key) {
		key = crypto.createHmac('sha256', secret).update(`kratosjs:jwt:${purpose}`).digest('base64url');
		keyCache.set(cacheKey, key);
	}
	return key;
}

const KNOWN_PLACEHOLDERS = new Set([
	'your-secret-key-change-in-production',
	'change-me',
	'changeme',
	'secret',
	'your-secret-key',
	'your-jwt-secret',
]);

/**
 * Refuse a weak JWT secret in production: shorter than 32 characters, or a placeholder
 * from an example. The secret also derives the media signing keys. Outside production a
 * weak secret only logs a warning.
 */
export function assertStrongSecret(secret: unknown, env: string | undefined = process.env.NODE_ENV): void {
	const problem =
		typeof secret !== 'string' || secret.length === 0
			? 'is missing'
			: KNOWN_PLACEHOLDERS.has(secret.toLowerCase())
				? 'is a placeholder from an example'
				: secret.length < 32
					? `is ${secret.length} characters (use at least 32 random characters, e.g. \`openssl rand -hex 32\`)`
					: null;
	if (!problem) return;
	const message = `[kratosjs] auth({ jwt: { secret } }) ${problem}.`;
	if (env === 'production') throw new Error(message);
	getLogger().warn(`${message} This is refused when NODE_ENV=production.`);
}

/**
 * Generate JWT access token.
 *
 * The **whole serialized user** is encoded (whatever `serializeUser` / `extendUser`
 * produced), so `req.user` on protected routes matches exactly what the login response and
 * `/auth/me` return — no silently-truncated whitelist. Because the payload is signed (not
 * encrypted) and rides on every request, `serializeUser` output must stay identity-sized and
 * non-secret. `role` is normalized to its id (it may arrive as a relation reference).
 */
export function generateAccessToken(user: AuthUser, config: JWTConfig, claims: { sv?: number } = {}): string {
	const role = normalizeRoleId(user.role);
	const payload: Record<string, any> = { ...user, type: 'access-token' };
	if (claims.sv !== undefined) payload.sv = claims.sv;
	// Only carry `role` when there is one (base apps are role-free).
	if (role === undefined) delete payload.role;
	else payload.role = role;

	const expiresIn = config.accessTokenExpiry || '15m';

	return jwt.sign(payload, keyFor(config.secret, 'access'), {
		algorithm: ALGORITHM,
		expiresIn: parseDuration(expiresIn),
	});
}

/**
 * Generate JWT refresh token. `sv` is the user's session version when the app keeps one
 * (`userFields.sessionVersion`): bumping it ends every refresh token issued before.
 */
export function generateRefreshToken(user: AuthUser, config: JWTConfig, claims: { sv?: number } = {}): string {
	const payload: Record<string, any> = {
		id: user.id,
		type: 'refresh-token',
	};
	if (claims.sv !== undefined) payload.sv = claims.sv;

	const expiresIn = config.refreshTokenExpiry || '7d';

	return jwt.sign(payload, keyFor(config.secret, 'refresh'), {
		algorithm: ALGORITHM,
		expiresIn: parseDuration(expiresIn),
	});
}

/**
 * Verify and decode access token
 */
export function verifyAccessToken(token: string, secret: string): AuthUser | null {
	try {
		const decoded = jwt.verify(token, keyFor(secret, 'access'), { algorithms: [ALGORITHM] }) as any;

		if (decoded.type !== 'access-token') {
			return null;
		}

		// Return the whole encoded user, dropping only the token bookkeeping claims.
		const { type, iat, exp, nbf, sv, ...user } = decoded;
		return user as AuthUser;
	} catch (error) {
		return null;
	}
}

/**
 * Verify and decode refresh token
 */
export function verifyRefreshToken(token: string, secret: string): { userId: string; sv?: number } | null {
	try {
		const decoded = jwt.verify(token, keyFor(secret, 'refresh'), { algorithms: [ALGORITHM] }) as any;

		if (decoded.type !== 'refresh-token') {
			return null;
		}

		return {
			userId: decoded.id,
			...(typeof decoded.sv === 'number' ? { sv: decoded.sv } : {}),
		};
	} catch (error) {
		return null;
	}
}

/**
 * Payload carried by a short-lived challenge ("half-authenticated continuation") token.
 * Issued after credentials are verified but before any auth cookie is set, while one or
 * more challenges (e.g. a one-time code) are still pending. It is returned in the response body so the
 * client can echo it back to `/auth/challenge` — it is NOT a session credential.
 */
export interface ChallengePayload {
	/** Authenticated user id (challenges still pending). */
	userId: string;
	/** Provider name that authenticated the credentials. */
	provider: string;
	/** Ordered list of challenge types still to satisfy; index 0 is the active one. */
	pending: string[];
	/** Expiry (seconds since epoch), present on verified tokens. */
	exp?: number;
}

/**
 * Generate a short-lived challenge continuation token (5 minutes unless the step asks for
 * another lifetime, 60 to 3600 seconds).
 */
export function generateChallengeToken(payload: ChallengePayload, config: JWTConfig, ttlSeconds = 300): string {
	const seconds = Math.min(3600, Math.max(60, Math.floor(Number.isFinite(ttlSeconds) ? ttlSeconds : 300)));
	// A random id makes every token unique: attempt counters and the used-token record are
	// keyed by the token, and two logins in the same second would otherwise share one.
	return jwt.sign({ ...payload, type: 'challenge' }, keyFor(config.secret, 'challenge'), {
		algorithm: ALGORITHM,
		expiresIn: seconds,
		jwtid: crypto.randomBytes(16).toString('base64url'),
	});
}

/**
 * Verify and decode a challenge token. Returns null if invalid, expired, or not a
 * challenge token — guaranteeing it can never be mistaken for an access token.
 */
export function verifyChallengeToken(token: string, secret: string): ChallengePayload | null {
	try {
		const decoded = jwt.verify(token, keyFor(secret, 'challenge'), { algorithms: [ALGORITHM] }) as any;

		if (decoded.type !== 'challenge') {
			return null;
		}

		return {
			userId: decoded.userId,
			provider: decoded.provider,
			pending: decoded.pending ?? [],
			exp: decoded.exp,
		};
	} catch (error) {
		return null;
	}
}

const UNIT_SECONDS: Record<string, number> = {
	ms: 0.001,
	msec: 0.001,
	millisecond: 0.001,
	milliseconds: 0.001,
	s: 1,
	sec: 1,
	secs: 1,
	second: 1,
	seconds: 1,
	m: 60,
	min: 60,
	mins: 60,
	minute: 60,
	minutes: 60,
	h: 3600,
	hr: 3600,
	hrs: 3600,
	hour: 3600,
	hours: 3600,
	d: 86400,
	day: 86400,
	days: 86400,
	w: 604800,
	week: 604800,
	weeks: 604800,
	y: 31557600,
	yr: 31557600,
	yrs: 31557600,
	year: 31557600,
	years: 31557600,
};

/**
 * Parse a token lifetime the way `jsonwebtoken` does: a number of seconds, or a string
 * such as `'15m'`, `'12h'`, `'7d'`, `'2w'`, `'1y'`, `'90 days'` (a bare number in a
 * string is milliseconds, as in `ms`). Returns whole seconds; throws on anything else,
 * so a typo fails at start instead of issuing a token and a cookie with different lives.
 */
export function parseDuration(input: string | number): number {
	if (typeof input === 'number' && Number.isFinite(input) && input > 0) return Math.floor(input);
	const match = String(input)
		.trim()
		.toLowerCase()
		.match(/^(\d+(?:\.\d+)?)\s*([a-z]*)$/);
	if (match) {
		const value = parseFloat(match[1]);
		const unit = match[2] === '' ? 'ms' : match[2];
		const factor = UNIT_SECONDS[unit];
		if (factor !== undefined) {
			const seconds = Math.floor(value * factor);
			if (seconds > 0) return seconds;
		}
	}
	throw new Error(`[kratosjs] Invalid token lifetime "${input}" (use e.g. '15m', '12h', '7d', '2w')`);
}

/**
 * Get token expiration time in seconds (see {@link parseDuration}).
 */
export function getTokenExpiration(expiryString: string): number {
	return parseDuration(expiryString);
}
