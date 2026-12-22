/**
 * `password()`: email + password sign-in (plan section 3, "Passwords").
 *
 * - bcrypt, cost 12 by default; a stored hash of a lower cost is rehashed on a good sign-in.
 * - A password over 72 bytes is refused (bcrypt reads only the first 72).
 * - An unknown email still verifies against a dummy hash, so the answer takes as long.
 * - The email is compared case-insensitively, and the password field is loaded even when it is
 *   `lazy: true` (the user source does both: Gamnoid #28).
 * - Failed attempts are counted per email and per IP in the auth store's counters (database):
 *   a memory rate-limit store or a Redis outage never multiplies or disables them.
 * - The user's password factor budget (`factorAttempts`) is spent too; an unknown email spends
 *   one of its own, so its answers (401, then 429) are a known account's.
 */
import crypto from 'node:crypto';
import { getRounds } from 'bcryptjs';
import { hashPassword, verifyPassword } from '../password.js';
import { resolveLoginAttemptLimits, type LoginAttemptLimits } from '../../http/rateLimit.js';
import { t } from '../../i18n/serverT.js';
import { getLogger } from '../../http/logger.js';
import { defineSignInMethod, SignInRefusal, type SignInMethod } from '../methods.js';

export interface PasswordOptions {
	/** bcrypt cost for new hashes. Default 12 (4 to 31; tests use 4). */
	cost?: number;
	/** The session guards it signs into. Default: every session guard. */
	guards?: string[];
	/**
	 * Failed sign-ins allowed per email (default 10) and per IP (default 100) in 15 minutes,
	 * or `false`. Default: `auth({ loginAttempts })`.
	 */
	limits?: LoginAttemptLimits | false;
	/**
	 * Replace the lookup and the password check (an external identity store, say): return the
	 * raw user, or null. The limits, the 72-byte rule, `canSignIn` and the challenges still
	 * apply; no rehash happens.
	 */
	validateCredentials?: (email: string, password: string) => Promise<unknown | null>;
	/** The method's name. Default `'password'` (also answers to `'email'`, the 4.x name). @internal */
	name?: string;
}

export const MAX_PASSWORD_BYTES = 72;

const dummyHashes = new Map<number, Promise<string>>();
function dummyHash(cost: number): Promise<string> {
	let hash = dummyHashes.get(cost);
	if (!hash) {
		hash = hashPassword(crypto.randomBytes(18).toString('base64url'), cost);
		dummyHashes.set(cost, hash);
	}
	return hash;
}

function roundsOf(hash: string): number | undefined {
	try {
		return getRounds(hash);
	} catch {
		return undefined;
	}
}

const PASSWORD_METHOD = Symbol.for('kratosjs.passwordMethod');

/** Whether a method is a `password()` method (the 4.x `loginAttempts` default applies to it). @internal */
export function isPasswordMethod(method: unknown): method is SignInMethod & { configureLimits(l: unknown): void } {
	return !!method && typeof method === 'object' && (method as any)[PASSWORD_METHOD] === true;
}

/** Email and password sign-in. See the file comment. */
export function password(options: PasswordOptions = {}): SignInMethod {
	const cost = options.cost ?? 12;
	if (!Number.isInteger(cost) || cost < 4 || cost > 31) {
		throw new Error('[kratosjs] password({ cost }) must be an integer from 4 to 31.');
	}
	let limits = options.limits === false ? null : resolveLoginAttemptLimits(options.limits || {});
	let limitsFromOptions = options.limits !== undefined;

	const method = defineSignInMethod({
		name: options.name ?? 'password',
		aliases: options.name === 'email' ? ['password'] : ['email'],
		...(options.guards ? { guards: options.guards } : {}),
		button: { label: 'Sign in with Email', icon: 'Mail', type: 'credentials', fields: ['email', 'password'] },
		async authenticate({ credentials, req, users, counters, factors }) {
			const { email, password: plain } = credentials as { email?: unknown; password?: unknown };
			if (typeof email !== 'string' || email.trim() === '' || typeof plain !== 'string' || plain === '') {
				throw new SignInRefusal(400, t('core:auth.credentials_required'), {
					code: 'credentials_required',
					reason: 'bad_request',
				});
			}
			if (Buffer.byteLength(plain, 'utf8') > MAX_PASSWORD_BYTES) {
				throw new SignInRefusal(400, t('core:auth.password_too_long'), {
					code: 'password_too_long',
					reason: 'password_too_long',
				});
			}
			if (!options.validateCredentials && (!users.findForSignIn || !users.passwordHashOf)) {
				throw new Error(`[kratosjs] password(): the user source "${users.name}" has no password lookup.`);
			}

			// Counted before the check (parallel attempts can't all slip through); a success takes it back
			const identity = crypto
				.createHash('sha256')
				.update(`${users.name}\u0000${email.trim().toLowerCase()}`)
				.digest('base64url');
			const keys = limits
				? [
						{ key: `login:id:${identity}`, max: limits.perIdentifier },
						...(req.ip ? [{ key: `login:ip:${req.ip}`, max: limits.perIp }] : []),
					]
				: [];
			for (const { key, max } of keys) {
				const entry = await counters.increment(key, limits!.windowMs);
				if (entry.count > max) {
					throw new SignInRefusal(429, t('core:auth.too_many_attempts'), {
						code: 'too_many_attempts',
						reason: 'rate_limited',
						retryAfter: (entry.resetAt - Date.now()) / 1000,
					});
				}
			}

			let user: unknown;
			let hash: string | undefined;
			let ok: boolean;
			if (options.validateCredentials) {
				user = await options.validateCredentials(email, plain);
				ok = !!user;
			} else {
				user = await users.findForSignIn!(email);
				// The password's budget is the user's, shared with POST /auth/confirm (Gamnoid #38);
				// `loginAttempts: false` turns it off for sign-in too. An unknown email spends a
				// budget of its own (keyed by the address): with `loginAttempts.perIdentifier` above
				// `factorAttempts.max`, a 429 must not tell which addresses have an account
				const budget = limits ? factors : undefined;
				const budgetId = user ? users.idOf(user) : `unknown:${identity}`;
				// Reserved before the check: parallel wrong passwords can't each find the budget open
				const blocked = budget ? await budget.reserve('password', users.name, budgetId) : null;
				if (blocked !== null) {
					throw new SignInRefusal(429, t('core:auth.too_many_attempts'), {
						code: 'too_many_attempts',
						reason: 'rate_limited',
						...(user ? { userId: users.idOf(user) } : {}),
						retryAfter: blocked,
					});
				}
				hash = user ? (users.passwordHashOf!(user) ?? undefined) : undefined;
				const check = users.verifyPassword ?? verifyPassword;
				ok = hash ? await check(plain, hash) : (await verifyPassword(plain, await dummyHash(cost)), false);
				// A wrong password was counted by the reservation
				if (budget && ok) await budget.succeeded('password', users.name, budgetId);
			}
			if (!user || !ok) {
				throw new SignInRefusal(401, t('core:auth.invalid_credentials'), {
					code: 'invalid_credentials',
					reason: 'invalid_credentials',
					...(user ? { userId: users.idOf(user) } : {}),
				});
			}

			if (limits) {
				await counters.reset(keys[0].key);
				if (keys[1]) await counters.decrement?.(keys[1].key);
			}

			// A hash of a lower cost is replaced (bcrypt hashes only: a custom check keeps its own)
			const rounds = hash && !users.verifyPassword && !options.validateCredentials ? roundsOf(hash) : undefined;
			if (rounds !== undefined && rounds < cost && users.setPasswordHash && users.rehash !== false) {
				try {
					await users.setPasswordHash(user, await hashPassword(plain, cost));
				} catch (error) {
					getLogger().warn('[kratosjs] password(): could not rehash a password', { error });
				}
			}
			return user;
		},
	});
	return Object.assign(Object.create(null), method, {
		[PASSWORD_METHOD]: true,
		/** Take `auth({ loginAttempts })` unless the method was given its own limits. */
		configureLimits(value: LoginAttemptLimits | false | undefined) {
			if (limitsFromOptions || value === undefined) return;
			limits = value === false ? null : resolveLoginAttemptLimits(value);
			limitsFromOptions = true;
		},
	});
}
