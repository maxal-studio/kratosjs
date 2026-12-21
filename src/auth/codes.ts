/**
 * One-time codes and links (email codes, password reset, email change), on the auth store's
 * `codes` (G1a) and `counters`.
 *
 * - The address is NFKC-normalised, trimmed and lowercased, then keyed:
 *   `HMAC(deriveKey('auth:codes'), purpose + address)`; the code is stored as an HMAC too, so a
 *   database read gives neither the addresses nor the codes.
 * - The store allows `maxAttempts` wrong answers per code and keeps them when a new code is
 *   put; that alone still allows new guesses after each expiry, so the method also caps
 *   failed verifications per address and per IP in a day, and sends per address and per IP,
 *   on `store.counters`. A new code resets none of these.
 * - Codes are keyed by the current secret only: rotating the secret voids codes in flight.
 */
import { randomInt } from 'node:crypto';
import type { RateLimitStore } from '../http/rateLimit.js';
import type { AuthKeys } from './keys.js';
import { parseDuration } from './duration.js';

/** The form an address is compared in: NFKC, trimmed, lowercased. */
export function normalizeAddress(email: string): string {
	return email.normalize('NFKC').trim().toLowerCase();
}

/**
 * An address a code or a link may be mailed to: one `@`, no spaces, and none of the characters
 * a mail header gives a meaning to (`<>()[]\\,;:"`), so a mailer can't read it as a list or a
 * display name with another address in it.
 */
export const ADDRESS = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+$/;

/** A random numeric code of `length` digits (leading zeros kept). */
export function numericCode(length: number): string {
	let out = '';
	for (let i = 0; i < length; i++) out += String(randomInt(10));
	return out;
}

const BASE62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** A random base62 token (reset links). */
export function randomToken(length = 40): string {
	let out = '';
	for (let i = 0; i < length; i++) out += BASE62[randomInt(BASE62.length)];
	return out;
}

/** The store keys of a code: the address key and the code's hash. */
export function codeKeys(keys: AuthKeys, purpose: string, subject: string, code?: string) {
	const keyHash = keys.mac('auth:codes', `${purpose}\u0000${subject}`);
	return {
		keyHash,
		codeHash: code === undefined ? '' : keys.mac('auth:codes', `${purpose}\u0000${subject}\u0000${code}`),
	};
}

/** Cross-code limits of a code method. */
export interface CodeLimits {
	/** Failed verifications per address in `failureWindow`. Default 10. */
	failuresPerAddress?: number;
	/** Failed verifications per IP in `failureWindow`. Default 50. */
	failuresPerIp?: number;
	/** Default `'24h'`. */
	failureWindow?: string | number;
	/** Codes sent per address in `sendWindow`. Default 5. */
	sendsPerAddress?: number;
	/** Codes sent per IP in `sendWindow`. Default 20. */
	sendsPerIp?: number;
	/** Default `'1h'`. */
	sendWindow?: string | number;
}

export interface ResolvedCodeLimits {
	failuresPerAddress: number;
	failuresPerIp: number;
	failureWindowMs: number;
	sendsPerAddress: number;
	sendsPerIp: number;
	sendWindowMs: number;
}

const positive = (value: number | undefined, fallback: number, what: string): number => {
	if (value === undefined) return fallback;
	if (!Number.isInteger(value) || value < 1) throw new Error(`[kratosjs] ${what} must be a positive integer.`);
	return value;
};

export function resolveCodeLimits(limits: CodeLimits = {}, where: string): ResolvedCodeLimits {
	return {
		failuresPerAddress: positive(limits.failuresPerAddress, 10, `${where} limits.failuresPerAddress`),
		failuresPerIp: positive(limits.failuresPerIp, 50, `${where} limits.failuresPerIp`),
		failureWindowMs: parseDuration(limits.failureWindow ?? '24h') * 1000,
		sendsPerAddress: positive(limits.sendsPerAddress, 5, `${where} limits.sendsPerAddress`),
		sendsPerIp: positive(limits.sendsPerIp, 20, `${where} limits.sendsPerIp`),
		sendWindowMs: parseDuration(limits.sendWindow ?? '1h') * 1000,
	};
}

/** The counters of one code purpose (`email-code`, `password-reset`, ...). */
export class CodeCounters {
	constructor(
		private readonly prefix: string,
		private readonly limits: ResolvedCodeLimits,
		private readonly counters: RateLimitStore,
	) {}

	private failKeys(keyHash: string, ip: string | undefined) {
		return [
			{ key: `${this.prefix}:fail:addr:${keyHash}`, max: this.limits.failuresPerAddress },
			...(ip ? [{ key: `${this.prefix}:fail:ip:${ip}`, max: this.limits.failuresPerIp }] : []),
		];
	}

	/** Whether the address (or the IP) used up its failures: the retry-after in seconds, or null. */
	async blocked(keyHash: string, ip: string | undefined): Promise<number | null> {
		for (const { key, max } of this.failKeys(keyHash, ip)) {
			const entry = await this.counters.get(key);
			if (entry && entry.count >= max) return Math.max(1, (entry.resetAt - Date.now()) / 1000);
		}
		return null;
	}

	/** Count a failed verification (a wrong, expired, locked or missing code). */
	async failed(keyHash: string, ip: string | undefined): Promise<void> {
		for (const { key } of this.failKeys(keyHash, ip))
			await this.counters.increment(key, this.limits.failureWindowMs);
	}

	/** Count a send; the retry-after in seconds when it is over a cap, else null. */
	async send(keyHash: string, ip: string | undefined): Promise<number | null> {
		const keys = [
			{ key: `${this.prefix}:send:addr:${keyHash}`, max: this.limits.sendsPerAddress },
			...(ip ? [{ key: `${this.prefix}:send:ip:${ip}`, max: this.limits.sendsPerIp }] : []),
		];
		for (const { key, max } of keys) {
			const entry = await this.counters.increment(key, this.limits.sendWindowMs);
			if (entry.count > max) return Math.max(1, (entry.resetAt - Date.now()) / 1000);
		}
		return null;
	}
}

/** Run `task` after the answer is sent (a mailer's speed must not tell who has an account). */
export function afterResponse(task: () => unknown, onError: (error: unknown) => void): void {
	setImmediate(() => {
		Promise.resolve().then(task).catch(onError);
	});
}
