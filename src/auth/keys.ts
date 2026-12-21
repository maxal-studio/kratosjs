/**
 * The auth secret and the keys derived from it (plan section 3, "Keys and rotation").
 *
 * `auth({ secret })` takes one secret or `[current, ...previous]`. Every key is
 * `HMAC-SHA256(secret, "kratosjs:key:<purpose>")`, byte-identical to 4.x's
 * `panel.deriveKey(purpose)` for the current secret, so keys other code derived (the 2FA
 * plugin's `deriveKey('2fa-secrets')`) keep matching. New MACs use the current secret;
 * verification also accepts the previous ones, so rotating the secret signs nobody out
 * until the previous one is dropped.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { getLogger } from '../http/logger.js';

const KNOWN_PLACEHOLDERS = new Set([
	'your-secret-key-change-in-production',
	'change-me',
	'changeme',
	'secret',
	'your-secret-key',
	'your-jwt-secret',
]);

/**
 * Refuse a weak auth secret in production: missing, shorter than 32 characters, or a
 * placeholder from an example. Outside production a weak secret only logs a warning.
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
	const message = `[kratosjs] auth({ secret }) ${problem}.`;
	if (env === 'production') throw new Error(message);
	getLogger().warn(`${message} This is refused when NODE_ENV=production.`);
}

/** `HMAC-SHA256(secret, "kratosjs:key:<purpose>")`: the 4.x `deriveKey`, unchanged. */
export function deriveKeyFromSecret(secret: string, purpose: string): Buffer {
	if (!purpose) throw new Error('[kratosjs] deriveKey() needs a purpose.');
	return createHmac('sha256', secret).update(`kratosjs:key:${purpose}`).digest();
}

/** Constant-time string comparison. */
export function safeEqual(a: string, b: string): boolean {
	const x = Buffer.from(a);
	const y = Buffer.from(b);
	return x.length === y.length && timingSafeEqual(x, y);
}

/** The secrets of `auth({ secret })`, current first, and MACs keyed by purpose. */
export class AuthKeys {
	readonly secrets: readonly string[];
	private readonly cache = new Map<string, Buffer[]>();

	constructor(secret: string | readonly string[]) {
		const list = (Array.isArray(secret) ? [...secret] : [secret]) as unknown[];
		if (list.length === 0) throw new Error('[kratosjs] auth({ secret }) needs at least one secret.');
		for (const value of list) assertStrongSecret(value);
		this.secrets = list as string[];
	}

	/** The current secret's key for `purpose`. */
	key(purpose: string): Buffer {
		return this.keys(purpose)[0];
	}

	/** Every secret's key for `purpose`, current first. */
	keys(purpose: string): Buffer[] {
		let keys = this.cache.get(purpose);
		if (!keys) {
			keys = this.secrets.map(secret => deriveKeyFromSecret(secret, purpose));
			this.cache.set(purpose, keys);
		}
		return keys;
	}

	/** `HMAC(key(purpose), data)`, base64url, with the current secret. */
	mac(purpose: string, data: string): string {
		return createHmac('sha256', this.key(purpose)).update(data).digest('base64url');
	}

	/** The MAC of `data` under every secret, current first (lookups by a keyed hash). */
	macs(purpose: string, data: string): string[] {
		return this.keys(purpose).map(key => createHmac('sha256', key).update(data).digest('base64url'));
	}

	/** Whether `mac` is the MAC of `data` under any secret (constant time per secret). */
	verify(purpose: string, data: string, mac: unknown): boolean {
		if (typeof mac !== 'string' || mac.length === 0) return false;
		let ok = false;
		for (const expected of this.macs(purpose, data)) ok = safeEqual(expected, mac) || ok;
		return ok;
	}
}
