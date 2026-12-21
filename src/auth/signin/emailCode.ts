/**
 * `emailCode({ send })`: passwordless sign-in with a one-time code mailed to the address
 * (Gamnoid #1; plan section 3, "Sign-in methods").
 *
 * 1. `POST /auth/email-code { email, guard? }` (login CSRF: the pre-session token and a
 *    same-site Origin) stores a code for the address and answers `{ status: 'sent' }` for
 *    every address, known or not. The mail goes out after the answer, so neither the answer nor
 *    its timing tells who has an account. Sends are capped per address and per IP.
 * 2. `POST /auth/login { provider: 'emailCode', email, code }` consumes the code atomically: 5
 *    tries per code, and failed verifications capped per address (10 a day) and per IP (50 a
 *    day) across codes (a new code resets nothing). Then, as for every method, `canSignIn`, the
 *    hooks and **the guard's challenges** (2FA) before the session.
 *
 * The same codes confirm a signed-in user (`POST /auth/confirm/start { method: 'emailCode' }`,
 * then `POST /auth/confirm { method: 'emailCode', payload: { code } }`): the confirm method for
 * users without a password.
 */
import type { KratosRequest } from '../../http/types.js';
import { BadRequestError, HttpError } from '../../http/HttpError.js';
import { t } from '../../i18n/serverT.js';
import { getLogger } from '../../http/logger.js';
import { defineSignInMethod, SignInRefusal, type SignInMethod } from '../methods.js';
import type { BoundUserSource } from '../users.js';
import type { AuthUser } from '../types.js';
import type { AuthKeys } from '../keys.js';
import type { AuthStore } from '../store/types.js';
import type { ConfirmMethod } from '../freshAuth.js';
import { parseDuration } from '../duration.js';
import {
	afterResponse,
	CodeCounters,
	codeKeys,
	normalizeAddress,
	numericCode,
	resolveCodeLimits,
	type CodeLimits,
	type ResolvedCodeLimits,
} from '../codes.js';

/** The mail `emailCode({ send })` sends. */
export interface EmailCodeMessage {
	/** The address (normalised: trimmed, lowercased). */
	to: string;
	/** The code, digits only. */
	code: string;
	expiresAt: Date;
	/** The user it signs in (the raw user of the source), or null for a new address (`onNewUser`). */
	user: unknown | null;
	/** The guard being signed into. */
	guard: string;
	/** `'sign_in'`, or `'confirm'` when a signed-in user confirms who they are. */
	purpose: 'sign_in' | 'confirm';
}

export interface EmailCodeOptions {
	/** Send the code (your mailer). Called after the answer; a failure is logged. */
	send: (message: EmailCodeMessage) => void | Promise<void>;
	/** Digits in a code. Default 6 (4 to 10). */
	length?: number;
	/** How long a code works. Default `'10m'` (at most 1 hour). */
	ttl?: string | number;
	/** Wrong answers per code. Default 5. */
	maxAttempts?: number;
	/** Caps across codes (failed verifications and sends, per address and per IP). */
	limits?: CodeLimits;
	/**
	 * An address with no user: create one (a sign-up), or return null. Called only when the
	 * code is right. Without it, unknown addresses get no mail (and the same answer).
	 */
	onNewUser?: (
		email: string,
		ctx: { guard: string; users: BoundUserSource; req: KratosRequest },
	) => Promise<unknown | null>;
	/** The session guards it signs into. Default: every session guard. */
	guards?: string[];
	/** The method's name. Default `'emailCode'`. */
	name?: string;
	/** The button label. */
	label?: string;
}

/** What the routes and the confirm method need from the auth runtime. @internal */
export interface CodeRuntime {
	keys: AuthKeys;
	store: AuthStore;
	now(): number;
}

/** The internals of an `emailCode()` method. @internal */
export interface EmailCodeInternals {
	kind: 'emailCode';
	options: EmailCodeOptions;
	length: number;
	ttlMs: number;
	maxAttempts: number;
	limits: ResolvedCodeLimits;
	/** `POST /auth/email-code`. */
	request(rt: CodeRuntime, req: KratosRequest, guard: string, users: BoundUserSource, email: unknown): Promise<void>;
	/** The confirm method (`emailCode`) for a guard's users. */
	confirmMethod(rt: CodeRuntime, guardsOf: () => string[]): ConfirmMethod;
}

const INTERNALS = Symbol.for('kratosjs.emailCodeMethod');

/** The internals of an `emailCode()` method, or undefined. @internal */
export function emailCodeInternals(method: unknown): EmailCodeInternals | undefined {
	return method && typeof method === 'object' ? (method as any)[INTERNALS] : undefined;
}

const signInPurpose = (source: string) => `email-code:${source}`;
const confirmPurpose = (source: string) => `email-code:confirm:${source}`;
const ADDRESS = /^[^\s@]+@[^\s@]+$/;

/** Passwordless sign-in with a mailed one-time code. See the file comment. */
export function emailCode(options: EmailCodeOptions): SignInMethod {
	if (!options || typeof options.send !== 'function') {
		throw new Error('[kratosjs] emailCode({ send }) needs a send function (your mailer).');
	}
	const length = options.length ?? 6;
	if (!Number.isInteger(length) || length < 4 || length > 10) {
		throw new Error('[kratosjs] emailCode({ length }) must be an integer from 4 to 10.');
	}
	const ttlMs = parseDuration(options.ttl ?? '10m') * 1000;
	if (!(ttlMs > 0) || ttlMs > 3600_000) throw new Error('[kratosjs] emailCode({ ttl }) must be at most 1 hour.');
	const maxAttempts = options.maxAttempts ?? 5;
	if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
		throw new Error('[kratosjs] emailCode({ maxAttempts }) must be a positive integer.');
	}
	const limits = resolveCodeLimits(options.limits, 'emailCode()');
	const name = options.name ?? 'emailCode';
	const logError = (error: unknown) => getLogger().error('[kratosjs] emailCode(): sending a code failed', { error });

	const internals: EmailCodeInternals = {
		kind: 'emailCode',
		options,
		length,
		ttlMs,
		maxAttempts,
		limits,
		async request(rt, req, guard, users, email) {
			if (typeof email !== 'string' || email.trim() === '') {
				throw new BadRequestError(t('core:auth.email_required'), { code: 'email_required' });
			}
			const address = normalizeAddress(email);
			if (address.length > 254 || !ADDRESS.test(address)) {
				throw new BadRequestError(t('core:auth.email_invalid'), { code: 'email_invalid' });
			}
			if (!users.findForSignIn) {
				throw new Error(`[kratosjs] emailCode(): the user source "${users.name}" cannot find users by email.`);
			}
			const purpose = signInPurpose(users.name);
			const { keyHash } = codeKeys(rt.keys, purpose, address);
			const counters = new CodeCounters('email-code', limits, rt.store.counters);
			const retryAfter = await counters.send(keyHash, req.ip);
			if (retryAfter !== null) {
				throw new HttpError(429, t('core:auth.too_many_attempts'), {
					code: 'too_many_attempts',
					headers: { 'Retry-After': String(Math.ceil(retryAfter)) },
				});
			}
			// The same work for every address: look up, store a code; only the mail differs
			const user = await users.findForSignIn(address);
			const code = numericCode(length);
			const expiresAt = new Date(rt.now() + ttlMs);
			await rt.store.codes.put({
				purpose,
				keyHash,
				codeHash: codeKeys(rt.keys, purpose, address, code).codeHash,
				expiresAt,
				maxAttempts,
			});
			if (user || options.onNewUser) {
				afterResponse(
					() => options.send({ to: address, code, expiresAt, user: user ?? null, guard, purpose: 'sign_in' }),
					logError,
				);
			}
		},
		confirmMethod(rt, guardsOf) {
			const purposeOf = (source: string) => confirmPurpose(source);
			return {
				name,
				isAvailable: (user, ctx) =>
					typeof user.email === 'string' && user.email.includes('@') && guardsOf().includes(ctx.guard),
				start: async (user: AuthUser, ctx) => {
					const purpose = purposeOf(ctx.userSource);
					const { keyHash } = codeKeys(rt.keys, purpose, String(user.id));
					const counters = new CodeCounters('email-code', limits, rt.store.counters);
					const retryAfter = await counters.send(keyHash, ctx.req.ip);
					if (retryAfter !== null) {
						throw new HttpError(429, t('core:auth.too_many_attempts'), {
							code: 'too_many_attempts',
							headers: { 'Retry-After': String(Math.ceil(retryAfter)) },
						});
					}
					const code = numericCode(length);
					const expiresAt = new Date(rt.now() + ttlMs);
					await rt.store.codes.put({
						purpose,
						keyHash,
						codeHash: codeKeys(rt.keys, purpose, String(user.id), code).codeHash,
						expiresAt,
						maxAttempts,
					});
					const to = normalizeAddress(String(user.email));
					afterResponse(
						() => options.send({ to, code, expiresAt, user, guard: ctx.guard, purpose: 'confirm' }),
						logError,
					);
					return { status: 'sent' };
				},
				verify: async (user, payload, ctx) => {
					const code = (payload as { code?: unknown } | null)?.code;
					if (typeof code !== 'string' || code === '') return false;
					const purpose = purposeOf(ctx.userSource);
					const subject = String(user.id);
					const { keyHash, codeHash } = codeKeys(rt.keys, purpose, subject, code.trim());
					return (await rt.store.codes.consume(purpose, keyHash, codeHash, new Date(rt.now()))) === 'ok';
				},
			};
		},
	};

	const method = defineSignInMethod({
		name,
		...(options.guards ? { guards: options.guards } : {}),
		button: {
			label: options.label ?? 'Sign in with an email code',
			icon: 'Mail',
			type: 'email_code',
			fields: ['email', 'code'],
		},
		async authenticate({ credentials, req, guard, users, store, keys, now }) {
			const { email, code } = credentials as { email?: unknown; code?: unknown };
			if (typeof email !== 'string' || email.trim() === '' || typeof code !== 'string' || code.trim() === '') {
				throw new SignInRefusal(400, t('core:auth.code_required'), {
					code: 'credentials_required',
					reason: 'bad_request',
				});
			}
			if (!users.findForSignIn) {
				throw new Error(`[kratosjs] emailCode(): the user source "${users.name}" cannot find users by email.`);
			}
			const address = normalizeAddress(email);
			const purpose = signInPurpose(users.name);
			const { keyHash, codeHash } = codeKeys(keys, purpose, address, code.trim());
			const counters = new CodeCounters('email-code', limits, store.counters);
			const blocked = await counters.blocked(keyHash, req.ip);
			if (blocked !== null) {
				throw new SignInRefusal(429, t('core:auth.too_many_attempts'), {
					code: 'too_many_attempts',
					reason: 'rate_limited',
					retryAfter: blocked,
				});
			}
			const result = await store.codes.consume(purpose, keyHash, codeHash, new Date(now));
			if (result !== 'ok') {
				await counters.failed(keyHash, req.ip);
				if (result === 'locked') {
					throw new SignInRefusal(429, t('core:auth.code_locked'), {
						code: 'code_locked',
						reason: 'rate_limited',
					});
				}
				throw new SignInRefusal(401, t('core:auth.invalid_code'), {
					code: 'invalid_code',
					reason: 'invalid_credentials',
				});
			}
			const user =
				(await users.findForSignIn(address)) ??
				(options.onNewUser ? await options.onNewUser(address, { guard, users, req }) : null);
			if (!user) {
				throw new SignInRefusal(401, t('core:auth.invalid_code'), {
					code: 'invalid_code',
					reason: 'invalid_credentials',
				});
			}
			return user;
		},
	});
	return Object.freeze(Object.assign({}, method, { [INTERNALS]: internals }));
}
