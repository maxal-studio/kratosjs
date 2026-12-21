import type { KratosLogger } from './logger';
import type { ServerOptions } from './serverOptions';
import type { TrustProxy } from './clientIp';
import type { RouteBodyType } from './bodies';
import type { Panel } from '../Panel';
import type { AuthUser, RequestAuth } from '../auth/types';
import type { RegisteredResource } from '../panel/types';
import type { SerializedForm } from '../formbuilder/types';
import type { UploadMediaOptions, UploadMediaResult } from '../panel/mediaUpload';
import type { AdminSpaService } from './adminSpa';

/**
 * HTTP methods supported by the route table.
 */
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/**
 * Site-wide public metadata for SEO, set via `panel.publicMetadata(...)`. The common
 * SEO fields are first-class; extra fields are allowed. `title` defaults to the panel
 * title (`.title(...)`) when omitted.
 */
export interface PublicMetadata {
	/** Page/site title. Defaults to the panel title when not set. */
	title?: string;
	/** Meta description. */
	description?: string;
	/** Meta keywords — a comma-separated string or a list. */
	keywords?: string | string[];
	/** Any additional public metadata fields. */
	[key: string]: unknown;
}

/**
 * Framework-neutral HTTP request.
 *
 * Adapters build this from their native request via {@link import('./request').buildKratosRequest};
 * the Kratos pipeline then populates `authUser`, `panelResource`, etc. Handler code written
 * against this type runs unchanged on any HTTP adapter (Express, Fastify, ...).
 */
export interface KratosRequest {
	/** Uppercase HTTP method: 'GET', 'POST', ... */
	method: string;

	/** URL path without the query string, e.g. '/kratosjs/api/users/list' */
	path: string;

	/** Path including the query string, e.g. '/greet?name=x' */
	url: string;

	/** 'http' or 'https' (honors x-forwarded-proto when the adapter provides it) */
	protocol: string;

	/** Host header value, e.g. 'localhost:3000' */
	host?: string;

	/** Client IP address (for rate-limit / audit hooks) */
	ip?: string;

	/** Named path parameters from the route pattern (':resource', ':id', ...) */
	params: Record<string, string>;

	/** Parsed query string parameters */
	query: Record<string, any>;

	/** Parsed request body (JSON) */
	body: any;

	/** Request headers, lowercase keys */
	headers: Record<string, string | string[] | undefined>;

	/** Parsed cookies from the Cookie header */
	cookies: Record<string, string>;

	/** Case-insensitive single-header accessor (first value when the header repeats) */
	header(name: string): string | undefined;

	/**
	 * Escape hatch: the framework-native request object
	 * (express.Request, FastifyRequest, node IncomingMessage, ...).
	 */
	raw: unknown;

	// ---- Populated by the Kratos pipeline (never by adapters) ----

	/**
	 * The request's id: the incoming `X-Request-Id` when the panel trusts it
	 * (`panel.http({ requestIdHeader })`, or `trustProxy` set), else a random UUID. Sent back
	 * as `X-Request-Id`, added to error bodies (`requestId`) and to every `req.log` line.
	 */
	id: string;

	/** The panel's logger with this request's id on every line (`panel.logger()`). */
	log: KratosLogger;

	/** The Panel handling this request */
	panel: Panel;

	/** Authenticated user (present after the auth pipeline step; absent on optional-auth routes without a token) */
	authUser?: AuthUser;
	/**
	 * Who the request is authenticated as (5.0 guards): the guard, the user source, the user,
	 * the session or the personal access token, and `can(ability)`. `authUser` is `auth.user`.
	 */
	auth?: RequestAuth;

	/**
	 * Site-wide public metadata configured with `panel.publicMetadata(...)`. Populated by
	 * the `publicMetadata()` middleware; use it to build per-page SEO, e.g.
	 * `req.publicMetadata?.title + ' — Blog'`.
	 */
	publicMetadata?: PublicMetadata;

	/** The registered resource for the current route (present on `/:resource/...` routes) */
	panelResource?: RegisteredResource;

	/**
	 * Transform media fields in request data to storage format. A key the client sends must
	 * come with the receipt of the signed-in user's upload (`{ key, receipt }`), or 400.
	 * Pass the stored values being saved over as `existing`: keys they hold are kept as they are.
	 */
	transformMediaFieldsForStorage(
		data: Record<string, any>,
		formSchema: SerializedForm,
		existing?: Record<string, any> | null,
	): Promise<void>;

	/** Format a media key with bucket information */
	formatMediaKey(key: string, bucketName?: string): Promise<{ key: string; bucket: string }>;

	/** Resolve a media value to a URL */
	resolveMediaUrl(mediaValue: any): Promise<string | undefined>;

	/**
	 * Upload a file through the panel's media pipeline for the signed-in user
	 * (`panel.uploadMedia(file, { user: req.authUser, checkAccess: true, ...options })`).
	 * Returns `{ key, url, bucket, receipt }`.
	 */
	uploadMedia(file: Buffer | Uint8Array, options?: UploadMediaOptions): Promise<UploadMediaResult>;
}

/**
 * Cookie attributes for {@link KratosReply.cookie}.
 * `maxAge` is in milliseconds (Express convention, preserved from v1);
 * core converts to seconds when serializing the Set-Cookie header.
 */
export interface CookieOptions {
	httpOnly?: boolean;
	secure?: boolean;
	sameSite?: 'lax' | 'strict' | 'none';
	path?: string;
	domain?: string;
	/** Lifetime in milliseconds */
	maxAge?: number;
	expires?: Date;
}

/**
 * Framework-neutral HTTP response.
 *
 * Implemented once by core over a {@link ReplyDriver} so status/header/cookie/redirect
 * semantics are identical on every adapter. `json`, `send`, `html`, `redirect` are
 * terminal — calling a second terminal method throws in development.
 */
export interface KratosReply {
	/** The status sent (or to be sent): 200 until `status()` or `redirect()` sets another. */
	readonly statusCode: number;
	/**
	 * A header on the answer (case-insensitive): one set with `header()`, else one the
	 * framework or its middleware set (when the adapter can read it).
	 */
	getHeader(name: string): string | undefined;
	status(code: number): this;
	header(name: string, value: string): this;
	cookie(name: string, value: string, options?: CookieOptions): this;
	clearCookie(name: string, options?: Pick<CookieOptions, 'path' | 'domain'>): this;

	/** Send a JSON response (sets Content-Type: application/json) */
	json(payload: unknown): void;

	/** Send a raw body. Set Content-Type via header() first; defaults to text/plain. */
	send(body: string | Buffer): void;

	/** Send an HTML response (sets Content-Type: text/html; charset=utf-8) */
	html(body: string): void;

	/** Real HTTP redirect via the Location header (302 by default) */
	redirect(url: string, statusCode?: number): void;

	/** JSON-level redirect helper: responds `{ redirect: path, ...data }` (v1 `res.redirectTo`) */
	redirectTo(path: string, data?: Record<string, any>): void;

	/** True once a terminal method ran — the pipeline stops when a step has responded */
	readonly sent: boolean;

	/** Escape hatch: the framework-native response object */
	raw: unknown;
}

/**
 * Neutral route handler. Custom routes, plugin routes, and (fully composed) panel routes
 * all have this shape.
 */
export type KratosHandler = (req: KratosRequest, reply: KratosReply) => void | Promise<void>;

/**
 * Neutral middleware. Call `next()` to continue the chain; respond via `reply`
 * (without calling `next()`) to short-circuit.
 */
export type KratosMiddleware = (
	req: KratosRequest,
	reply: KratosReply,
	next: () => Promise<void>,
) => void | Promise<void>;

/**
 * What `panel.registerRoute()` accepts: a final handler `(req, reply)` or — for
 * every argument but the last — middleware that also receives `next`.
 * One type (instead of a union) so TypeScript can contextually infer the
 * parameter types of inline arrow functions.
 */
export type KratosRouteHandler = (
	req: KratosRequest,
	reply: KratosReply,
	next: () => Promise<void>,
) => void | Promise<void>;

/**
 * One entry of the declarative route table core hands to the HTTP adapter.
 * `handler` is fully composed — auth, ORM context, request context, and error handling
 * are already wrapped inside it. Adapters never implement middleware semantics.
 */
export interface RouteDefinition {
	method: HttpMethod;

	/**
	 * Absolute route path (already prefixed with the panel base path).
	 * Pattern language is ':name' segments only — no regexes, wildcards, or optional segments.
	 */
	path: string;

	/** The fully composed handler for this route */
	handler: KratosHandler;

	/** Where the route came from (debugging / getRegisteredRoutes) */
	source: 'panel' | 'auth' | 'plugin' | 'app';

	/**
	 * JSON body size limit for this route, e.g. '10mb'. Unset = the panel default
	 * (`AdapterInitContext.bodyLimit`). Adapters must answer a larger body with a
	 * JSON 413 and never parse it.
	 */
	bodyLimit?: string;

	/**
	 * The route needs a signed-in user and has a large `bodyLimit` (the media upload
	 * routes, `panel.route(..., { bodyLimit, auth: 'required' })`). Adapters must answer
	 * {@link import('./credentials').MISSING_CREDENTIALS} (401) before reading the body
	 * when the request carries none of the credentials the route accepts
	 * (`hasAuthCredentials(headers, route.requiresCredentials)`), so anonymous clients can't
	 * make the server parse large bodies. The credential itself is still verified by the
	 * handler. The panel gives a {@link import('./credentials').CredentialSpec} (its guards'
	 * session cookies, and whether a bearer token counts); `true` means any of them.
	 */
	requiresCredentials?: boolean | import('./credentials').CredentialSpec;

	/**
	 * What the route accepts as a request body (`panel.route(..., { body })`):
	 * - `'json'` (unset, the default): `application/json` only;
	 * - `'form'`: `application/json` or `application/x-www-form-urlencoded`, the latter
	 *   parsed flat with {@link import('./bodies').parseFormBody} (key → string, no nesting).
	 *
	 * Adapters answer any other body with 415 `unsupported_media_type`
	 * ({@link import('./bodies').classifyRequestBody}) before reading it, and read a form
	 * body up to the route's limit like a JSON one.
	 */
	body?: RouteBodyType;
}

/**
 * A static-files mount (`panel.useStatic(urlPath, directory)`).
 */
export interface StaticMount {
	urlPath: string;
	directory: string;
	/**
	 * The folder holds user uploads. Adapters must add {@link import('./staticFiles').untrustedFileHeaders}
	 * to every file they serve from it (nosniff, and a sandbox CSP / attachment for HTML, SVG and
	 * other active types), so an uploaded file cannot run script on the app's origin.
	 */
	untrusted?: boolean;
	/**
	 * Every file is named by its content hash (a build's `assets/`, such as the views client's):
	 * adapters serve them with `Cache-Control: public, max-age=31536000, immutable`
	 * ({@link import('./staticFiles').mountCacheControl}).
	 */
	immutable?: boolean;
}

/**
 * CORS configuration passed to adapters. `false` disables CORS handling.
 */
export type CorsOptions = { origin: boolean | string | string[]; credentials: boolean } | false;

/**
 * Everything an adapter needs to create and configure its native app.
 * Passed to {@link import('./KratosHttpAdapter').KratosHttpAdapter.init}.
 */
export interface AdapterInitContext {
	panel: Panel;

	/** Panel base path, e.g. '/kratosjs/api' */
	basePath: string;

	/**
	 * Admin UI mount path, e.g. '/admin'. `'/'` (the default) means the SPA is a
	 * whole-domain catch-all; a non-root value scopes the SPA + its assets to that
	 * path so everything outside it falls through (404 / the app's own routes).
	 */
	panelPath: string;

	/**
	 * Default JSON body size limit for routes without their own `bodyLimit`
	 * (`panel.http({ bodyLimit })`, default '1mb'). Human-readable byte size.
	 * Routes may raise or lower it via {@link RouteDefinition.bodyLimit}; the
	 * panel's media upload routes carry `panel.http({ uploadBodyLimit })` ('50mb').
	 */
	bodyLimit: string;

	/** CORS policy. `false` (the default since 4.0) = no CORS headers at all. */
	cors: CorsOptions;

	/**
	 * Headers to send with every response the panel serves (`panel.http({ securityHeaders })`,
	 * resolved by core): routes, static files, the admin client, errors answered before a
	 * route runs, preflights and 404s. They carry the API policy
	 * (`Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`); HTML documents
	 * get the document policy on top: the admin shell from {@link AdminSpaService.indexHeaders},
	 * core's `reply.html()` and views by themselves. A header a handler or a static mount sets
	 * itself wins. On an app the adapter does not own, send them on the panel's own answers.
	 */
	securityHeaders?: Record<string, string>;

	/**
	 * `panel.http({ allowIps })`: whether the client of a request may be served, from the
	 * connecting address and the headers (core resolves the client IP with `trustProxy`).
	 * Unset: every client is. Adapters call it first, for every request the panel serves
	 * (routes before their body is read, static files, the admin client, CORS preflights and
	 * 404s), and answer `panel.errorResponse(adapterErrors.ipNotAllowed(), req)` (403) when
	 * it returns false. On an app the adapter does not own, only the panel's own answers.
	 */
	clientAllowed?: ClientFilter;

	/**
	 * `panel.http({ trustProxy })`, unset by default. Core resolves `KratosRequest.ip`
	 * from {@link KratosRequestInit.remoteAddress} and `X-Forwarded-For` with it; an
	 * adapter may also apply it to its framework (Express sets `trust proxy`) so raw
	 * framework handlers agree.
	 */
	trustProxy?: TrustProxy;

	/**
	 * Answers a request that no route, static mount or SPA fallback handled: the app's
	 * `panel.notFound()` handler for paths outside the API base path, else a JSON
	 * `404 { message }`. An adapter that owns its server calls it last; on an app it
	 * shares (NestJS, `new ExpressAdapter({ app })`), only when {@link customNotFound}.
	 * Optional for adapters written before 4.0 (they keep their own 404).
	 */
	notFound?: KratosHandler;

	/** True when the app configured `panel.notFound()`. */
	customNotFound?: boolean;

	/**
	 * `panel.http({ host, requestTimeout, headersTimeout, keepAliveTimeout })`: apply them
	 * to the server the adapter creates (core's `applyServerTimeouts()` does the timeouts).
	 * Optional for adapters written before 4.0.
	 */
	server?: ServerOptions;
}

/** See {@link AdapterInitContext.clientAllowed}. */
export type ClientFilter = (
	remoteAddress: string | undefined,
	headers: Record<string, string | string[] | undefined>,
) => boolean;

/**
 * The raw material adapters hand to {@link import('./request').buildKratosRequest}.
 * Everything derivable (cookies, header lookup, media helpers) is filled in by core.
 */
export interface KratosRequestInit {
	method: string;
	/** Path including query string */
	url: string;
	protocol: string;
	host?: string;
	/** The framework's client address (used when `trustProxy` is unset). */
	ip?: string;
	/** The connecting socket's address; with `trustProxy` set, core resolves `ip` from it. */
	remoteAddress?: string;
	params?: Record<string, string>;
	query?: Record<string, any>;
	body?: any;
	headers: Record<string, string | string[] | undefined>;
	raw: unknown;
	panel: Panel;
}

/**
 * The 5-method surface an adapter implements so core can drive its native response.
 * Core's {@link import('./reply').createReply} builds the full {@link KratosReply} on top,
 * guaranteeing identical cookie/redirect/error semantics on every framework.
 */
export interface ReplyDriver {
	setStatus(code: number): void;
	setHeader(name: string, value: string): void;
	/** Append without clobbering (multiple Set-Cookie headers) */
	appendHeader(name: string, value: string): void;
	/**
	 * A header already on the native response (set by the framework or its middleware,
	 * e.g. CORS's `Vary: Origin`), so core can merge instead of overwrite. Optional.
	 */
	getHeader?(name: string): string | undefined;
	/** Terminal: write the body and end the response */
	sendBody(body: string | Buffer): void;
	/** The framework-native response object */
	raw: unknown;
}
