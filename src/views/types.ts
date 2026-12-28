import type { RouteSchema } from '../http/routeSchema';
import type { RouteRateLimit } from '../http/routeRateLimit';
import type { HttpMethod, KratosReply, KratosRequest } from '../http/types';
import type { RouteBodyType } from '../http/bodies';
import type { RouteSecurityHeaders } from '../http/securityHeaders';
import type { FreshAuthOptions } from '../auth/freshAuth.js';

/**
 * The reply handed to a route handler registered via `panel.route(...)`. Adds
 * `view()` (render a React page) and `back()` (redirect to the referrer, optionally
 * flashing errors) on top of the neutral {@link KratosReply}. Every `.route()`
 * handler receives this, so any route may render a view or a plain JSON/HTML body.
 */
export interface KratosViewReply extends KratosReply {
	/**
	 * Render a React page. On a full browser navigation this returns SSR'd HTML with
	 * the page object embedded; on a client-router navigation (X-Kratos-View header)
	 * it returns the page object as JSON. Props may be values, promises, functions,
	 * or `lazyProp(...)` markers.
	 */
	view(component: string, props?: Record<string, unknown>, options?: ViewReplyOptions): Promise<void>;

	/**
	 * 303-redirect back to the Referer, optionally flashing `{ errors }`. Only a Referer on
	 * this site is followed; otherwise (or without one) it goes to `options.fallback`
	 * (default '/').
	 */
	back(data?: { errors?: Record<string, string> } & Record<string, unknown>, options?: { fallback?: string }): void;

	/**
	 * 303-redirect to the page the user asked for before signing in — the `?redirect=` that
	 * `viewAuth` put on the login URL (query or a posted `redirect` field) — when it is a
	 * path on this site; otherwise to `fallback` (default '/'). See `intendedPath()`.
	 */
	intended(fallback?: string): void;
}

export interface ViewReplyOptions {
	/**
	 * The HTTP status. Default: the status set earlier with `reply.status(code)` (by the
	 * handler or a route middleware), else 200 (404 in `panel.notFound()`). Applies to the
	 * HTML and the JSON (client router) answer alike; the router renders a page whatever
	 * its status.
	 */
	status?: number;
	/**
	 * `false`: a page without client JavaScript. The HTML has no inline page data, no entry
	 * script and no `modulepreload`, only its stylesheets, so it works under
	 * `default-src 'none'; style-src 'self'; form-action 'self'`. The props stay on the server
	 * (a client-router visit loads the page as a document). Click handlers, state and effects
	 * do not run; forms are plain posts to `{ body: 'form' }` routes. Default `true`.
	 */
	hydrate?: boolean;
	/**
	 * Give the page a `csrfToken` prop (the hidden `_csrf` field of a plain form). For a visitor
	 * without a session this sets the HttpOnly flow cookie. Default `true`; with
	 * `hydrate: false` only when the visitor is signed in, so an anonymous form needs
	 * `csrf: true`. No effect with `views({ csrf: false })`.
	 */
	csrf?: boolean;
}

/**
 * What an error page gets about the error thrown by a view route (see
 * `panel.errorView()`). `message` is safe to show; `error` is the thrown value, for
 * logging only — never send it to the client.
 */
export interface ViewErrorInfo {
	/** The answer's status: the `HttpError`'s, `400` for a `ValidationError`, else `500`. */
	status: number;
	/**
	 * The `HttpError`/`ValidationError` message; for any other error `'Internal server
	 * error'` (the raw message only with `NODE_ENV=development`).
	 */
	message: string;
	/** The machine-readable code (`not_found`, `internal_error`, the `HttpError`'s own). */
	code?: string;
	/** The request's id, to show on the page so a report leads to the logs. */
	requestId?: string;
	/** The thrown value (server-side only). */
	error: unknown;
}

/**
 * Renders the error page for `panel.errorView(handler)`. The status is already set on
 * `reply`; call `reply.view(...)` (or `reply.html(...)`). Nothing sent → the plain
 * built-in page.
 */
export type ErrorViewHandler = (
	req: KratosRequest,
	reply: KratosViewReply,
	error: ViewErrorInfo,
) => void | Promise<void>;

/** A terminal route handler (last argument to `panel.route`) — receives the view-capable reply. */
export type KratosViewHandler = (req: KratosRequest, reply: KratosViewReply) => void | Promise<void>;

/**
 * The `panel.route()` handler shape used for inference: like a middleware, but its
 * reply is the view-capable {@link KratosViewReply}. All-but-last arguments act as
 * middleware (they call `next`); the last is the terminal handler.
 */
export type KratosRouteFn<Req = KratosRequest> = (
	req: Req,
	reply: KratosViewReply,
	next: () => Promise<void>,
) => void | Promise<void>;

/** Config carried by the {@link adminRoute} marker middleware. */
export interface AdminRouteConfig {
	auth: 'required' | 'optional';
	/** Set by the `{ auth: 'required' }` route option: answer 401 when the panel has no auth. */
	failClosed?: boolean;
	/** The guard(s) accepted (default: the panel guard). Set by the `guard` route option. */
	guard?: string | string[];
	/** Abilities a token must hold (the `abilities` route option). */
	abilities?: string[];
}

/** Global configuration for the Views system, set via `panel.views(...)`. */
export interface ViewsConfig {
	/** App-root-relative HTML shell template file (default 'views.html'). */
	template?: string;
	/** Public URL base for built view assets (default '/views/'). */
	assetsBase?: string;
	/** Where `viewAuth` failures redirect a browser (default `${panelPath}/login`). */
	loginPath?: string;
	/**
	 * Check the session-bound CSRF token on writes (`csrfProtection()`, `{ body: 'form' }`
	 * routes) and share `csrfToken` with pages (default true). `false` turns both off.
	 */
	csrf?: boolean;
	/**
	 * The session guard(s) views sign users in with (`viewAuth`, the shared `auth.user`, the
	 * page's `csrfToken`). Default: the panel guard. A public site usually adds its own guard
	 * (`guards.web = sessionGuard({ users: 'players' })`) and names it here.
	 */
	guard?: string | string[];
	/** Asset version override for staleness checks (default: hash of the client manifest). */
	version?: string | (() => string);
	/**
	 * `<html lang>` (and `dir`) for each request. Default: the request's locale when the
	 * panel has more than one locale (`panel.i18n({ locales })`); a single-locale site keeps
	 * the template's `lang`. `false` never changes it; a function returns the tag to use
	 * (or `undefined` to keep the template's).
	 */
	htmlLang?: HtmlLangOption;
}

/** How views set `<html lang>`: see {@link ViewsConfig.htmlLang}. */
export type HtmlLangOption = boolean | ((req: KratosRequest, locale: string) => string | undefined);

export interface ResolvedViewsConfig {
	template: string;
	assetsBase: string;
	loginPath: string;
	csrf: boolean;
	guard?: string[];
	version?: string | (() => string);
	htmlLang?: HtmlLangOption;
}

export type ViewShareFn = (req: KratosRequest) => Record<string, unknown> | Promise<Record<string, unknown>>;

/** A buffered route (from `panel.route(...)`), resolved during `start()` into the route table. */
export interface BufferedRoute {
	method: HttpMethod;
	path: string;
	/** All-but-last act as middleware; the last is the terminal handler. */
	handlers: KratosRouteFn[];
	/** Present when marked via {@link adminRoute}: prefix basePath + attach auth. */
	admin?: AdminRouteConfig;
	source: 'app' | 'plugin';
	/** Options passed as `panel.route(method, path, options, ...handlers)`. */
	options?: RouteOptions;
}

/**
 * Per-route options: `panel.route(method, path, { bodyLimit: '10mb' }, handler)`.
 */
/** How a route appears in `panel.openapi()`. */
export interface RouteOpenApi {
	/** Unique operation name (client generators use it as the method name). */
	operationId?: string;
	summary?: string;
	description?: string;
	tags?: string[];
	deprecated?: boolean;
	/** Overrides the security derived from `auth` (`[{ bearerAuth: [] }]` when required). */
	security?: Record<string, string[]>[];
	/** Error statuses to list besides the derived ones (400, 401, 429) and `default`. */
	errors?: number[];
	/** Leave the route out of the document. */
	hidden?: boolean;
}

export interface RouteOptions<S extends RouteSchema = RouteSchema> {
	/**
	 * Run the panel's auth on this route (routes are public by default):
	 * - `'required'`: a signed-in user is needed (JSON 401 otherwise), `req.auth` is set;
	 * - `'optional'`: `req.auth` is set when a valid credential is sent, never blocks.
	 * The path is not prefixed (use `adminRoute(panel)` for `${basePath}` API routes; with
	 * it, this option replaces its `auth` setting).
	 */
	auth?: 'required' | 'optional';
	/**
	 * The guard(s) the route accepts (default: the panel guard), e.g. `'api'` for personal
	 * access tokens or `'web'` for a players' session. Implies `auth: 'required'` unless
	 * `auth: 'optional'` is given.
	 */
	guard?: string | string[];
	/**
	 * Abilities a token must hold (`tokenGuard`): 403 `missing_ability` otherwise. A session
	 * holds every ability. Implies `auth: 'required'` unless `auth: 'optional'` is given.
	 */
	abilities?: string[];
	/**
	 * Require a recent sign-in or confirmation (`POST /auth/confirm`): `{ within: '5m',
	 * methods: ['totp'] }`, or the name of an operation of the fresh-auth list. 403
	 * `fresh_auth_required` otherwise (a token never passes). Implies `auth: 'required'`.
	 */
	freshAuth?: FreshAuthOptions | string;
	/**
	 * JSON body size limit for this route (e.g. '10mb' or '4kb'). Unset = the panel
	 * default from `panel.http({ bodyLimit })` ('1mb'). A larger body gets a JSON 413.
	 */
	bodyLimit?: string;
	/**
	 * Validate `params`, `query` and `body` before the handler (400 `validation_failed`
	 * with the issues) and check 2xx JSON answers against `response[status]`. Any Standard
	 * Schema library works (zod, valibot, arktype). The handler's `req` is typed from it.
	 */
	schema?: S;
	/**
	 * Limit requests: `{ limit: 5, windowSeconds: 60, by: 'ip' | 'user' | (req) => key }`, or
	 * a list. Past the limit: 429 with `Retry-After`; every answer has `RateLimit-*` headers.
	 */
	rateLimit?: RouteRateLimit | RouteRateLimit[];
	/** How the route appears in `panel.openapi()`. */
	openapi?: RouteOpenApi;
	/**
	 * What the route accepts as a body. Default `'json'`: `application/json` only, any
	 * other body gets 415 `unsupported_media_type`. `'form'` also takes HTML form posts
	 * (`application/x-www-form-urlencoded`), parsed flat into `req.body` (every value a
	 * string, the first of a repeated key, brackets kept in the key, no nesting,
	 * `__proto__`/`constructor`/`prototype` dropped), up to `bodyLimit`.
	 */
	body?: RouteBodyType;
	/**
	 * Change the panel's security headers for this route's answers. A
	 * `contentSecurityPolicy` function gets the policy the answer would have had (the
	 * document policy for HTML, the API policy otherwise).
	 *
	 * @example { securityHeaders: { frameOptions: 'SAMEORIGIN', contentSecurityPolicy: base => `${base}; upgrade-insecure-requests` } }
	 */
	securityHeaders?: RouteSecurityHeaders;
}
