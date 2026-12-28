/**
 * The OAuth server's routes at the site's root (see `docs/modules/oauth-server.md`). The two
 * pages (`/oauth/authorize`) work with the `signInWith` guard's session; the token and revoke
 * endpoints read no cookies and need no CSRF token: their credential is in the body.
 */
import type { HttpMethod, KratosHandler, KratosReply, KratosRequest } from '../../http/types.js';
import { FORM_CONTENT_TYPE, mediaTypeOf, repeatedFormKeys } from '../../http/bodies.js';
import { writeOrigin } from '../../http/crossSite.js';
import { isHttpError } from '../../http/HttpError.js';
import { getLogger } from '../../http/logger.js';
import { setRouteSecurityHeaders } from '../../http/reply.js';
import { documentCsp } from '../../http/securityHeaders.js';
import { t } from '../../i18n/serverT.js';
import { VIEW_HEADER, VIEW_LOCATION_HEADER } from '../../views/protocol.js';
import { withRedirectParam } from '../../views/redirect.js';
import { sessionHandleOf, type AuthService } from '../AuthService.js';
import type { SessionHandle } from '../AuthService.js';
import { sendConsentPage, sendErrorPage, setPageHeaders, type OAuthConsentProps } from './consentPage.js';
import { OAuthRequestError } from './errors.js';
import type { OAuthServer } from './OAuthServer.js';
import type { OAuthClientOptions } from './options.js';
import { answerUrl, formActionSource, redirectUriMatches } from './redirectUri.js';

export const AUTHORIZE_PATH = '/oauth/authorize';
export const TOKEN_PATH = '/oauth/token';
export const REVOKE_PATH = '/oauth/revoke';
export const METADATA_PATH = '/.well-known/oauth-authorization-server';

/** The name of the operation in the fresh-auth list. */
const FRESH_ACTION = 'oauth.authorize';
const MAX_STATE = 512;
/** The login page gets the whole request in its address. */
const MAX_URL = 4096;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
/** Failed token requests per IP: far above what an app does, far below what a flood does. */
const FAILURES_PER_IP = 100;
const FAILURE_WINDOW_MS = 15 * 60_000;

/** A parameter that is there twice (RFC 6749 §3.1: never allowed). */
const REPEATED = Symbol('repeated');
type Params = Map<string, string | typeof REPEATED>;

/** The parameters of an authorization request, after the client and address were checked. */
interface AuthorizeRequest {
	client: Readonly<OAuthClientOptions>;
	redirectUri: string;
	state?: string;
	scopes: string[];
	codeChallenge: string;
	/** What the client gets told, once the user is known (RFC 9700 §4.11.2). */
	problem?: OAuthRequestError;
	/** The request's own parameters, for the login's way back and the form. */
	fields: Record<string, string>;
}

/** Answered with a page: the client or its address can't be trusted. */
class PageError extends Error {}

interface OAuthRoute {
	method: HttpMethod;
	path: string;
	handler: KratosHandler;
	body?: 'form';
}

/** What the routes need from the panel. @internal */
export interface OAuthRoutesContext {
	auth: AuthService;
	oauth: OAuthServer;
	loginPath: () => string;
	/** Render a view without client JavaScript. */
	renderView: (req: KratosRequest, reply: KratosReply, view: string, props: OAuthConsentProps) => Promise<void>;
}

/** @internal */
export function oauthServerRoutes(context: OAuthRoutesContext): OAuthRoute[] {
	const { auth, oauth } = context;
	const endpoint = new AuthorizeEndpoint(context);
	return [
		{ method: 'GET', path: METADATA_PATH, handler: (_req, reply) => sendMetadata(reply, oauth) },
		{ method: 'GET', path: AUTHORIZE_PATH, handler: (req, reply) => endpoint.show(req, reply) },
		{ method: 'POST', path: AUTHORIZE_PATH, body: 'form', handler: (req, reply) => endpoint.decide(req, reply) },
		{ method: 'POST', path: TOKEN_PATH, body: 'form', handler: tokenHandler(auth, oauth, token) },
		{ method: 'POST', path: REVOKE_PATH, body: 'form', handler: tokenHandler(auth, oauth, revoke) },
	];
}

function sendMetadata(reply: KratosReply, oauth: OAuthServer): void {
	const { issuer, scopes } = oauth.config;
	reply.header('Cache-Control', 'public, max-age=300');
	reply.json({
		issuer,
		authorization_endpoint: `${issuer}${AUTHORIZE_PATH}`,
		token_endpoint: `${issuer}${TOKEN_PATH}`,
		revocation_endpoint: `${issuer}${REVOKE_PATH}`,
		scopes_supported: [...scopes.keys()],
		response_types_supported: ['code'],
		response_modes_supported: ['query'],
		grant_types_supported: ['authorization_code', 'refresh_token'],
		code_challenge_methods_supported: ['S256'],
		token_endpoint_auth_methods_supported: ['none'],
		revocation_endpoint_auth_methods_supported: ['none'],
		authorization_response_iss_parameter_supported: true,
	});
}

// ==================================================================== parameters

/** From the raw query: adapters differ in what they make of a repeated name. */
function queryPairs(req: KratosRequest): Array<[string, string]> {
	const start = req.url.indexOf('?');
	return [...new URLSearchParams(start < 0 ? '' : req.url.slice(start + 1))];
}

function queryParams(req: KratosRequest): Params {
	const params: Params = new Map();
	for (const [name, value] of queryPairs(req)) params.set(name, params.has(name) ? REPEATED : value);
	return params;
}

/** A form body's parameters, or null when it is no form. */
function formParams(req: KratosRequest): Params | null {
	if (mediaTypeOf(req.headers) !== FORM_CONTENT_TYPE) return null;
	const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
	const params: Params = new Map();
	for (const [name, value] of Object.entries(body)) if (typeof value === 'string') params.set(name, value);
	for (const name of repeatedFormKeys(body)) params.set(name, REPEATED);
	return params;
}

/** A parameter, undefined when missing or empty (RFC 6749 §3.1). Throws when it is there twice. */
function optional(params: Params, name: string): string | undefined {
	const value = params.get(name);
	if (value === REPEATED) throw new OAuthRequestError('invalid_request', `The parameter ${name} is there twice.`);
	return value === '' ? undefined : (value as string | undefined);
}

function required(params: Params, name: string): string {
	const value = optional(params, name);
	if (value === undefined) throw new OAuthRequestError('invalid_request', `The parameter ${name} is missing.`);
	return value;
}

/** The user of a signed-in session: the app's own serializer could change `req.auth.user.id`. */
const userIdOf = (session: SessionHandle): string => session.row.userId!;

const scopeList = (value: string): string[] => [...new Set(value.split(' ').filter(Boolean))];

// ==================================================================== authorize

class AuthorizeEndpoint {
	private readonly auth: AuthService;
	private readonly oauth: OAuthServer;

	constructor(private readonly context: OAuthRoutesContext) {
		this.auth = context.auth;
		this.oauth = context.oauth;
	}

	/** `GET /oauth/authorize`: the sign-in, then the consent page. */
	async show(req: KratosRequest, reply: KratosReply): Promise<void> {
		await this.guarded(req, reply, async () => {
			if (req.url.length > MAX_URL) throw new PageError(t('core:oauth.error_too_long'));
			if (req.headers[VIEW_HEADER.toLowerCase()] !== undefined) {
				// The views' client router, after a sign-in: this must be loaded by the browser itself
				reply.status(409).header(VIEW_LOCATION_HEADER, req.url).json({ location: req.url });
				return;
			}
			const params = queryParams(req);
			const request = this.parse(params);
			const session = await this.signedIn(req, reply);
			if (!session) return this.toLogin(reply, queryPairs(req));
			await this.next(req, reply, request, session, async () => {
				await this.sendPage(req, reply, request, 'consent');
			});
		});
	}

	/** `POST /oauth/authorize`: the user's decision. Everything is checked again: nothing was stored. */
	async decide(req: KratosRequest, reply: KratosReply): Promise<void> {
		await this.guarded(req, reply, async () => {
			const params = formParams(req);
			// Only this site's own page: other trusted origins (CORS) have no business here
			if (!params || writeOrigin(req) !== 'same') throw new PageError(t('core:auth.cross_site_request'));
			const request = this.parse(params);
			const session = await this.signedIn(req, reply);
			if (!session) return this.toLogin(reply, Object.entries(request.fields));
			if (!this.auth.csrfTokenMatches(req, session)) throw new PageError(t('core:auth.csrf_mismatch'));
			const decision = params.get('decision');
			if (decision === 'signin') {
				// A login page may send a signed-in user straight back: end the old session first
				if (await this.auth.logout(req, reply, this.oauth.config.signInWith, false)) {
					this.toLogin(reply, Object.entries(request.fields));
				}
				return;
			}
			if (decision === 'deny') return this.deny(req, reply, request, session);
			if (decision !== 'allow') throw new PageError(t('core:oauth.error_decision'));
			await this.next(req, reply, request, session, () => this.allow(req, reply, request, session));
		});
	}

	/** Answer the errors a person sees as a page. */
	private async guarded(req: KratosRequest, reply: KratosReply, run: () => Promise<void>): Promise<void> {
		setPageHeaders(reply);
		try {
			await run();
		} catch (error) {
			if (reply.sent) throw error;
			if (error instanceof PageError) return sendErrorPage(reply, 400, error.message);
			if (isHttpError(error)) return sendErrorPage(reply, error.status, error.message);
			getLogger().error(`${req.method} ${AUTHORIZE_PATH} failed`, { error });
			sendErrorPage(reply, 500, t('core:oauth.error_server'));
		}
	}

	private parse(params: Params): AuthorizeRequest {
		let client: Readonly<OAuthClientOptions> | undefined;
		let redirectUri: string | undefined;
		try {
			client = this.oauth.client(required(params, 'client_id'));
			redirectUri = required(params, 'redirect_uri');
		} catch (error) {
			if (!(error instanceof OAuthRequestError)) throw error;
			throw new PageError(error.description);
		}
		if (!client) throw new PageError(t('core:oauth.error_client'));
		if (!redirectUriMatches(client.redirectUris, redirectUri)) throw new PageError(t('core:oauth.error_redirect'));

		const request: AuthorizeRequest = {
			client,
			redirectUri,
			scopes: [],
			codeChallenge: '',
			fields: { client_id: client.id, redirect_uri: redirectUri },
		};
		const read = (name: string, value: string) => (request.fields[name] = value);
		try {
			const state = optional(params, 'state');
			if (state !== undefined) {
				if (state.length > MAX_STATE || !/^[\x20-\x7E]+$/.test(state)) {
					throw new OAuthRequestError('invalid_request', `state can have ${MAX_STATE} ASCII characters.`);
				}
				request.state = read('state', state);
			}
			if (read('response_type', required(params, 'response_type')) !== 'code') {
				throw new OAuthRequestError('unsupported_response_type', 'Only response_type=code is supported.');
			}
			request.codeChallenge = required(params, 'code_challenge');
			// RFC 7636: a missing method means "plain", which is refused
			if (required(params, 'code_challenge_method') !== 'S256' || !CHALLENGE.test(request.codeChallenge)) {
				throw new OAuthRequestError(
					'invalid_request',
					'A PKCE code_challenge with the method S256 is required.',
				);
			}
			read('code_challenge', request.codeChallenge);
			read('code_challenge_method', 'S256');
			request.scopes = scopeList(required(params, 'scope'));
			const unknown = request.scopes.filter(scope => !client.scopes.includes(scope));
			if (request.scopes.length === 0 || unknown.length > 0) {
				throw new OAuthRequestError('invalid_scope', 'The app may not ask for this scope.');
			}
			read('scope', request.scopes.join(' '));
		} catch (error) {
			if (!(error instanceof OAuthRequestError)) throw error;
			request.problem = error;
		}
		return request;
	}

	private async signedIn(req: KratosRequest, reply: KratosReply): Promise<SessionHandle | null> {
		const found = await this.auth.resolveSessionUser(req, reply, [this.oauth.config.signInWith]);
		return found ? (sessionHandleOf(req) ?? null) : null;
	}

	/** What stands between a signed-in user and `run`: an old sign-in, then the request's own mistakes. */
	private async next(
		req: KratosRequest,
		reply: KratosReply,
		request: AuthorizeRequest,
		session: SessionHandle,
		run: () => Promise<void>,
	): Promise<void> {
		const recent = await this.signedInRecently(req, session);
		if (recent === 'stale') return this.sendPage(req, reply, request, 'signin');
		if (recent === 'impossible') {
			return this.fail(reply, request, new OAuthRequestError('access_denied', 'The user cannot confirm.'));
		}
		if (request.problem) return this.fail(reply, request, request.problem);
		const allowed = await this.oauth.allowedScopes(request.scopes, request.client, userIdOf(session));
		if (allowed.length < request.scopes.length) {
			const problem = new OAuthRequestError('invalid_scope', 'The user may not grant this scope.');
			return this.fail(reply, request, problem);
		}
		await run();
	}

	/**
	 * Approving hands out a lasting credential, so the sign-in must be recent (`oauth.authorize`
	 * of the fresh-auth list): a session signed in within the time counts, whatever
	 * `signInCounts` says, or "sign in again" could never succeed. With certain methods required,
	 * a new session without one of them is `impossible`: another sign-in would change nothing.
	 */
	private async signedInRecently(
		req: KratosRequest,
		session: SessionHandle,
	): Promise<'recent' | 'stale' | 'impossible'> {
		const requirement = this.auth.freshAuthRequirement(FRESH_ACTION);
		if (!requirement) return 'recent';
		const isNew = this.oauth.now() - session.row.createdAt.getTime() <= requirement.withinMs;
		if (!requirement.methods && isNew) return 'recent';
		try {
			await this.auth.assertFreshAuth(req, FRESH_ACTION);
			return 'recent';
		} catch (error) {
			if (!isHttpError(error) || error.status !== 403) throw error;
			if (!requirement.methods) return 'stale';
			return isNew || error.code === 'enrolment_required' ? 'impossible' : 'stale';
		}
	}

	private async sendPage(
		req: KratosRequest,
		reply: KratosReply,
		request: AuthorizeRequest,
		step: OAuthConsentProps['step'],
	): Promise<void> {
		const { signInWith, consentView } = this.oauth.config;
		const user = req.auth!.user;
		const props: OAuthConsentProps = {
			step,
			client: { id: request.client.id, name: request.client.name },
			user: {
				id: user.id,
				...(typeof user.name === 'string' ? { name: user.name } : {}),
				...(typeof user.email === 'string' ? { email: user.email } : {}),
			},
			scopes: this.oauth.describe(request.scopes),
			action: AUTHORIZE_PATH,
			fields: { ...request.fields, _csrf: await this.auth.csrfTokenFor(req, reply, [signInWith]) },
		};
		const source = formActionSource(request.redirectUri);
		if (!consentView) return sendConsentPage(reply, props, source);
		setRouteSecurityHeaders(reply, {
			frameOptions: 'DENY',
			referrerPolicy: 'same-origin',
			contentSecurityPolicy: base => consentViewCsp(base || documentCsp(), source),
		});
		await this.context.renderView(req, reply, consentView, props);
	}

	/**
	 * To the login page, and back here with the same parameters. What a "sign in with …" flow of
	 * this site reports to the page it returns to (`kratos_auth`) goes to the login page.
	 */
	private toLogin(reply: KratosReply, pairs: Iterable<[string, string]>): void {
		const back = new URLSearchParams();
		let report = '';
		for (const [name, value] of pairs) {
			if (name !== 'kratos_auth' && name !== 'kratos_auth_error') back.append(name, value);
			else if (/^[a-z_]{1,64}$/.test(value)) report += `&${name}=${value}`;
		}
		reply.redirect(withRedirectParam(this.context.loginPath(), `${AUTHORIZE_PATH}?${back}`) + report, 303);
	}

	/** Back to the client, with the issuer (RFC 9207). */
	private toClient(reply: KratosReply, request: AuthorizeRequest, params: Record<string, string>): void {
		const { state, redirectUri } = request;
		reply.redirect(answerUrl(redirectUri, { ...params, state, iss: this.oauth.config.issuer }), 303);
	}

	private fail(reply: KratosReply, request: AuthorizeRequest, problem: OAuthRequestError): void {
		this.toClient(reply, request, { error: problem.error, error_description: problem.description });
	}

	private who(req: KratosRequest, request: AuthorizeRequest, session: SessionHandle) {
		return {
			guard: this.oauth.config.signInWith,
			userSource: this.oauth.userSource,
			userId: userIdOf(session),
			clientId: request.client.id,
			ip: req.ip,
		};
	}

	private async deny(
		req: KratosRequest,
		reply: KratosReply,
		request: AuthorizeRequest,
		session: SessionHandle,
	): Promise<void> {
		await this.auth.events.emit('oauth_denied', this.who(req, request, session));
		this.toClient(reply, request, { error: 'access_denied', error_description: 'The user said no.' });
	}

	private async allow(
		req: KratosRequest,
		reply: KratosReply,
		request: AuthorizeRequest,
		session: SessionHandle,
	): Promise<void> {
		const who = this.who(req, request, session);
		const { id, code } = await this.oauth.approve({ ...request, userId: who.userId });
		// revokeSessions() at this very moment ends sessions, then grants: when it missed this grant,
		// the session is gone by now
		if (!(await this.auth.getStore().sessions.find(session.idHash))) {
			await this.oauth.store.delete(id);
			return this.toLogin(reply, Object.entries(request.fields));
		}
		await this.auth.events.emit('oauth_authorized', { ...who, grantId: id, scopes: request.scopes });
		this.toClient(reply, request, { code });
	}
}

function consentViewCsp(base: string, formAction: string): string {
	const directives = base
		.split(';')
		.map(directive => directive.trim())
		.filter(directive => directive && !/^(form-action|frame-ancestors)\b/i.test(directive));
	return [...directives, `form-action 'self' ${formAction}`, "frame-ancestors 'none'"].join('; ');
}

// ==================================================================== token, revoke

type TokenAction = (oauth: OAuthServer, params: Params) => Promise<object>;

/** `POST /oauth/token` and `/oauth/revoke`: form in, JSON out, errors as RFC 6749 §5.2 wants them. */
function tokenHandler(auth: AuthService, oauth: OAuthServer, action: TokenAction): KratosHandler {
	return async (req, reply) => {
		reply.header('Cache-Control', 'no-store');
		reply.header('Pragma', 'no-cache');
		const refuse = (status: number, error: OAuthRequestError) =>
			reply.status(status).json({ error: error.error, error_description: error.description });
		const counters = auth.getStore().counters;
		const key = `oauth:token:${req.ip ?? 'unknown'}`;
		try {
			const params = formParams(req);
			if (!params) {
				throw new OAuthRequestError('invalid_request', `The request must be ${FORM_CONTENT_TYPE}.`);
			}
			reply.json(await action(oauth, params));
		} catch (error) {
			if (!(error instanceof OAuthRequestError)) {
				getLogger().error(`POST ${req.path} failed`, { error });
				refuse(500, new OAuthRequestError('server_error', 'The server failed. Try again later.'));
				return;
			}
			if (error.error !== 'temporarily_unavailable') {
				// Only failures are refused: a valid request works, whoever else shares its address
				const { count, resetAt } = await counters.increment(key, FAILURE_WINDOW_MS);
				if (count > FAILURES_PER_IP) {
					reply.header('Retry-After', String(Math.max(1, Math.ceil((resetAt - Date.now()) / 1000))));
					refuse(429, new OAuthRequestError('temporarily_unavailable', 'Too many failed requests.'));
					return;
				}
			}
			const status = { invalid_client: 401, temporarily_unavailable: 503 }[error.error as string] ?? 400;
			refuse(status, error);
		}
	};
}

const token: TokenAction = async (oauth, params) => {
	const client = oauth.client(required(params, 'client_id'));
	if (!client) throw new OAuthRequestError('invalid_client', 'This client is not known here.');
	const type = required(params, 'grant_type');
	if (type === 'authorization_code') {
		return oauth.exchange({
			client,
			code: required(params, 'code'),
			redirectUri: required(params, 'redirect_uri'),
			verifier: required(params, 'code_verifier'),
		});
	}
	if (type === 'refresh_token') {
		const scope = optional(params, 'scope');
		return oauth.refresh({
			client,
			token: required(params, 'refresh_token'),
			...(scope !== undefined ? { scopes: scopeList(scope) } : {}),
		});
	}
	throw new OAuthRequestError('unsupported_grant_type', 'grant_type is authorization_code or refresh_token.');
};

const revoke: TokenAction = async (oauth, params) => {
	// Any well-formed request gets a 200 (RFC 7009 §2.2): the token is not valid afterwards
	await oauth.revokeToken(required(params, 'token'), optional(params, 'client_id'));
	return {};
};

/** `/auth/connected-apps`, with a session of the `signInWith` guard. @internal */
export function connectedAppsRoutes(auth: AuthService, oauth: OAuthServer): OAuthRoute[] {
	const guards = [oauth.config.signInWith];
	return [
		{
			method: 'GET',
			path: '/connected-apps',
			handler: async (req, reply) => {
				if (!(await auth.authenticateRequest(req, reply, { guards, mode: 'required' }))) return;
				reply.json({ apps: await oauth.list(userIdOf(sessionHandleOf(req)!)) });
			},
		},
		{
			method: 'POST',
			path: '/connected-apps/:id/disconnect',
			handler: async (req, reply) => {
				if (!(await auth.authenticateRequest(req, reply, { guards, mode: 'required' }))) return;
				const ended = await oauth.revoke(String(req.params.id), userIdOf(sessionHandleOf(req)!));
				if (ended) reply.json({ status: 'disconnected' });
				else reply.status(404).json({ message: t('core:oauth.app_not_connected'), code: 'not_found' });
			},
		},
	];
}
