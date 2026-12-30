import Hapi, { Server, Request, ResponseToolkit } from '@hapi/hapi';
import Inert from '@hapi/inert';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import {
	KratosHttpAdapter,
	createReply,
	parseByteSize,
	type AdapterInitContext,
	type AdminSpaService,
	type KratosHandler,
	type ConnectMiddleware,
	type CorsOptions,
	type Panel,
	type RouteDefinition,
	type StaticMount,
	adminFileCacheControl,
	mountCacheControl,
	resolveStaticFile,
	type ResolvedStaticFile,
	hasAuthCredentials,
	applyServerTimeouts,
	bodyParserError,
	missingCredentialsResponse,
	adapterErrors,
	isMalformedAddress,
	classifyRequestBody,
	declaresBodyOver,
	parseFormBody,
} from '@maxal_studio/kratosjs';
import type { ClientFilter, ErrorResponse, ServerOptions } from '@maxal_studio/kratosjs';
import { HapiReplyDriver, toKratosRequest } from './driver.js';

/**
 * Send a file chosen by `resolveStaticFile` (a path already confined to its folder) with
 * its headers: content type, `Content-Encoding` of a precompressed sibling, caching.
 */
function sendStaticFile(h: ResponseToolkit, file: ResolvedStaticFile) {
	// confine:false — inert's default confinement rejects absolute paths
	const response = h.file(file.filePath, { confine: false }) as any;
	for (const [name, value] of Object.entries(file.headers)) {
		if (name === 'Content-Type') response.type(value);
		else if (name === 'Vary') response.vary('accept-encoding');
		else response.header(name, value);
	}
	return response;
}

export interface HapiAdapterOptions {
	/**
	 * Mount KratosJs onto an existing Hapi server instead of creating one.
	 * When provided, CORS is the host server's responsibility; the panel's routes
	 * still get their body limits (Hapi's per-route `payload.maxBytes`).
	 */
	app?: Server;

	/**
	 * @deprecated Use `panel.http({ bodyLimit })` (default '1mb') and
	 * `panel.route(method, path, { bodyLimit }, handler)` — both are honoured by
	 * this adapter. When set, this value replaces the panel default for routes
	 * without their own limit.
	 */
	bodyLimit?: string;
}

/** A form route's JSON payload that did not parse. */
const INVALID_JSON = Symbol('invalid-json');

/** Translate ':name' route params (Express/Fastify style) to Hapi's '{name}'. */
function toHapiPath(routePath: string): string {
	return routePath.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
}

/** Run a connect-style middleware against raw node req/res; resolves true if it responded. */
function runConnectMiddleware(mw: ConnectMiddleware, req: IncomingMessage, res: ServerResponse): Promise<boolean> {
	return new Promise((resolve, reject) => {
		let settled = false;
		res.on('finish', () => {
			if (!settled) {
				settled = true;
				resolve(true);
			}
		});
		mw(req, res, (err?: any) => {
			if (settled) return;
			settled = true;
			if (err) reject(err);
			else resolve(false);
		});
	});
}

/**
 * Hapi implementation of the KratosHttpAdapter contract.
 *
 * Hapi differs from Express/Fastify in two ways the adapter bridges:
 * - Responses are RETURNED from handlers (not mutated in place) — the reply's
 *   recorded state is replayed onto `h.response()` after the handler resolves.
 * - There is no connect-middleware system — the Vite dev server's middlewares run
 *   in an `onRequest` extension against the raw node req/res, with `h.abandon`
 *   when Vite serves the request. CORS and the SPA/asset fallback live in
 *   `onPreResponse`.
 *
 * @example
 * ```typescript
 * import { HapiAdapter } from '@maxal_studio/kratosjs-hapi';
 *
 * Panel.make('admin')
 *   .httpAdapter(new HapiAdapter())
 *   // ...
 *   .start(3000);
 * ```
 */
export class HapiAdapter extends KratosHttpAdapter {
	readonly name = 'hapi';

	private readonly server: Server;
	private readonly ownsServer: boolean;
	private notFound?: KratosHandler;
	private readonly bodyLimitOption?: string;
	private defaultBodyLimit = 1024 * 1024;
	private panel!: Panel;
	private cors: CorsOptions = false;
	private spa?: AdminSpaService;
	private devMiddlewares?: ConnectMiddleware;
	private inertRegistered = false;

	constructor(options: HapiAdapterOptions = {}) {
		super();
		this.ownsServer = !options.app;
		this.bodyLimitOption = options.bodyLimit;
		// Panel routes set their own payload.maxBytes; the server default only
		// affects the app's own routes.
		this.server =
			options.app ??
			Hapi.server(
				options.bodyLimit ? { routes: { payload: { maxBytes: parseByteSize(options.bodyLimit) } } } : {},
			);
	}

	private serverOptions?: ServerOptions;

	async init(ctx: AdapterInitContext): Promise<void> {
		this.serverOptions = ctx.server;
		this.panel = ctx.panel;
		this.cors = ctx.cors;
		this.securityHeaders = ctx.securityHeaders ?? {};
		// The panel's last-resort handler; on a server we don't own only when the app asked.
		this.notFound = ctx.notFound && (this.ownsServer || ctx.customNotFound) ? ctx.notFound : undefined;

		if (this.bodyLimitOption) {
			console.warn(
				'[kratosjs] new HapiAdapter({ bodyLimit }) is deprecated: use panel.http({ bodyLimit }) ' +
					'and per-route limits (panel.route(method, path, { bodyLimit }, handler)).',
			);
		}
		this.defaultBodyLimit = parseByteSize(this.bodyLimitOption ?? ctx.bodyLimit);

		await this.ensureInert();
		this.clientAllowed = ctx.clientAllowed;

		// A server we own: allowIps and CORS preflights before routing, for every request
		// (routes, files, the admin client, 404s). A shared server: the panel's own answers only.
		if (this.ownsServer) {
			this.server.ext('onRequest', (request, h) => {
				const refused = this.refuse(request, h);
				if (refused) return refused;
				if (isMalformedAddress(request.raw.req.url)) {
					const answer = this.panel.errorResponse(
						adapterErrors.badAddress(),
						toKratosRequest(request, this.panel),
					);
					return this.errorAnswer(h, answer).takeover();
				}
				if (
					this.cors !== false &&
					request.method === 'options' &&
					request.headers['access-control-request-method']
				) {
					const requestHeaders = request.headers['access-control-request-headers'];
					const response = h
						.response()
						.code(204)
						.header('access-control-allow-methods', 'GET,HEAD,PUT,PATCH,POST,DELETE');
					if (requestHeaders) response.header('access-control-allow-headers', String(requestHeaders));
					return response.takeover();
				}
				return h.continue;
			});
		}

		// CORS is applied manually (reflect origin + credentials) so behavior matches
		// every other adapter exactly, rather than Hapi's `origin: ['*']` semantics.
		this.server.ext('onPreResponse', (request, h) => this.onPreResponse(request, h));
	}

	private clientAllowed?: ClientFilter;

	/** The 403 for a client `allowIps` refuses (security headers come in onPreResponse), else undefined. */
	private refuse(request: Request, h: ResponseToolkit) {
		if (!this.clientAllowed || this.clientAllowed(request.info.remoteAddress, request.headers)) return undefined;
		return this.errorAnswer(
			h,
			this.panel.errorResponse(adapterErrors.ipNotAllowed(), toKratosRequest(request, this.panel)),
		).takeover();
	}

	private errorAnswer(h: ResponseToolkit, answer: ErrorResponse) {
		const response = h.response(answer.body as object).code(answer.status);
		for (const [name, value] of Object.entries(answer.headers)) response.header(name, value);
		return response;
	}

	private async ensureInert(): Promise<void> {
		if (!this.inertRegistered && this.ownsServer) {
			await this.server.register(Inert);
			this.inertRegistered = true;
		}
	}

	registerRoute(route: RouteDefinition): void {
		const form = route.body === 'form';
		const maxBytes = route.bodyLimit ? parseByteSize(route.bodyLimit) : this.defaultBodyLimit;
		this.server.route({
			method: route.method,
			path: toHapiPath(route.path),
			options: {
				cors: false,
				app: { kratos: true },
				// GET routes cannot take payload options in Hapi
				...(route.method === 'GET'
					? {}
					: {
							payload: {
								maxBytes,
								// Form routes: the raw body, parsed below (forms flat, by core)
								...(form ? { parse: false, output: 'data' as const } : {}),
							},
						}),
				// Before Hapi reads the payload: allowIps (shared server), credentials on
				// large-body routes, then the body's type (JSON only, or JSON and urlencoded
				// forms on `body: 'form'` routes: 415 otherwise; Hapi would parse forms too)
				ext: {
					onPreAuth: {
						method: (request: Request, h: ResponseToolkit) => {
							if (!this.ownsServer) {
								const refused = this.refuse(request, h);
								if (refused) return refused;
							}
							if (
								route.requiresCredentials &&
								!hasAuthCredentials(request.headers, route.requiresCredentials)
							) {
								const answer = missingCredentialsResponse(error =>
									this.panel.errorResponse(error, toKratosRequest(request, this.panel)),
								);
								return this.errorAnswer(h, answer).takeover();
							}
							const kind = classifyRequestBody(request.method, request.headers, route.body);
							if (kind === 'unsupported') {
								const answer = this.panel.errorResponse(
									adapterErrors.unsupportedMediaType(),
									toKratosRequest(request, this.panel),
								);
								return this.errorAnswer(h, answer).takeover();
							}
							// A declared body over the limit: 413 now (Hapi would read all of it first)
							if (kind !== 'none' && declaresBodyOver(request.headers, maxBytes)) {
								request.raw.req.resume();
								const answer = this.panel.errorResponse(
									adapterErrors.payloadTooLarge(),
									toKratosRequest(request, this.panel),
								);
								return this.errorAnswer(h, answer).takeover();
							}
							return h.continue;
						},
					},
				},
			},
			handler: async (request: Request, h: ResponseToolkit) => {
				const parsed = form ? this.parseRawBody(request) : request.payload;
				if (parsed === INVALID_JSON) {
					const answer = this.panel.errorResponse(
						adapterErrors.invalidJson(),
						toKratosRequest(request, this.panel, null),
					);
					return this.errorAnswer(h, answer);
				}
				const kratosRequest = toKratosRequest(request, this.panel, parsed);
				const driver = new HapiReplyDriver(h);
				const reply = createReply(driver);
				await route.handler(kratosRequest, reply);
				return driver.toResponse();
			},
		});
	}

	/** A form route's raw payload: a flat form, JSON, or nothing. */
	private parseRawBody(request: Request): unknown {
		const raw = request.payload;
		if (!Buffer.isBuffer(raw) || raw.length === 0) return undefined;
		const kind = classifyRequestBody(request.method, request.headers, 'form');
		if (kind === 'form') return parseFormBody(raw);
		try {
			return JSON.parse(raw.toString('utf-8'));
		} catch {
			return INVALID_JSON;
		}
	}

	useStatic(mount: StaticMount): void {
		const root = path.resolve(mount.directory);
		this.server.route({
			method: 'GET',
			path: `${mount.urlPath}/{param*}`,
			// A panel answer: its security headers on a shared server too
			options: { cors: false, app: { kratos: true } },
			handler: (request: Request, h: ResponseToolkit) => {
				if (!this.ownsServer) {
					const refused = this.refuse(request, h);
					if (refused) return refused;
				}
				const relative = String(request.params.param ?? '');
				// Upload folders: nosniff + a sandbox CSP so a stored file can't run script here,
				// and files sent as stored; other folders: a `.br`/`.gz` sibling when accepted
				const file = resolveStaticFile(root, relative, {
					acceptEncoding: request.headers['accept-encoding'],
					cacheControl: mountCacheControl(mount, relative),
					untrusted: mount.untrusted,
					precompressed: true,
				});
				// No such file (or outside the folder): inert answers the 404/403
				if (!file) return h.file(relative, { confine: root });
				return sendStaticFile(h, file);
			},
		});
	}

	async serveAdminSpa(spa: AdminSpaService): Promise<void> {
		this.spa = spa;

		if (spa.mode === 'development') {
			const dev = await spa.createDevServer();
			this.devMiddlewares = dev.middlewares;

			// Vite's connect middlewares serve modules/HMR/assets. They run before
			// routing against the raw node req/res; if Vite responds, Hapi abandons
			// the request. Non-asset paths (API routes, client routes) fall through.
			this.server.ext('onRequest', async (request, h) => {
				if (!this.devMiddlewares) return h.continue;
				// Vite's base middleware strips the panel path from raw.req.url; snapshot
				// the original pathname first so the SPA fallback can still scope by it.
				(request.app as any).kratosOrigPath = request.url.pathname;
				const handled = await runConnectMiddleware(this.devMiddlewares, request.raw.req, request.raw.res);
				return handled ? h.abandon : h.continue;
			});
		}
		// Production assets + the SPA shell are served from onPreResponse (below),
		// which layers the built bundle under any useStatic mounts — matching the
		// express adapter's static-fallback behavior.
	}

	/** CORS on every response + the SPA/asset fallback for unmatched GET/HEAD. */
	private async onPreResponse(request: Request, h: ResponseToolkit) {
		const response = request.response;
		const isBoom = 'isBoom' in response && response.isBoom;
		const statusCode = isBoom ? (response as any).output.statusCode : (response as any).statusCode;

		// SPA / static fallback for unmatched GET/HEAD requests under the panel path.
		if (this.spa && statusCode === 404 && this.spa.shouldFallback(request.method, this.originalPathname(request))) {
			const fallback = (!this.ownsServer && this.refuse(request, h)) || (await this.buildSpaFallback(request, h));
			if (fallback) {
				this.applyCors(request, fallback);
				this.applySecurityHeaders(request, fallback, true);
				return fallback.takeover();
			}
		}

		// Hapi refused a panel route's payload before the handler (too large, invalid JSON,
		// wrong content type): answer in the panel's error shape. Panel routes never answer
		// with a Boom themselves.
		if (isBoom && (request.route?.settings?.app as { kratos?: boolean } | undefined)?.kratos) {
			const bodyError = bodyParserError({ status: statusCode });
			if (bodyError) {
				const answer = this.panel.errorResponse(bodyError, toKratosRequest(request, this.panel));
				const replaced = h.response(answer.body as object).code(answer.status);
				for (const [name, value] of Object.entries(answer.headers)) replaced.header(name, value);
				this.applyCors(request, replaced as any);
				this.applySecurityHeaders(request, replaced as any);
				return replaced.takeover();
			}
		}

		// Nothing matched (Hapi's own 404, or a missing file under a static mount):
		// the panel's not-found handler. Panel and app routes answer through the reply
		// driver, never with a Boom, so their own 404s are left alone.
		if (this.notFound && isBoom && statusCode === 404) {
			const driver = new HapiReplyDriver(h);
			await this.notFound(toKratosRequest(request, this.panel), createReply(driver));
			const response = driver.toResponse();
			this.applyCors(request, response as any);
			this.applySecurityHeaders(request, response as any);
			return response.takeover();
		}

		this.applyCors(request, response as any);
		this.applySecurityHeaders(request, response as any);
		return h.continue;
	}

	/** The pre-Vite pathname (Vite strips the panel-path base from the raw URL in dev). */
	private originalPathname(request: Request): string {
		return ((request.app as any).kratosOrigPath as string | undefined) ?? request.url.pathname;
	}

	private async buildSpaFallback(request: Request, h: ResponseToolkit) {
		const spa = this.spa!;

		if (spa.mode === 'production') {
			// Try the built bundle first (hashed assets), then the SPA shell. The
			// request path is stripped of the panel-path prefix before mapping to a file.
			const relative = spa.assetRelativePath(request.url.pathname);
			const file = resolveStaticFile(spa.adminDistDir!, relative, {
				acceptEncoding: request.headers['accept-encoding'],
				cacheControl: adminFileCacheControl(relative),
				precompressed: true,
			});
			if (file) return sendStaticFile(h, file);
			return this.shellResponse(h, spa.getIndexHtml());
		}

		const dev = await spa.createDevServer();
		return this.shellResponse(h, await dev.renderIndexHtml(this.originalPathname(request) + request.url.search));
	}

	/** The SPA shell: HTML type, no-cache (it names the current hashed assets) and the document CSP. */
	private shellResponse(h: ResponseToolkit, html: string) {
		const response = h.response(html).code(200);
		for (const [name, value] of Object.entries(this.spa!.indexHeaders())) {
			if (name.toLowerCase() === 'content-type') response.type(value);
			else response.header(name, value);
		}
		return response;
	}

	private securityHeaders: Record<string, string> = {};

	/**
	 * Security headers: on every response of a server we own; on a shared server only on
	 * the panel's routes. A header the response already has wins.
	 */
	private applySecurityHeaders(request: Request, response: any, panelAnswer = false): void {
		if (!this.ownsServer && !panelAnswer && !(request.route?.settings?.app as any)?.kratos) return;
		const headers = response?.isBoom ? response.output.headers : response?.headers;
		if (!headers) return;
		for (const [name, value] of Object.entries(this.securityHeaders)) {
			if (headers[name] === undefined && headers[name.toLowerCase()] === undefined) headers[name] = value;
		}
	}

	private applyCors(request: Request, response: any): void {
		const cors = this.cors;
		if (cors === false) return;
		const rawOrigin = request.headers.origin;
		const requestOrigin = Array.isArray(rawOrigin) ? rawOrigin[0] : rawOrigin;

		let allowOrigin: string | undefined;
		if (cors.origin === true) {
			allowOrigin = requestOrigin || '*';
		} else if (typeof cors.origin === 'string') {
			allowOrigin = cors.origin;
		} else if (Array.isArray(cors.origin) && requestOrigin && cors.origin.includes(requestOrigin)) {
			allowOrigin = requestOrigin;
		}

		const setHeader = (name: string, value: string) => {
			if (response.isBoom) {
				response.output.headers[name] = value;
			} else {
				response.header(name, value);
			}
		};

		if (allowOrigin) {
			setHeader('access-control-allow-origin', allowOrigin);
			setHeader('vary', 'Origin');
		}
		if (cors.credentials) {
			setHeader('access-control-allow-credentials', 'true');
		}
	}

	async listen(port: number, callback?: () => void): Promise<void> {
		this.server.settings.port = port;
		if (this.serverOptions?.host) this.server.settings.host = this.serverOptions.host;
		applyServerTimeouts(this.server.listener, this.serverOptions);
		await this.server.start();
		this.started = true;
		callback?.();
	}

	/** listen() ran: panel.start() started the server, so panel.stop() stops it */
	private started = false;

	async close(): Promise<void> {
		await this.spa?.close();
		// A shared server the app starts itself is the app's to stop
		if (this.ownsServer || this.started) await this.server.stop();
		this.started = false;
	}

	getNative<T = unknown>(): T {
		return this.server as unknown as T;
	}

	getPort(): number {
		const port = this.server.info?.port;
		if (typeof port === 'number') {
			return port;
		}
		throw new Error('[kratosjs] Server is not listening');
	}
}
