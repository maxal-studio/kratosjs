/**
 * `passwordReset({ send })` (plan section 3, H7): "forgot my password", and confirmed email
 * changes.
 *
 * - `POST /auth/password-reset { email, guard? }` (login CSRF): a single-use token (40 base62
 *   characters, at most 30 minutes) for the address, mailed after the answer; the same answer
 *   for unknown addresses. Sends are capped per address and per IP.
 * - `POST /auth/password-reset/confirm { email, token, password, guard? }` (login CSRF): the new
 *   password (8 characters to 72 bytes) replaces the old one, **every session and token of the
 *   user is revoked**, the account is told (`password_changed`), and nobody is signed in: the
 *   next sign-in runs the guard's challenges (2FA) as usual. Wrong tokens count against the
 *   address and the IP across tokens.
 * - `POST /auth/email-change { email }` (session, CSRF, fresh auth): a token mailed to the new
 *   address; `POST /auth/email-change/confirm { email, token }` (session, CSRF) changes it,
 *   tells the old address (`email_changed`) and rotates the session. An address another user
 *   has gets the same answer and no mail.
 */
import type { KratosRequest } from '../../http/types.js';
import { BadRequestError, ConflictError, HttpError } from '../../http/HttpError.js';
import { t } from '../../i18n/serverT.js';
import { getLogger } from '../../http/logger.js';
import { defineSignInMethod, SignInRefusal, type SignInMethod } from '../methods.js';
import type { BoundUserSource } from '../users.js';
import type { AuthEvents } from '../events.js';
import { hashPassword } from '../password.js';
import { parseDuration } from '../duration.js';
import { MAX_PASSWORD_BYTES } from './password.js';
import {
	afterResponse,
	CodeCounters,
	codeKeys,
	ADDRESS,
	normalizeAddress,
	randomToken,
	resolveCodeLimits,
	type CodeLimits,
	type ResolvedCodeLimits,
} from '../codes.js';
import type { CodeRuntime } from './emailCode.js';

/** The mails `passwordReset({ send })` sends. `user` is the raw user of the source. */
export type PasswordResetMessage =
	| { kind: 'password_reset'; to: string; token: string; expiresAt: Date; user: unknown; guard: string }
	| { kind: 'password_changed'; to: string; user: unknown; guard: string }
	| { kind: 'email_change'; to: string; token: string; expiresAt: Date; user: unknown; guard: string }
	| { kind: 'email_changed'; to: string; newEmail: string; user: unknown; guard: string };

export interface PasswordResetOptions {
	/** Send a mail (your mailer). Called after the answer; a failure is logged. */
	send: (message: PasswordResetMessage) => void | Promise<void>;
	/** How long a reset or email-change token works. Default `'30m'`, at most 30 minutes. */
	ttl?: string | number;
	/** bcrypt cost of the new hash. Default 12. */
	cost?: number;
	/** Shortest new password. Default 8. */
	minLength?: number;
	/** Wrong answers per token. Default 5. */
	maxAttempts?: number;
	/** Caps across tokens (failed answers and sends, per address and per IP). */
	limits?: CodeLimits;
	/** Offer `POST /auth/email-change`. Default true. */
	emailChange?: boolean;
	/** The session guards whose users may reset. Default: every session guard. */
	guards?: string[];
	/** The method's name. Default `'passwordReset'`. */
	name?: string;
}

/** What the reset routes need from the auth runtime. @internal */
export interface ResetRuntime extends CodeRuntime {
	events: AuthEvents;
	/** Delete every session and token of a user. */
	revokeAll(userSource: string, userId: string): Promise<void>;
}

/** The internals of a `passwordReset()` method. @internal */
export interface PasswordResetInternals {
	kind: 'passwordReset';
	emailChange: boolean;
	request(rt: ResetRuntime, req: KratosRequest, guard: string, users: BoundUserSource, email: unknown): Promise<void>;
	confirm(
		rt: ResetRuntime,
		req: KratosRequest,
		guard: string,
		users: BoundUserSource,
		body: Record<string, unknown>,
	): Promise<void>;
	requestEmailChange(
		rt: ResetRuntime,
		req: KratosRequest,
		guard: string,
		users: BoundUserSource,
		userId: string,
		email: unknown,
	): Promise<void>;
	confirmEmailChange(
		rt: ResetRuntime,
		req: KratosRequest,
		guard: string,
		users: BoundUserSource,
		userId: string,
		body: Record<string, unknown>,
	): Promise<void>;
}

const INTERNALS = Symbol.for('kratosjs.passwordResetMethod');

/** The internals of a `passwordReset()` method, or undefined. @internal */
export function passwordResetInternals(method: unknown): PasswordResetInternals | undefined {
	return method && typeof method === 'object' ? (method as any)[INTERNALS] : undefined;
}

const MAX_TTL_MS = 30 * 60_000;

function addressOf(value: unknown): string {
	if (typeof value !== 'string' || value.trim() === '') {
		throw new BadRequestError(t('core:auth.email_required'), { code: 'email_required' });
	}
	const address = normalizeAddress(value);
	if (address.length > 254 || !ADDRESS.test(address)) {
		throw new BadRequestError(t('core:auth.email_invalid'), { code: 'email_invalid' });
	}
	return address;
}

const tooMany = (retryAfter: number) =>
	new HttpError(429, t('core:auth.too_many_attempts'), {
		code: 'too_many_attempts',
		headers: { 'Retry-After': String(Math.ceil(retryAfter)) },
	});

/** "Forgot password" and confirmed email changes. See the file comment. */
export function passwordReset(options: PasswordResetOptions): SignInMethod {
	if (!options || typeof options.send !== 'function') {
		throw new Error('[kratosjs] passwordReset({ send }) needs a send function (your mailer).');
	}
	const ttlMs = parseDuration(options.ttl ?? '30m') * 1000;
	if (!(ttlMs > 0) || ttlMs > MAX_TTL_MS) {
		throw new Error('[kratosjs] passwordReset({ ttl }) must be at most 30 minutes.');
	}
	const cost = options.cost ?? 12;
	if (!Number.isInteger(cost) || cost < 4 || cost > 31) {
		throw new Error('[kratosjs] passwordReset({ cost }) must be an integer from 4 to 31.');
	}
	const minLength = options.minLength ?? 8;
	const maxAttempts = options.maxAttempts ?? 5;
	const limits: ResolvedCodeLimits = resolveCodeLimits(options.limits, 'passwordReset()');
	const logError = (error: unknown) =>
		getLogger().error('[kratosjs] passwordReset(): sending a mail failed', { error });
	const send = (message: PasswordResetMessage) => afterResponse(() => options.send(message), logError);
	const resetPurpose = (source: string) => `password-reset:${source}`;
	// A reset token is bound to the password it replaces: once the password changed (another
	// reset, a profile page, an admin), a token mailed before stops working
	const boundToken = (users: BoundUserSource, user: unknown, token: string) =>
		`${token}\u0000${(user ? users.passwordHashOf?.(user) : null) ?? ''}`;
	const changePurpose = (source: string, userId: string) => `email-change:${source}:${userId}`;

	const internals: PasswordResetInternals = {
		kind: 'passwordReset',
		emailChange: options.emailChange !== false,
		async request(rt, req, guard, users, email) {
			const address = addressOf(email);
			if (!users.findForSignIn || !users.setPasswordHash) {
				throw new Error(`[kratosjs] passwordReset(): the user source "${users.name}" cannot set passwords.`);
			}
			const purpose = resetPurpose(users.name);
			const { keyHash } = codeKeys(rt.keys, purpose, address);
			const counters = new CodeCounters('password-reset', limits, rt.store.counters);
			const retryAfter = await counters.send(keyHash, req.ip);
			if (retryAfter !== null) throw tooMany(retryAfter);
			const user = await users.findForSignIn(address);
			const token = randomToken(40);
			const expiresAt = new Date(rt.now() + ttlMs);
			await rt.store.codes.put({
				purpose,
				keyHash,
				codeHash: codeKeys(rt.keys, purpose, address, boundToken(users, user, token)).codeHash,
				expiresAt,
				maxAttempts,
			});
			if (!user) return;
			send({ kind: 'password_reset', to: address, token, expiresAt, user, guard });
			await rt.events.emit('password_reset_requested', {
				guard,
				userSource: users.name,
				userId: users.idOf(user),
				ip: req.ip,
			});
		},
		async confirm(rt, req, guard, users, body) {
			const address = addressOf(body.email);
			const token = body.token;
			const plain = body.password;
			if (typeof token !== 'string' || token === '') {
				throw new BadRequestError(t('core:auth.invalid_reset_token'), { code: 'invalid_reset_token' });
			}
			if (typeof plain !== 'string' || plain.length < minLength) {
				throw new BadRequestError(t('core:auth.password_too_short', { min: minLength }), {
					code: 'password_too_short',
				});
			}
			if (Buffer.byteLength(plain, 'utf8') > MAX_PASSWORD_BYTES) {
				throw new BadRequestError(t('core:auth.password_too_long'), { code: 'password_too_long' });
			}
			if (!users.findForSignIn || !users.setPasswordHash) {
				throw new Error(`[kratosjs] passwordReset(): the user source "${users.name}" cannot set passwords.`);
			}
			const purpose = resetPurpose(users.name);
			const counters = new CodeCounters('password-reset', limits, rt.store.counters);
			const { keyHash } = codeKeys(rt.keys, purpose, address);
			const blocked = await counters.blocked(keyHash, req.ip);
			if (blocked !== null) throw tooMany(blocked);
			// Looked up for every answer (the same work for known and unknown addresses)
			const found = await users.findForSignIn(address);
			const { codeHash } = codeKeys(rt.keys, purpose, address, boundToken(users, found, token));
			const result = await rt.store.codes.consume(purpose, keyHash, codeHash, new Date(rt.now()));
			const user = result === 'ok' ? found : null;
			if (!user) {
				await counters.failed(keyHash, req.ip);
				await rt.events.emit('password_reset_failed', {
					guard,
					userSource: users.name,
					ip: req.ip,
					reason: result,
				});
				throw new BadRequestError(t('core:auth.invalid_reset_token'), { code: 'invalid_reset_token' });
			}
			const userId = users.idOf(user);
			await users.setPasswordHash(user, await hashPassword(plain, cost));
			// Whoever knew the old password (or holds a session or a token) is out now
			await rt.revokeAll(users.name, userId);
			send({ kind: 'password_changed', to: address, user, guard });
			await rt.events.emit('password_reset_completed', { guard, userSource: users.name, userId, ip: req.ip });
		},
		async requestEmailChange(rt, req, guard, users, userId, email) {
			const address = addressOf(email);
			if (!users.setEmail || !users.findForSignIn) {
				throw new Error(`[kratosjs] passwordReset(): the user source "${users.name}" cannot change emails.`);
			}
			const purpose = changePurpose(users.name, userId);
			const { keyHash } = codeKeys(rt.keys, purpose, address);
			const counters = new CodeCounters('email-change', limits, rt.store.counters);
			const retryAfter = await counters.send(keyHash, req.ip);
			if (retryAfter !== null) throw tooMany(retryAfter);
			const user = await users.findById(userId);
			const taken = await users.findForSignIn(address);
			const token = randomToken(40);
			const expiresAt = new Date(rt.now() + ttlMs);
			await rt.store.codes.put({
				purpose,
				keyHash,
				codeHash: codeKeys(rt.keys, purpose, address, token).codeHash,
				expiresAt,
				maxAttempts,
			});
			if (!user || taken) return; // the same answer: an address of another user is not revealed
			send({ kind: 'email_change', to: address, token, expiresAt, user, guard });
			await rt.events.emit('email_change_requested', { guard, userSource: users.name, userId, ip: req.ip });
		},
		async confirmEmailChange(rt, req, guard, users, userId, body) {
			const address = addressOf(body.email);
			const token = body.token;
			if (typeof token !== 'string' || token === '') {
				throw new BadRequestError(t('core:auth.invalid_reset_token'), { code: 'invalid_reset_token' });
			}
			if (!users.setEmail || !users.findForSignIn) {
				throw new Error(`[kratosjs] passwordReset(): the user source "${users.name}" cannot change emails.`);
			}
			const purpose = changePurpose(users.name, userId);
			const { keyHash, codeHash } = codeKeys(rt.keys, purpose, address, token);
			const counters = new CodeCounters('email-change', limits, rt.store.counters);
			const blocked = await counters.blocked(keyHash, req.ip);
			if (blocked !== null) throw tooMany(blocked);
			const result = await rt.store.codes.consume(purpose, keyHash, codeHash, new Date(rt.now()));
			if (result !== 'ok') {
				await counters.failed(keyHash, req.ip);
				throw new BadRequestError(t('core:auth.invalid_reset_token'), { code: 'invalid_reset_token' });
			}
			const user = await users.findById(userId);
			if (!user) throw new BadRequestError(t('core:auth.invalid_reset_token'), { code: 'invalid_reset_token' });
			const taken = await users.findForSignIn(address);
			if (taken && users.idOf(taken) !== userId) {
				throw new ConflictError(t('core:auth.email_in_use'), { code: 'email_in_use' });
			}
			const previous = (await users.serialize(user)).email;
			await users.setEmail(user, address);
			if (typeof previous === 'string' && previous !== '') {
				send({ kind: 'email_changed', to: previous, newEmail: address, user, guard });
			}
			await rt.events.emit('email_changed', { guard, userSource: users.name, userId, ip: req.ip });
		},
	};

	const method = defineSignInMethod({
		name: options.name ?? 'passwordReset',
		...(options.guards ? { guards: options.guards } : {}),
		button: { label: 'Forgot your password?', icon: 'KeyRound', type: 'password_reset', fields: ['email'] },
		async authenticate() {
			throw new SignInRefusal(400, t('core:auth.not_a_sign_in_method'), {
				code: 'not_a_sign_in_method',
				reason: 'bad_request',
			});
		},
	});
	return Object.freeze(Object.assign({}, method, { [INTERNALS]: internals }));
}
