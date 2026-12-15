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
	NO_CACHE_CONTROL,
	BodyLimitTable,
	DEFAULT_BODY_LIMIT,
	hasAuthCredentials,
	applyServerTimeouts,
	bodyParserError,
	missingCredentialsResponse,
} from '@maxal_studio/kratosjs';
import type { ErrorResponse, ServerOptions } from '@maxal_studio/kratosjs';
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
	private readonly bodyParsers = new Map<number, ReturnType<typeof bodyParser>>();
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
	}

	private securityHeaders: Record<string, string> = {};

	registerRoute(route: RouteDefinition): void {
		this.bodyLimits.add(route);
		const method = route.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
		// @koa/router understands ':param' natively — no path translation needed.
		this.router[method](route.path, async (ctx: Context) => {
			if (!this.ownsApp) ctx.set(this.securityHeaders);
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
		// Security headers on every response of an app we own (routes, static files, the
		// admin client, 404s); on a shared app only on the panel's routes
		if (this.ownsApp && Object.keys(this.securityHeaders).length > 0) {
			const headers = this.securityHeaders;
			this.app.use(async (ctx, next) => {
				ctx.set(headers);
				await next();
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

	/** JSON body parsing with the matched route's limit; body errors answer JSON. */
	private async bodyMiddleware(ctx: Context, next: Next): Promise<void> {
		const { limit, requiresCredentials } = this.bodyLimits.match(ctx.method, ctx.path);
		// Large-body routes that need a user: no credentials, no body read
		if (requiresCredentials && !hasAuthCredentials(ctx.headers)) {
			this.sendErrorResponse(
				ctx,
				missingCredentialsResponse(error => this.panel.errorResponse(error, toKratosRequest(ctx, this.panel))),
			);
			return;
		}
		let parser = this.bodyParsers.get(limit);
		if (!parser) {
			parser = bodyParser({ jsonLimit: limit, encoding: 'utf-8' });
			this.bodyParsers.set(limit, parser);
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
		if (
			(ctx.method === 'GET' || ctx.method === 'HEAD') &&
			spa.isUnderPanelPath(ctx.path) &&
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
		ctx.type = 'html';
		// The shell names the current hashed assets: always revalidate it
		if (spa.mode === 'production') ctx.set('Cache-Control', NO_CACHE_CONTROL);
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
