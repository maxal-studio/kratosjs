/**
 * The OAuth flows behind `oauth.github()` / `oauth.google()` (plan section 3, C1, "OAuth/OIDC
 * details"): sign-in and link flows on flow rows of the auth store, and the callback that
 * answers with redirects.
 *
 * A flow row (stage `flow`, at most 10 minutes) holds the provider, `state`, `nonce`, the PKCE
 * verifier, the intent (`signin`, `link`, or `confirm`: a forced re-login for fresh auth), the
 * redirect target and, for a link or a confirmation, the session that started it. Its id is in the HttpOnly, SameSite=Lax `kratos_oauth_flow` cookie
 * (`__Host-` on https): Lax, so the provider's top-level redirect back carries it. A flow is
 * used once: the callback deletes it before anything else.
 */
import type { KratosReply, KratosRequest } from '../http/types.js';
import { BadRequestError, ConflictError, HttpError, NotFoundError } from '../http/HttpError.js';
import { t } from '../i18n/serverT.js';
import { getLogger } from '../http/logger.js';
import { isSecureRequest } from './csrf.js';
import type { AuthService } from './AuthService.js';
import type { StoredSession } from './store/types.js';
import type { SignInMethod } from './methods.js';
import { SignInRefusal } from './methods.js';
import { isPasswordMethod } from './signin/password.js';
import { emailCodeInternals } from './signin/emailCode.js';
import { createPkce, OAuthError, randomValue, sameValue } from './signin/oauth/pkce.js';
import { oauthInternals, OAUTH_USER, type OAuthInternals } from './signin/oauth/index.js';
import type { OAuthProfile } from './signin/oauth/providers.js';
import type { ConfirmMethod } from './freshAuth.js';

export const OAUTH_FLOW_COOKIE = 'kratos_oauth_flow';
const FLOW_TTL_MS = 10 * 60_000;
const FLOW_ID = /^[A-Za-z0-9_-]{43}$/;
/** The base same-origin paths are resolved against. */
const LOCAL_BASE = 'http://kratos.invalid';

interface FlowData {
	provider: string;
	state: string;
	nonce: string;
	verifier: string;
	intent: 'signin' | 'link' | 'confirm';
	redirect: string;
	redirectUri: string;
	/** The keyed hash of the session that started a link or a confirmation. */
	initiator?: string;
}

/** How far before the flow's start an OIDC `auth_time` may be (clock skew), in ms. */
const AUTH_TIME_SKEW_MS = 60_000;

/** The OAuth routes' work. @internal */
export class OAuthFlows {
	constructor(private readonly auth: AuthService) {}

	/** The OAuth method named `provider` (for `guard`, when given). */
	methodNamed(provider: string, guard?: string): { method: SignInMethod; oauth: OAuthInternals } | null {
		const methods = guard ? this.auth.methodsFor(guard) : this.auth.getMethods();
		for (const method of methods) {
			const internals = oauthInternals(method);
			if (internals && internals.name === provider) return { method, oauth: internals };
		}
		return null;
	}

	/** A same-origin path, or a URL of `oauthRedirectOrigins`; anything else is refused. */
	checkRedirect(value: unknown): string {
		if (value === undefined || value === null || value === '') return this.auth.getPanelPath();
		const refuse = () => new BadRequestError(t('core:auth.invalid_redirect'), { code: 'invalid_redirect' });
		// eslint-disable-next-line no-control-regex -- rejecting control characters is the point
		if (typeof value !== 'string' || value.length > 2048 || /[\u0000-\u001f\\]/.test(value)) throw refuse();
		if (value.startsWith('/')) {
			if (value.startsWith('//')) throw refuse();
			// The path as a browser resolves it: dot segments (`/..//evil`, `/%2e%2e//evil`) can
			// fold it into `//evil`, a protocol-relative URL of another host
			const path = new URL(value, LOCAL_BASE);
			if (path.origin !== LOCAL_BASE || path.pathname.startsWith('//')) throw refuse();
			return `${path.pathname}${path.search}${path.hash}`;
		}
		let url: URL;
		try {
			url = new URL(value);
		} catch {
			throw refuse();
		}
		if (!/^https?:$/.test(url.protocol) || !this.auth.getOAuthRedirectOrigins().includes(url.origin))
			throw refuse();
		return url.toString();
	}

	private redirectUri(req: KratosRequest, oauth: OAuthInternals): string {
		if (oauth.redirectUri) return oauth.redirectUri;
		const host = req.host;
		if (!host) throw new Error('[kratosjs] OAuth: set redirectUri (the request has no Host).');
		const protocol = isSecureRequest(req) ? 'https' : 'http';
		return `${protocol}://${host}${this.auth.getBasePath()}/auth/oauth/${oauth.name}/callback`;
	}

	/** Create the flow row and cookie; answers the provider's authorization URL. */
	async start(
		req: KratosRequest,
		reply: KratosReply,
		guard: string,
		oauth: OAuthInternals,
		intent: 'signin' | 'link' | 'confirm',
		redirect: string,
		initiator?: { idHash: string; userSource: string; userId: string },
	): Promise<string> {
		if (intent === 'confirm' && !oauth.spec.reauthenticates) {
			throw new Error(`[kratosjs] OAuth: "${oauth.name}" cannot force a re-login (no confirm method).`);
		}
		const store = this.auth.getStore();
		await this.dropFlow(req, reply);
		const raw = randomValue();
		const { verifier, challenge } = createPkce();
		const data: FlowData = {
			provider: oauth.name,
			state: randomValue(),
			nonce: randomValue(),
			verifier,
			intent,
			redirect,
			redirectUri: this.redirectUri(req, oauth),
			...(initiator ? { initiator: initiator.idHash } : {}),
		};
		const now = Date.now();
		const guardDef = this.auth.getGuard(guard);
		await store.sessions.create({
			idHash: this.auth.getKeys().mac('auth:sessions', raw),
			guard,
			userSource: initiator?.userSource ?? (guardDef?.kind === 'session' ? guardDef.users : ''),
			userId: initiator?.userId ?? null,
			stage: 'flow',
			createdAt: new Date(now),
			lastSeenAt: new Date(now),
			expiresAt: new Date(now + FLOW_TTL_MS),
			absoluteExpiresAt: new Date(now + FLOW_TTL_MS),
			confirmations: {},
			...(req.ip ? { ip: req.ip } : {}),
			data: data as unknown as Record<string, unknown>,
		});
		reply.cookie(this.auth.cookieName(req, OAUTH_FLOW_COOKIE), raw, {
			httpOnly: true,
			secure: isSecureRequest(req),
			sameSite: 'lax',
			path: '/',
			maxAge: FLOW_TTL_MS,
		});
		return oauth.spec.authorizeUrl({
			clientId: oauth.clientId,
			redirectUri: data.redirectUri,
			scopes: oauth.scopes,
			state: data.state,
			nonce: data.nonce,
			challenge,
			...(intent === 'confirm' ? { reauthenticate: true } : {}),
		});
	}

	/**
	 * The confirm method of an OAuth method whose provider can force a re-login (Google): named
	 * like the method, available to users with an identity of that provider. Its `start` begins
	 * a `confirm` flow bound to the session; the callback stamps that session.
	 */
	confirmMethod(oauth: OAuthInternals): ConfirmMethod {
		return {
			name: oauth.name,
			label: oauth.label,
			redirect: true,
			isAvailable: async (user, ctx) =>
				(await this.auth.getStore().identities.listForUser(ctx.userSource, String(user.id))).some(
					identity => identity.provider === oauth.name,
				),
			// The answer comes through the provider's callback, never as a payload
			verify: () => false,
			start: async (user, ctx) => {
				const idHash = this.auth.sessionIdHashOf(ctx.req);
				if (!idHash || !ctx.reply) throw new Error('[kratosjs] OAuth confirm: no session or reply.');
				const redirect = this.checkRedirect((ctx.req.body as Record<string, unknown> | undefined)?.redirect);
				const url = await this.start(ctx.req, ctx.reply, ctx.guard, oauth, 'confirm', redirect, {
					idHash,
					userSource: ctx.userSource,
					userId: String(user.id),
				});
				return { status: 'redirect', url };
			},
		};
	}

	/** Delete this browser's flow (row and cookie). */
	private async dropFlow(req: KratosRequest, reply: KratosReply): Promise<void> {
		const name = this.auth.cookieName(req, OAUTH_FLOW_COOKIE);
		const raw = req.cookies[name];
		if (!raw) return;
		if (FLOW_ID.test(raw)) {
			for (const idHash of this.auth.getKeys().macs('auth:sessions', raw)) {
				const row = await this.auth.getStore().sessions.find(idHash);
				if (row?.stage === 'flow') await this.auth.getStore().sessions.delete(idHash);
			}
		}
		reply.clearCookie(name, { path: '/' });
	}

	/** This browser's flow for `provider` with this `state`, taken (deleted): single use. */
	private async takeFlow(
		req: KratosRequest,
		reply: KratosReply,
		provider: string,
		state: unknown,
	): Promise<{ row: StoredSession; data: FlowData } | null> {
		const name = this.auth.cookieName(req, OAUTH_FLOW_COOKIE);
		const raw = req.cookies[name];
		if (!raw || !FLOW_ID.test(raw)) return null;
		let found: StoredSession | null = null;
		for (const idHash of this.auth.getKeys().macs('auth:sessions', raw)) {
			found = await this.auth.getStore().sessions.find(idHash);
			if (found) break;
		}
		if (!found || found.stage !== 'flow') return null;
		const data = found.data as unknown as FlowData;
		if (data.provider !== provider || !sameValue(data.state, state)) return null;
		await this.auth.getStore().sessions.delete(found.idHash);
		reply.clearCookie(name, { path: '/' });
		if (Date.now() > found.expiresAt.getTime()) return null;
		return { row: found, data };
	}

	/** `GET /auth/oauth/:provider/callback`: always answers with a redirect. */
	async callback(req: KratosRequest, reply: KratosReply, provider: string): Promise<void> {
		reply.header('Cache-Control', 'no-store');
		const found = this.methodNamed(provider);
		if (!found) throw new NotFoundError(t('core:auth.provider_not_found', { provider }));
		const { oauth } = found;
		const flow = await this.takeFlow(req, reply, provider, req.query.state);
		if (!flow) return this.redirect(reply, this.auth.getPanelPath(), { kratos_auth_error: 'invalid_state' });
		const target = flow.data.redirect;
		const fail = (code: string) => this.redirect(reply, target, { kratos_auth_error: code });

		const providerError = req.query.error;
		if (providerError !== undefined) {
			const code =
				typeof providerError === 'string' && /^[a-z_]{1,64}$/.test(providerError)
					? providerError
					: 'provider_error';
			return fail(code);
		}
		// RFC 9207: an authorization response's issuer, when the provider sends it
		const iss = req.query.iss;
		if (iss !== undefined && iss !== oauth.spec.issuer) return fail('invalid_issuer');
		const code = req.query.code;
		if (typeof code !== 'string' || code === '' || code.length > 2048) return fail('invalid_request');

		let profile: OAuthProfile;
		try {
			profile = await oauth.spec.exchange({
				code,
				verifier: flow.data.verifier,
				redirectUri: flow.data.redirectUri,
				nonce: flow.data.nonce,
				clientId: oauth.clientId,
				clientSecret: oauth.clientSecret,
				now: Date.now(),
				fetch: oauth.fetch(),
			});
		} catch (error) {
			if (error instanceof OAuthError) return fail(error.code);
			getLogger().error('[kratosjs] OAuth: the code exchange failed', { error });
			return fail('provider_error');
		}
		try {
			if (flow.data.intent === 'link') return await this.linkCallback(req, reply, flow, oauth, profile);
			if (flow.data.intent === 'confirm') return await this.confirmCallback(req, reply, flow, oauth, profile);
			return await this.signInCallback(req, reply, flow, oauth, profile);
		} catch (error) {
			if (error instanceof OAuthError) return fail(error.code);
			if (error instanceof HttpError && error.code) return fail(error.code);
			getLogger().error('[kratosjs] OAuth: the callback failed', { error });
			return fail('sign_in_failed');
		}
	}

	private async signInCallback(
		req: KratosRequest,
		reply: KratosReply,
		flow: { row: StoredSession; data: FlowData },
		oauth: OAuthInternals,
		profile: OAuthProfile,
	): Promise<void> {
		const guard = flow.row.guard;
		const guardDef = this.auth.getGuard(guard);
		if (guardDef?.kind !== 'session') throw new OAuthError('invalid_state');
		const source = this.auth.getUserSource(guardDef.users)!;
		const store = this.auth.getStore();

		let entity: unknown = null;
		const identity = await store.identities.find(source.name, oauth.name, profile.subject);
		if (identity) {
			entity = await source.findById(identity.userId);
			if (!entity) throw new OAuthError('identity_not_linked');
		} else {
			// GitHub without a verified address: nothing to go on
			if (profile.email === null) throw new OAuthError('email_not_verified');
			if (
				oauth.link === 'verifiedEmail' &&
				oauth.spec.oidc &&
				profile.emailVerified &&
				profile.emailAuthoritative === true &&
				guard !== this.auth.getPanelGuard() &&
				source.findForSignIn
			) {
				const candidate = await source.findForSignIn(profile.email);
				if (candidate) {
					const privileged =
						!oauth.allowPrivileged &&
						((await this.auth.hasRequiredChallenge(req, guard, candidate)) ||
							(oauth.isPrivileged ? await oauth.isPrivileged(candidate) : false));
					if (privileged) throw new OAuthError('link_refused');
					entity = candidate;
				}
			}
			if (!entity && oauth.onNewIdentity) {
				entity = (await oauth.onNewIdentity(profile, { guard, users: source, req })) ?? null;
			}
			if (!entity) throw new OAuthError('identity_not_linked');
			await this.linkIdentity(req, guard, source.name, source.idOf(entity), oauth, profile, entity);
		}

		let status: string;
		try {
			const result = await this.auth.signIn(req, reply, guard, oauth.name, { [OAUTH_USER]: entity } as any);
			status = result.status;
		} catch (error) {
			if (error instanceof SignInRefusal || error instanceof HttpError)
				throw new OAuthError(error.code ?? 'sign_in_failed');
			throw error;
		}
		return this.redirect(reply, flow.data.redirect, status === 'challenge' ? { kratos_auth: 'challenge' } : {});
	}

	private async linkCallback(
		req: KratosRequest,
		reply: KratosReply,
		flow: { row: StoredSession; data: FlowData },
		oauth: OAuthInternals,
		profile: OAuthProfile,
	): Promise<void> {
		const store = this.auth.getStore();
		const { guard, userSource, userId } = flow.row;
		await this.initiatorOf(req, flow);
		const existing = await store.identities.find(userSource, oauth.name, profile.subject);
		if (existing) {
			if (existing.userId !== userId) throw new OAuthError('identity_in_use');
			return this.redirect(reply, flow.data.redirect, { kratos_auth: 'linked' });
		}
		const source = this.auth.getUserSource(userSource)!;
		const entity = await source.findById(userId!);
		if (!entity) throw new OAuthError('link_session_mismatch');
		await this.linkIdentity(req, guard, userSource, userId!, oauth, profile, entity);
		return this.redirect(reply, flow.data.redirect, { kratos_auth: 'linked' });
	}

	/**
	 * The session that started a link or a confirmation, which must still be the browser's
	 * (link-CSRF): it exists, is active, and is the session cookie sent here (a SameSite=Strict
	 * cookie is not sent on the provider's redirect: then the flow cookie and the live session
	 * are the proof).
	 */
	private async initiatorOf(
		req: KratosRequest,
		flow: { row: StoredSession; data: FlowData },
	): Promise<StoredSession> {
		const { guard, userId } = flow.row;
		const initiator = flow.data.initiator ? await this.auth.getStore().sessions.find(flow.data.initiator) : null;
		if (
			!initiator ||
			initiator.stage !== 'active' ||
			initiator.rotatedAt ||
			initiator.userId !== userId ||
			Date.now() > initiator.expiresAt.getTime()
		) {
			throw new OAuthError('link_session_mismatch');
		}
		const cookie = this.auth.sessionCookieValue(req, guard);
		if (cookie !== undefined && !this.auth.sessionHashesOf(cookie).includes(initiator.idHash)) {
			throw new OAuthError('link_session_mismatch');
		}
		return initiator;
	}

	/**
	 * A `confirm` flow's callback: the provider re-authenticated one of the user's identities
	 * after the flow started (`auth_time`), so the session that started it counts as fresh for
	 * this method. Wrong identity or stale `auth_time` spend the method's attempt budget.
	 */
	private async confirmCallback(
		req: KratosRequest,
		reply: KratosReply,
		flow: { row: StoredSession; data: FlowData },
		oauth: OAuthInternals,
		profile: OAuthProfile,
	): Promise<void> {
		const { guard, userSource } = flow.row;
		const userId = flow.row.userId!;
		const initiator = await this.initiatorOf(req, flow);
		const who = { guard, userSource, userId, method: oauth.name, ip: req.ip };
		// Reserved before the checks (one atomic increment), like POST /auth/confirm
		if ((await this.auth.factors.reserve(oauth.name, userSource, userId)) !== null) {
			await this.auth.events.emit('fresh_auth_failed', { ...who, reason: 'rate_limited' });
			throw new OAuthError('too_many_attempts');
		}
		const refuse = async (code: string) => {
			// The attempt was counted by the reservation
			await this.auth.events.emit('fresh_auth_failed', { ...who, reason: 'verification_failed' });
			return new OAuthError(code);
		};
		const identity = await this.auth.getStore().identities.find(userSource, oauth.name, profile.subject);
		if (!identity || identity.userId !== userId) throw await refuse('confirm_identity_mismatch');
		// The provider asked for the credentials again: its sign-in is after this flow began
		const authTime = typeof profile.authTime === 'number' ? profile.authTime * 1000 : NaN;
		const now = Date.now();
		if (!(authTime >= flow.row.createdAt.getTime() - AUTH_TIME_SKEW_MS) || authTime > now + AUTH_TIME_SKEW_MS) {
			throw await refuse('reauthentication_required');
		}
		await this.auth.factors.succeeded(oauth.name, userSource, userId);
		await this.auth.confirmSessionByRedirect(req, reply, initiator.idHash, oauth.name);
		await this.auth.events.emit('fresh_auth_passed', who);
		return this.redirect(reply, flow.data.redirect, { kratos_auth: 'confirmed' });
	}

	private async linkIdentity(
		req: KratosRequest,
		guard: string,
		userSource: string,
		userId: string,
		oauth: OAuthInternals,
		profile: OAuthProfile,
		entity: unknown,
	): Promise<void> {
		try {
			await this.auth.getStore().identities.create({
				userSource,
				provider: oauth.name,
				subject: profile.subject,
				userId,
				emailAtLink: profile.email,
				createdAt: new Date(),
			});
		} catch {
			throw new OAuthError('identity_in_use');
		}
		await this.auth.events.emit('identity_linked', { guard, userSource, userId, provider: oauth.name, ip: req.ip });
		await this.notify(oauth, 'identity_linked', guard, entity);
	}

	private async notify(
		oauth: OAuthInternals,
		kind: 'identity_linked' | 'identity_unlinked',
		guard: string,
		entity: unknown,
	) {
		if (!oauth.notify) return;
		try {
			const user = await this.auth.serializeFor(guard, entity);
			await oauth.notify({ kind, provider: oauth.name, user, guard });
		} catch (error) {
			getLogger().error('[kratosjs] OAuth: notify failed', { error });
		}
	}

	/** `POST /auth/identities/:provider/unlink`: remove the user's identities of the provider. */
	async unlink(req: KratosRequest, oauth: OAuthInternals): Promise<number> {
		const auth = req.auth!;
		const store = this.auth.getStore();
		const userId = String(auth.user.id);
		const mine = (await store.identities.listForUser(auth.userSource, userId)).filter(
			i => i.provider === oauth.name,
		);
		if (mine.length === 0)
			throw new NotFoundError(t('core:auth.identity_not_found'), { code: 'identity_not_found' });
		// Never the last way back in (a provider-only user would be locked out)
		if (!(await this.hasOtherSignIn(auth.guard, auth.userSource, userId, auth.user.email, oauth.name))) {
			throw new ConflictError(t('core:auth.last_sign_in_method'), { code: 'last_sign_in_method' });
		}
		for (const identity of mine)
			await store.identities.delete(identity.userSource, identity.provider, identity.subject);
		await this.auth.events.emit('identity_unlinked', {
			guard: auth.guard,
			userSource: auth.userSource,
			userId,
			provider: oauth.name,
			ip: req.ip,
		});
		const source = this.auth.getUserSource(auth.userSource)!;
		const entity = await source.findById(userId);
		if (entity) await this.notify(oauth, 'identity_unlinked', auth.guard, entity);
		return mine.length;
	}

	/**
	 * Whether the user can still sign in to `guard` without the identities of `provider`: a
	 * password (a password method and a stored hash), email codes (an `emailCode()` method and
	 * an address), or an identity of another provider the guard offers.
	 */
	private async hasOtherSignIn(
		guard: string,
		userSource: string,
		userId: string,
		email: unknown,
		provider: string,
	): Promise<boolean> {
		const methods = this.auth.methodsFor(guard);
		const identities = await this.auth.getStore().identities.listForUser(userSource, userId);
		if (identities.some(i => i.provider !== provider && this.methodNamed(i.provider, guard))) return true;
		if (methods.some(m => emailCodeInternals(m)) && typeof email === 'string' && email.includes('@')) return true;
		if (methods.some(isPasswordMethod)) {
			const source = this.auth.getUserSource(userSource)!;
			const entity = source.passwordHashOf ? await source.findById(userId) : null;
			if (entity && source.passwordHashOf!(entity)) return true;
		}
		return false;
	}

	private redirect(reply: KratosReply, target: string, params: Record<string, string>): void {
		const isPath = target.startsWith('/');
		let url = new URL(target, LOCAL_BASE);
		// Never a protocol-relative path (a flow row written before the redirect checks)
		if (isPath && (url.origin !== LOCAL_BASE || url.pathname.startsWith('//')))
			url = new URL(this.auth.getPanelPath(), LOCAL_BASE);
		for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
		reply.redirect(isPath ? `${url.pathname}${url.search}${url.hash}` : url.toString(), 302);
	}
}
