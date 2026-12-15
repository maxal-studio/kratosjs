import express, { Express, Request, Response, NextFunction } from 'express';
import cors from 'cors';
import type { Server } from 'node:http';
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
	BodyLimitTable,
	hasAuthCredentials,
	adapterErrors,
	applyServerTimeouts,
	bodyParserError,
	missingCredentialsResponse,
} from '@maxal_studio/kratosjs';
import type { ErrorResponse, ServerOptions } from '@maxal_studio/kratosjs';
import { ExpressReplyDriver, toKratosRequest } from './driver.js';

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

		// Security headers on every response of an app we own; on a shared app only on
		// the panel's routes (the app's own headers policy stays the app's)
		this.securityHeaders = ctx.securityHeaders ?? {};
		if (this.ownsApp && Object.keys(this.securityHeaders).length > 0) {
			const headers = this.securityHeaders;
			this.app.use((_req: Request, res: Response, next: NextFunction) => {
				for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
				next();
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
			const { limit, requiresCredentials } = this.bodyLimits.match(req.method, req.path);
			// Large-body routes that need a user: no credentials, no body read
			if (requiresCredentials && !hasAuthCredentials(req.headers)) {
				this.sendErrorResponse(
					res,
					missingCredentialsResponse(error => this.panel.errorResponse(error)),
				);
				return;
			}
			let parser = this.jsonParsers.get(limit);
			if (!parser) {
				parser = express.json({ limit });
				this.jsonParsers.set(limit, parser);
			}
			parser(req, res, next);
		});
		// Body errors answer JSON like every other panel error
		this.app.use((error: any, _req: Request, res: Response, next: NextFunction) => {
			const bodyError =
				error?.type === 'entity.too.large'
					? adapterErrors.payloadTooLarge()
					: error?.type === 'entity.parse.failed'
						? adapterErrors.invalidJson()
						: bodyParserError(error);
			if (bodyError) {
				this.sendErrorResponse(res, this.panel.errorResponse(bodyError));
				return;
			}
			next(error);
		});
	}

	/** Send an error answer built by the panel (`panel.http({ formatError })`). */
	private sendErrorResponse(res: Response, answer: ErrorResponse): void {
		for (const [name, value] of Object.entries(answer.headers)) res.setHeader(name, value);
		res.status(answer.status).json(answer.body);
	}

	private notFound?: KratosHandler;
	private securityHeaders: Record<string, string> = {};

	registerRoute(route: RouteDefinition): void {
		this.bodyLimits.add(route);
		const method = route.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
		this.app[method](route.path, async (req: Request, res: Response) => {
			const kratosRequest = toKratosRequest(req, this.panel);
			if (!this.ownsApp)
				for (const [name, value] of Object.entries(this.securityHeaders)) res.setHeader(name, value);
			const reply = createReply(new ExpressReplyDriver(res));
			await route.handler(kratosRequest, reply);
		});
	}

	useStatic(mount: StaticMount): void {
		this.app.use(
			mount.urlPath,
			express.static(mount.directory, {
				index: false,
				// Upload folders: nosniff + a sandbox CSP so a stored file can't run script here
				...(mount.untrusted
					? {
							setHeaders: (res: Response, filePath: string) => {
								for (const [name, value] of Object.entries(untrustedFileHeaders(filePath))) {
									res.setHeader(name, value);
								}
							},
						}
					: {}),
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
			this.app.use(spa.panelPath, express.static(spa.adminDistDir!, { index: false, redirect: false }));

			// SPA fallback: remaining GET/HEAD requests UNDER the panel path (API routes
			// are registered earlier; paths outside the panel path fall through to 404).
			this.app.use((req: Request, res: Response, next: NextFunction) => {
				if (!spa.shouldFallback(req.method, req.path)) {
					return next();
				}
				res.type('html').send(spa.getIndexHtml());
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
			try {
				const html = await dev.renderIndexHtml(req.originalUrl);
				res.type('html').send(html);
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
		}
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
