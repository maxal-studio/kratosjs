import Koa, { Context, Next } from 'koa';
import Router from '@koa/router';
import { bodyParser } from '@koa/bodyparser';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import fs from 'node:fs';
import {
	KratosHttpAdapter,
	createReply,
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
	BodyLimitTable,
	DEFAULT_BODY_LIMIT,
	hasAuthCredentials,
	applyServerTimeouts,
	bodyParserError,
	missingCredentialsResponse,
	adapterErrors,
	isMalformedAddress,
	classifyRequestBody,
	declaresBodyOver,
	parseFormBody,
	readRawBody,
	BODY_TOO_LARGE,
} from '@maxal_studio/kratosjs';
import type { ClientFilter, ErrorResponse, ServerOptions } from '@maxal_studio/kratosjs';
import { KoaReplyDriver, toKratosRequest } from './driver.js';

export interface KoaAdapterOptions {
	/**
	 * Mount KratosJs onto an existing Koa app instead of creating one. The panel's
	 * body parser, CORS, routes, and admin SPA middleware are appended to it.
	 */
	app?: Koa;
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
 * Serve a file from rootDir if it exists (guards path traversal), or its precompressed
 * `.br`/`.gz` sibling when accepted (never for upload folders), with its `Cache-Control`.
 * Returns true if served.
 */
function serveFileFrom(
	ctx: Context,
	rootDir: string,
	requestPath: string,
	options: { untrusted?: boolean; cacheControl?: (relativePath: string) => string | undefined } = {},
): boolean {
	let relative: string;
	try {
		relative = decodeURIComponent(requestPath).replace(/^\/+/, '');
	} catch {
		return false;
	}
	const file = resolveStaticFile(rootDir, relative, {
		acceptEncoding: ctx.get('accept-encoding'),
		cacheControl: options.cacheControl?.(relative),
		// Upload folders: nosniff + a sandbox CSP so a stored file can't run script here
		untrusted: options.untrusted,
		precompressed: true,
	});
	if (!file) return false;
	ctx.set(file.headers);
	ctx.body = fs.readFileSync(file.filePath);
	return true;
}

/**
 * Koa implementation of the KratosHttpAdapter contract.
 *
 * Koa has no built-in router (@koa/router provides `:param` routing) and flushes
 * the response lazily after the middleware chain. The adapter buffers routes and
 * static mounts, then assembles the middleware stack in the correct order at
 * listen() — body parser, CORS, router, static mounts, then the admin SPA (Vite
 * dev middleware via the raw node req/res, or static production serving). CORS and
 * static serving are handled directly to keep the dependency surface small.
 *
 * @example
 * ```typescript
 * import { KoaAdapter } from '@maxal_studio/kratosjs-koa';
 *
 * Panel.make('admin')
 *   .httpAdapter(new KoaAdapter())
 *   // ...
 *   .start(3000);
 * ```
 */
export class KoaAdapter extends KratosHttpAdapter {
	readonly name = 'koa';

	private readonly app: Koa;
	private readonly router: Router;
	private panel!: Panel;
	private bodyLimits = new BodyLimitTable(DEFAULT_BODY_LIMIT);
	/** One body parser per distinct limit (in bytes) */
	private readonly bodyParsers = new Map<string, ReturnType<typeof bodyParser>>();
	private cors: CorsOptions = false;
	private staticMounts: StaticMount[] = [];
	private spa?: AdminSpaService;
	private devMiddlewares?: ConnectMiddleware;
	private server?: Server;
	private readonly ownsApp: boolean;
	private notFound?: KratosHandler;

	constructor(options: KoaAdapterOptions = {}) {
		super();
		this.ownsApp = !options.app;
		this.app = options.app ?? new Koa();
		this.router = new Router();
	}

	private serverOptions?: ServerOptions;

	init(ctx: AdapterInitContext): void {
		this.serverOptions = ctx.server;
		this.panel = ctx.panel;
		// The panel's last-resort handler; on an app we don't own only when the app asked.
		this.notFound = ctx.notFound && (this.ownsApp || ctx.customNotFound) ? ctx.notFound : undefined;
		this.bodyLimits = new BodyLimitTable(ctx.bodyLimit);
		this.cors = ctx.cors;
		this.securityHeaders = ctx.securityHeaders ?? {};
		this.clientAllowed = ctx.clientAllowed;
	}

	private securityHeaders: Record<string, string> = {};
	private clientAllowed?: ClientFilter;

	/**
	 * The panel's security headers, then `allowIps`: false (403 sent) when the client may
	 * not be served.
	 */
	private admit(ctx: Context): boolean {
		ctx.set(this.securityHeaders);
		if (!this.clientAllowed || this.clientAllowed(ctx.req.socket?.remoteAddress, ctx.headers)) return true;
		ctx.req.resume();
		this.sendErrorResponse(
			ctx,
			this.panel.errorResponse(adapterErrors.ipNotAllowed(), toKratosRequest(ctx, this.panel)),
		);
		return false;
	}

	registerRoute(route: RouteDefinition): void {
		this.bodyLimits.add(route);
		const method = route.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
		// @koa/router understands ':param' natively — no path translation needed.
		this.router[method](route.path, async (ctx: Context) => {
			if (!this.ownsApp && !this.admit(ctx)) return;
			const reply = createReply(new KoaReplyDriver(ctx));
			await route.handler(toKratosRequest(ctx, this.panel), reply);
		});
	}

	useStatic(mount: StaticMount): void {
		this.staticMounts.push(mount);
	}

	async serveAdminSpa(spa: AdminSpaService): Promise<void> {
		this.spa = spa;
		if (spa.mode === 'development') {
			const dev = await spa.createDevServer();
			this.devMiddlewares = dev.middlewares;
		}
	}

	async listen(port: number, callback?: () => void): Promise<void> {
		this.assembleMiddleware();
		await new Promise<void>(resolve => {
			const onListening = () => {
				callback?.();
				resolve();
			};
			const host = this.serverOptions?.host;
			this.server = host ? this.app.listen(port, host, onListening) : this.app.listen(port, onListening);
			applyServerTimeouts(this.server, this.serverOptions);
		});
	}

	/** Wire the middleware stack in order. Called once, from listen(). */
	private assembleMiddleware(): void {
		// Security headers and allowIps on every response of an app we own (routes, static
		// files, the admin client, preflights, 404s); on a shared app only on the panel's own
		if (this.ownsApp) {
			this.app.use(async (ctx, next) => {
				if (!this.admit(ctx)) return;
				if (isMalformedAddress(ctx.req.url)) {
					ctx.req.resume();
					this.sendErrorResponse(
						ctx,
						this.panel.errorResponse(adapterErrors.badAddress(), toKratosRequest(ctx, this.panel)),
					);
					return;
				}
				try {
					await next();
				} catch (error) {
					// Koa's own error answer removes every header set so far (the security
					// headers too): answer in the panel's error shape, with them
					if (ctx.headerSent || !ctx.writable) throw error;
					this.sendErrorResponse(ctx, this.panel.errorResponse(error, toKratosRequest(ctx, this.panel)));
					ctx.set(this.securityHeaders);
				}
			});
		}
		this.app.use((ctx, next) => this.bodyMiddleware(ctx, next));
		this.app.use((ctx, next) => this.corsMiddleware(ctx, next));
		this.app.use(this.router.routes());

		for (const mount of this.staticMounts) {
			this.app.use((ctx, next) => this.staticMiddleware(ctx, next, mount));
		}

		if (this.spa) {
			if (this.devMiddlewares) {
				this.app.use((ctx, next) => this.viteMiddleware(ctx, next));
			} else if (this.spa.mode === 'production') {
				this.app.use((ctx, next) => this.prodAssetMiddleware(ctx, next));
			}
			this.app.use((ctx, next) => this.spaFallback(ctx, next));
		}

		// Last: nothing answered → the panel's not-found handler
		if (this.notFound) {
			const notFound = this.notFound;
			this.app.use(async ctx => {
				await notFound(toKratosRequest(ctx, this.panel), createReply(new KoaReplyDriver(ctx)));
			});
		}
	}

	/**
	 * Body parsing with the matched route's limit; body errors answer JSON. Panel routes
	 * read JSON only (forms too on `body: 'form'` routes, parsed flat by core); any other
	 * body gets 415 before it is read.
	 */
	private async bodyMiddleware(ctx: Context, next: Next): Promise<void> {
		const { limit, requiresCredentials, body, matched } = this.bodyLimits.match(ctx.method, ctx.path);
		// A panel route on a shared app: its headers and allowIps before the body is read
		if (matched && !this.ownsApp && !this.admit(ctx)) return;
		// Large-body routes that need a user: no credentials, no body read
		if (requiresCredentials && !hasAuthCredentials(ctx.headers, requiresCredentials)) {
			this.sendErrorResponse(
				ctx,
				missingCredentialsResponse(error => this.panel.errorResponse(error, toKratosRequest(ctx, this.panel))),
			);
			return;
		}
		const kind = matched ? classifyRequestBody(ctx.method, ctx.headers, body) : 'json';
		if (kind === 'unsupported') {
			ctx.req.resume();
			this.sendErrorResponse(
				ctx,
				this.panel.errorResponse(adapterErrors.unsupportedMediaType(), toKratosRequest(ctx, this.panel)),
			);
			return;
		}
		// A declared body over the limit: 413 before it is read
		if (matched && kind !== 'none' && declaresBodyOver(ctx.headers, limit)) {
			ctx.req.resume();
			this.sendErrorResponse(
				ctx,
				this.panel.errorResponse(adapterErrors.payloadTooLarge(), toKratosRequest(ctx, this.panel)),
			);
			return;
		}
		if (kind === 'none') {
			await next();
			return;
		}
		if (kind === 'form') {
			const raw = await readRawBody(ctx.req, limit);
			if (raw === BODY_TOO_LARGE) {
				this.sendErrorResponse(
					ctx,
					this.panel.errorResponse(adapterErrors.payloadTooLarge(), toKratosRequest(ctx, this.panel)),
				);
				return;
			}
			(ctx.request as { body?: unknown }).body = raw.length > 0 ? parseFormBody(raw) : undefined;
			await next();
			return;
		}
		const key = `${limit}:${matched}`;
		let parser = this.bodyParsers.get(key);
		if (!parser) {
			// Panel routes: JSON only (forms are read on `body: 'form'` routes alone, by core's
			// flat parser). The app's own routes on a shared app keep koa-bodyparser's defaults.
			parser = matched
				? bodyParser({ jsonLimit: limit, encoding: 'utf-8', enableTypes: ['json'] })
				: bodyParser({ jsonLimit: limit, encoding: 'utf-8' });
			this.bodyParsers.set(key, parser);
		}
		let parsed = false;
		try {
			await parser(ctx, async () => {
				parsed = true;
			});
		} catch (error: any) {
			const bodyError = bodyParserError(error);
			if (bodyError) {
				this.sendErrorResponse(ctx, this.panel.errorResponse(bodyError, toKratosRequest(ctx, this.panel)));
				return;
			}
			throw error;
		}
		if (parsed) await next();
	}

	/** Send an error answer built by the panel (`panel.http({ formatError })`). */
	private sendErrorResponse(ctx: Context, answer: ErrorResponse): void {
		for (const [name, value] of Object.entries(answer.headers)) ctx.set(name, value);
		ctx.status = answer.status;
		ctx.body = answer.body;
	}

	private async corsMiddleware(ctx: Context, next: Next): Promise<void> {
		this.applyCors(ctx);
		if (this.cors !== false && ctx.method === 'OPTIONS' && ctx.get('access-control-request-method')) {
			ctx.set('access-control-allow-methods', 'GET,HEAD,PUT,PATCH,POST,DELETE');
			const requestHeaders = ctx.get('access-control-request-headers');
			if (requestHeaders) {
				ctx.set('access-control-allow-headers', requestHeaders);
			}
			ctx.status = 204;
			ctx.body = null;
			return;
		}
		await next();
	}

	private applyCors(ctx: Context): void {
		const cors = this.cors;
		if (cors === false) return;
		const requestOrigin = ctx.get('Origin');

		let allowOrigin: string | undefined;
		if (cors.origin === true) {
			allowOrigin = requestOrigin || '*';
		} else if (typeof cors.origin === 'string') {
			allowOrigin = cors.origin;
		} else if (Array.isArray(cors.origin) && requestOrigin && cors.origin.includes(requestOrigin)) {
			allowOrigin = requestOrigin;
		}

		if (allowOrigin) {
			ctx.set('access-control-allow-origin', allowOrigin);
			ctx.vary('Origin');
		}
		if (cors.credentials) {
			ctx.set('access-control-allow-credentials', 'true');
		}
	}

	private async staticMiddleware(ctx: Context, next: Next, mount: StaticMount): Promise<void> {
		if (ctx.method !== 'GET' && ctx.method !== 'HEAD') {
			return next();
		}
		if (ctx.path === mount.urlPath || ctx.path.startsWith(`${mount.urlPath}/`)) {
			if (!this.ownsApp && !this.admit(ctx)) return;
			const served = serveFileFrom(ctx, mount.directory, ctx.path.slice(mount.urlPath.length), {
				untrusted: mount.untrusted,
				cacheControl: relative => mountCacheControl(mount, relative),
			});
			if (served) {
				return;
			}
		}
		return next();
	}

	private async viteMiddleware(ctx: Context, next: Next): Promise<void> {
		if (!this.devMiddlewares) {
			return next();
		}
		const handled = await runConnectMiddleware(this.devMiddlewares, ctx.req, ctx.res);
		if (handled) {
			// Vite wrote directly to the raw response — tell Koa not to touch it.
			ctx.respond = false;
			return;
		}
		return next();
	}

	private async prodAssetMiddleware(ctx: Context, next: Next): Promise<void> {
		const spa = this.spa!;
		const candidate = (ctx.method === 'GET' || ctx.method === 'HEAD') && spa.isUnderPanelPath(ctx.path);
		if (candidate && !this.ownsApp && !this.admit(ctx)) return;
		if (
			candidate &&
			serveFileFrom(ctx, spa.adminDistDir!, spa.assetRelativePath(ctx.path), {
				cacheControl: adminFileCacheControl,
			})
		) {
			return;
		}
		return next();
	}

	private async spaFallback(ctx: Context, next: Next): Promise<void> {
		const spa = this.spa!;
		// Vite's base middleware strips the panel path from ctx.req.url (and thus ctx.path)
		// in dev; ctx.originalUrl is immutable, so scope the fallback against it.
		const originalPath = ctx.originalUrl.split('?')[0];
		if (!spa.shouldFallback(ctx.method, originalPath)) {
			return next(); // not-found handler (or Koa's 404)
		}
		if (!this.ownsApp && !this.admit(ctx)) return;
		// HTML type, no-cache (it names the current hashed assets) and the document CSP
		ctx.set(spa.indexHeaders());
		ctx.body =
			spa.mode === 'production'
				? spa.getIndexHtml()
				: await (await spa.createDevServer()).renderIndexHtml(ctx.originalUrl);
	}

	async close(): Promise<void> {
		await this.spa?.close();
		if (this.server) {
			await new Promise<void>((resolve, reject) => {
				this.server!.close(error => (error ? reject(error) : resolve()));
			});
			this.server = undefined;
		}
	}

	getNative<T = unknown>(): T {
		return this.app as unknown as T;
	}

	getPort(): number {
		const address = this.server?.address();
		if (address && typeof address === 'object') {
			return address.port;
		}
		throw new Error('[kratosjs] Server is not listening');
	}
}
