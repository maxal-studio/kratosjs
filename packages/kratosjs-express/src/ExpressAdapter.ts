import express, { Express, Request, Response, NextFunction } from 'express';
import cors from 'cors';
import type { Server } from 'node:http';
import path from 'node:path';
import {
	KratosHttpAdapter,
	createReply,
	type AdapterInitContext,
	type AdminSpaService,
	type KratosHandler,
	type Panel,
	type RouteDefinition,
	type StaticMount,
	untrustedFileHeaders,
	adminFileCacheControl,
	mountCacheControl,
	resolveStaticFile,
	BodyLimitTable,
	hasAuthCredentials,
	adapterErrors,
	isMalformedAddress,
	applyServerTimeouts,
	bodyParserError,
	missingCredentialsResponse,
	classifyRequestBody,
	declaresBodyOver,
	parseFormBody,
	FORM_CONTENT_TYPE,
	NotFoundError,
} from '@maxal_studio/kratosjs';
import type { ClientFilter, ErrorResponse, ServerOptions } from '@maxal_studio/kratosjs';
import { ExpressReplyDriver, toKratosRequest } from './driver.js';

/**
 * `express.static` with the panel's caching and precompressed files: a `.br`/`.gz` sibling
 * the request accepts is served in place of the file (`untrusted` folders never), and
 * `cacheControl(relativePath)` sets `Cache-Control` (undefined keeps express's default).
 */
function staticFiles(
	directory: string,
	options: {
		untrusted?: boolean;
		redirect?: boolean;
		cacheControl: (relativePath: string) => string | undefined;
	},
): express.RequestHandler[] {
	const base = path.resolve(directory);
	const serve = express.static(directory, {
		index: false,
		...(options.redirect === false ? { redirect: false } : {}),
		setHeaders: (res: Response, filePath: string) => {
			// Upload folders: nosniff + a sandbox CSP so a stored file can't run script here
			if (options.untrusted) {
				for (const [name, value] of Object.entries(untrustedFileHeaders(filePath))) res.setHeader(name, value);
			}
			let relative = path.relative(base, filePath).split(path.sep).join('/');
			if (res.getHeader('Content-Encoding')) relative = relative.replace(/\.(br|gz)$/, '');
			const cacheControl = options.cacheControl(relative);
			if (cacheControl) res.setHeader('Cache-Control', cacheControl);
		},
	});
	if (options.untrusted) return [serve];

	const precompressed: express.RequestHandler = (req, res, next) => {
		if (req.method !== 'GET' && req.method !== 'HEAD') return next();
		let relative: string;
		try {
			relative = decodeURIComponent(req.path);
		} catch {
			return next();
		}
		const file = resolveStaticFile(base, relative, {
			acceptEncoding: req.headers['accept-encoding'],
			precompressed: true,
		});
		if (!file) return next();
		res.vary('Accept-Encoding');
		const encoding = file.headers['Content-Encoding'];
		if (encoding) {
			// express.static sends the sibling; the type stays the original file's
			res.setHeader('Content-Type', file.headers['Content-Type']);
			res.setHeader('Content-Encoding', encoding);
			const suffix = encoding === 'br' ? '.br' : '.gz';
			const query = req.url.indexOf('?');
			req.url = query === -1 ? req.url + suffix : req.url.slice(0, query) + suffix + req.url.slice(query);
		}
		next();
	};
	return [precompressed, serve];
}

export interface ExpressAdapterOptions {
	/**
	 * Mount KratosJs onto an existing Express app instead of creating one.
	 * When provided, the adapter assumes CORS is the host app's responsibility;
	 * JSON body parsing (with the panel's per-route body limits) is still installed.
	 */
	app?: Express;
}

/**
 * Express implementation of the KratosHttpAdapter contract.
 *
 * A pure translation layer: registers each fully composed route from the core
 * route table, converts express req/res to KratosRequest/KratosReply, serves
 * static mounts, and wires the admin SPA (Vite middleware mode in development).
 *
 * @example
 * ```typescript
 * import { ExpressAdapter } from '@maxal_studio/kratosjs-express';
 *
 * Panel.make('admin')
 *   .httpAdapter(new ExpressAdapter())
 *   // ...
 *   .start(3000);
 * ```
 */
export class ExpressAdapter extends KratosHttpAdapter {
	readonly name = 'express';

	private app: Express;
	private readonly ownsApp: boolean;
	private panel!: Panel;
	private server?: Server;
	private spa?: AdminSpaService;
	private bodyLimits!: BodyLimitTable;
	/** One json parser per distinct limit (in bytes) */
	private readonly jsonParsers = new Map<number, ReturnType<typeof express.json>>();
	/** One urlencoded (raw text) parser per distinct limit (in bytes) */
	private readonly formParsers = new Map<number, ReturnType<typeof express.text>>();
	private clientAllowed?: ClientFilter;
	/** Requests admit() already let through (headers set, allowIps passed) */
	private readonly admitted = new WeakSet<Request>();

	constructor(options: ExpressAdapterOptions = {}) {
		super();
		this.ownsApp = !options.app;
		this.app = options.app ?? express();
	}

	private serverOptions?: ServerOptions;

	init(ctx: AdapterInitContext): void {
		this.serverOptions = ctx.server;
		this.panel = ctx.panel;
		// The last-resort handler is installed in listen(), after every route, static
		// mount and the SPA fallback. On an app we don't own only when the app asked.
		this.notFound = ctx.notFound && (this.ownsApp || ctx.customNotFound) ? ctx.notFound : undefined;

		// Security headers and allowIps on every response of an app we own (routes, files,
		// the admin client, preflights, 404s); on a shared app only on the panel's own
		// answers (the app's own policy stays the app's): see panelGate()
		this.securityHeaders = ctx.securityHeaders ?? {};
		this.clientAllowed = ctx.clientAllowed;
		if (this.ownsApp) {
			this.app.use((req: Request, res: Response, next: NextFunction) => {
				if (!this.admit(req, res)) return;
				if (!isMalformedAddress(req.url)) return next();
				req.resume();
				this.sendErrorResponse(
					res,
					this.panel.errorResponse(adapterErrors.badAddress(), toKratosRequest(req, this.panel)),
				);
			});
		}

		// Raw Express handlers see the same client address as KratosRequest.ip
		if (ctx.trustProxy !== undefined && this.ownsApp) {
			this.app.set('trust proxy', ctx.trustProxy);
		}

		if (ctx.cors !== false && this.ownsApp) {
			this.app.use(cors({ origin: ctx.cors.origin as any, credentials: ctx.cors.credentials }));
		}

		// JSON parsing runs before routing, so the limit is chosen per request from the
		// route table (routes may carry their own bodyLimit; the rest get ctx.bodyLimit).
		this.bodyLimits = new BodyLimitTable(ctx.bodyLimit);
		this.app.use((req: Request, res: Response, next: NextFunction) => {
			const { limit, requiresCredentials, body, matched } = this.bodyLimits.match(req.method, req.path);
			// A panel route on a shared app: its headers and allowIps before the body is read
			if (matched && !this.ownsApp && !this.admit(req, res)) return;
			// Large-body routes that need a user: no credentials, no body read
			if (requiresCredentials && !hasAuthCredentials(req.headers, requiresCredentials)) {
				this.sendErrorResponse(
					res,
					missingCredentialsResponse(error =>
						this.panel.errorResponse(error, toKratosRequest(req, this.panel)),
					),
				);
				return;
			}
			// The app's own routes (shared app) keep JSON parsing as before
			if (!matched) {
				this.jsonParser(limit)(req, res, next);
				return;
			}
			// Panel routes: JSON only, or JSON and urlencoded forms on `body: 'form'` routes
			const kind = classifyRequestBody(req.method, req.headers, body);
			if (kind === 'unsupported') {
				req.resume();
				this.sendErrorResponse(
					res,
					this.panel.errorResponse(adapterErrors.unsupportedMediaType(), toKratosRequest(req, this.panel)),
				);
				return;
			}
			// A declared body over the limit: 413 now (body-parser would wait for all of it)
			if (kind !== 'none' && declaresBodyOver(req.headers, limit)) {
				req.resume();
				this.sendErrorResponse(
					res,
					this.panel.errorResponse(adapterErrors.payloadTooLarge(), toKratosRequest(req, this.panel)),
				);
				return;
			}
			if (kind === 'none') {
				next();
			} else if (kind === 'json') {
				this.jsonParser(limit)(req, res, next);
			} else {
				this.formParser(limit)(req, res, (error?: unknown) => {
					if (!error) req.body = typeof req.body === 'string' ? parseFormBody(req.body) : undefined;
					next(error);
				});
			}
		});
		// Body errors answer JSON like every other panel error
		this.app.use((error: any, req: Request, res: Response, next: NextFunction) => {
			const bodyError =
				error?.type === 'entity.too.large'
					? adapterErrors.payloadTooLarge()
					: error?.type === 'entity.parse.failed'
						? adapterErrors.invalidJson()
						: bodyParserError(error);
			if (bodyError) {
				this.sendErrorResponse(res, this.panel.errorResponse(bodyError, toKratosRequest(req, this.panel)));
				return;
			}
			next(error);
		});
	}

	private jsonParser(limit: number): express.RequestHandler {
		let parser = this.jsonParsers.get(limit);
		if (!parser) {
			parser = express.json({ limit });
			this.jsonParsers.set(limit, parser);
		}
		return parser;
	}

	/** The raw text of a urlencoded body (parsed flat by core's parseFormBody). */
	private formParser(limit: number): express.RequestHandler {
		let parser = this.formParsers.get(limit);
		if (!parser) {
			parser = express.text({ type: FORM_CONTENT_TYPE, limit });
			this.formParsers.set(limit, parser);
		}
		return parser;
	}

	/**
	 * The panel's security headers, then `allowIps`: false (403 sent) when the client may
	 * not be served.
	 */
	private admit(req: Request, res: Response): boolean {
		for (const [name, value] of Object.entries(this.securityHeaders)) res.setHeader(name, value);
		if (!this.clientAllowed || this.clientAllowed(req.socket.remoteAddress, req.headers)) {
			this.admitted.add(req);
			return true;
		}
		req.resume();
		this.sendErrorResponse(
			res,
			this.panel.errorResponse(adapterErrors.ipNotAllowed(), toKratosRequest(req, this.panel)),
		);
		return false;
	}

	/**
	 * On a shared app, the panel's own static files and admin client get the panel's
	 * headers and allowIps (on an app we own, the first middleware did it already).
	 */
	private panelGate(): express.RequestHandler[] {
		if (this.ownsApp) return [];
		return [
			(req: Request, res: Response, next: NextFunction) => {
				if (this.admit(req, res)) next();
			},
		];
	}

	/** Send an error answer built by the panel (`panel.http({ formatError })`). */
	private sendErrorResponse(res: Response, answer: ErrorResponse): void {
		for (const [name, value] of Object.entries(answer.headers)) res.setHeader(name, value);
		res.status(answer.status).json(answer.body);
	}

	private notFound?: KratosHandler;
	private notFoundInstalled = false;
	private securityHeaders: Record<string, string> = {};

	registerRoute(route: RouteDefinition): void {
		this.bodyLimits.add(route);
		const method = route.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
		this.app[method](route.path, async (req: Request, res: Response) => {
			// A shared app: the panel's headers and allowIps (the body middleware did it for
			// requests with a body)
			if (!this.ownsApp && !this.admitted.has(req) && !this.admit(req, res)) return;
			const kratosRequest = toKratosRequest(req, this.panel);
			const reply = createReply(new ExpressReplyDriver(res));
			await route.handler(kratosRequest, reply);
		});
	}

	useStatic(mount: StaticMount): void {
		this.app.use(
			mount.urlPath,
			...this.panelGate(),
			...staticFiles(mount.directory, {
				untrusted: mount.untrusted,
				cacheControl: relative => mountCacheControl(mount, relative),
			}),
		);
	}

	async serveAdminSpa(spa: AdminSpaService): Promise<void> {
		this.spa = spa;

		if (spa.mode === 'production') {
			// Hashed assets (JS/CSS/images), served under the panel path (Express strips
			// the mount prefix, so /admin/assets/app.js → adminDist/assets/app.js).
			// redirect:false so a bare `/admin` isn't 302'd to `/admin/` — it falls
			// through to the SPA shell below, matching dev.
			// Hashed assets are cached for good, precompressed siblings served when accepted.
			this.app.use(
				spa.panelPath,
				...this.panelGate(),
				...staticFiles(spa.adminDistDir!, { redirect: false, cacheControl: adminFileCacheControl }),
			);

			// SPA fallback: remaining GET/HEAD requests UNDER the panel path (API routes
			// are registered earlier; paths outside the panel path fall through to 404).
			this.app.use((req: Request, res: Response, next: NextFunction) => {
				if (!spa.shouldFallback(req.method, req.path)) {
					return next();
				}
				if (!this.ownsApp && !this.admit(req, res)) return;
				// HTML type, no-cache (it names the current hashed assets) and the document CSP
				res.set(spa.indexHeaders()).send(spa.getIndexHtml());
			});
			return;
		}

		// Development: Vite middleware mode (HMR) + per-request transformed index.html
		const dev = await spa.createDevServer();
		this.app.use(dev.middlewares);
		this.app.use(async (req: Request, res: Response, next: NextFunction) => {
			// Vite's base middleware strips the panel path from req.url, so scope the
			// fallback against the original (unmutated) URL.
			const pathname = (req.originalUrl || req.url).split('?')[0];
			if (!spa.shouldFallback(req.method, pathname)) {
				return next();
			}
			if (!this.ownsApp && !this.admit(req, res)) return;
			try {
				const html = await dev.renderIndexHtml(req.originalUrl);
				res.set(spa.indexHeaders()).send(html);
			} catch (error) {
				next(error);
			}
		});
	}

	async listen(port: number, callback?: () => void): Promise<void> {
		if (this.notFound) {
			const notFound = this.notFound;
			this.notFound = undefined; // once, even if listen() is called again
			this.app.use(async (req: Request, res: Response) => {
				await notFound(toKratosRequest(req, this.panel), createReply(new ExpressReplyDriver(res)));
			});
		} else if (this.ownsApp && !this.notFoundInstalled) {
			// No panel handler (an adapter driven directly): a JSON 404 in the panel's shape,
			// not express's HTML page
			this.app.use((req: Request, res: Response) => {
				const answer = this.panel.errorResponse(
					new NotFoundError(`Cannot ${req.method} ${req.path}`),
					toKratosRequest(req, this.panel),
				);
				this.sendErrorResponse(res, answer);
			});
		}
		this.notFoundInstalled = true;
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
