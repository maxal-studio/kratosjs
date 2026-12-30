import fastify, { FastifyInstance, FastifyReply, FastifyRequest, RouteOptions } from 'fastify';
import fastifyCors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import middie from '@fastify/middie';
import fs from 'node:fs';
import path from 'node:path';
import {
	KratosHttpAdapter,
	createReply,
	parseByteSize,
	type AdapterInitContext,
	type AdminSpaService,
	type KratosHandler,
	type Panel,
	type RouteDefinition,
	type StaticMount,
	untrustedFileHeaders,
	adminFileCacheControl,
	mountCacheControl,
	hasAuthCredentials,
	NotFoundError,
	applyServerTimeouts,
	bodyParserError,
	missingCredentialsResponse,
	adapterErrors,
	classifyRequestBody,
	parseFormBody,
	FORM_CONTENT_TYPE,
} from '@maxal_studio/kratosjs';
import type { ClientFilter, ErrorResponse, ServerOptions } from '@maxal_studio/kratosjs';
import { FastifyReplyDriver, toKratosRequest } from './driver.js';

const MAX_PARAM_LENGTH = 2000;

/**
 * The served file's path relative to `root`, without the `.br`/`.gz` of a precompressed
 * sibling (@fastify/static passes the sibling's path to `setHeaders`).
 */
function servedRelativePath(root: string, filePath: string): string {
	// `.br` and `.gz` are both three characters
	const served =
		/\.(br|gz)$/.test(filePath) && fs.existsSync(filePath.slice(0, -3)) ? filePath.slice(0, -3) : filePath;
	return path.relative(root, served).split(path.sep).join('/');
}

export interface FastifyAdapterOptions {
	/**
	 * Mount KratosJs onto an existing Fastify instance instead of creating one.
	 * When provided, the adapter assumes CORS is the host app's responsibility; the
	 * panel's routes still get their body limits (fastify's per-route `bodyLimit`).
	 */
	app?: FastifyInstance;

	/**
	 * @deprecated Use `panel.http({ bodyLimit })` (default '1mb') and
	 * `panel.route(method, path, { bodyLimit }, handler)` — both are honoured by
	 * this adapter. When set, this value replaces the panel default for routes
	 * without their own limit.
	 */
	bodyLimit?: string;
}

/**
 * Fastify implementation of the KratosHttpAdapter contract.
 *
 * A pure translation layer: registers each fully composed route from the core
 * route table, converts fastify request/reply to KratosRequest/KratosReply,
 * serves static mounts via @fastify/static, and wires the admin SPA (Vite
 * middleware mode through @fastify/middie in development).
 *
 * Route matching note: fastify's router (find-my-way) ranks static segments
 * above ':param' segments, so custom routes like '/greet' still win over the
 * panel's '/:resource/...' patterns — same outcome as the express adapter.
 *
 * @example
 * ```typescript
 * import { FastifyAdapter } from '@maxal_studio/kratosjs-fastify';
 *
 * Panel.make('admin')
 *   .httpAdapter(new FastifyAdapter())
 *   // ...
 *   .start(3000);
 * ```
 */
export class FastifyAdapter extends KratosHttpAdapter {
	readonly name = 'fastify';

	private readonly app: FastifyInstance;
	private readonly ownsApp: boolean;
	private readonly bodyLimitOption?: string;
	private defaultBodyLimit = 1024 * 1024;
	private panel!: Panel;
	private spa?: AdminSpaService;
	private staticMountCount = 0;
	private notFound?: KratosHandler;
	private notFoundInstalled = false;
	private securityHeaders: Record<string, string> = {};
	private clientAllowed?: ClientFilter;
	/** `body: 'form'` routes, registered in a scope with the flat urlencoded parser */
	private formRoutes?: RouteOptions[];
	/** URL prefixes of the panel's static mounts (gated on a shared app, see init) */
	private readonly staticPrefixes: string[] = [];

	constructor(options: FastifyAdapterOptions = {}) {
		super();
		this.ownsApp = !options.app;
		this.bodyLimitOption = options.bodyLimit;
		// Created here so getFastifyApp(panel) is usable before start(). Panel routes
		// set their own per-route bodyLimit, so the instance default only affects the
		// app's own routes.
		// Fastify answers 414 to a path parameter over 100 characters: a record's key can be longer.
		this.app =
			options.app ??
			fastify({
				routerOptions: { maxParamLength: MAX_PARAM_LENGTH },
				frameworkErrors: (error, request, reply) => this.answerFrameworkError(error, request, reply),
				...(options.bodyLimit ? { bodyLimit: parseByteSize(options.bodyLimit) } : {}),
			});
	}

	private serverOptions?: ServerOptions;

	async init(ctx: AdapterInitContext): Promise<void> {
		this.serverOptions = ctx.server;
		this.panel = ctx.panel;
		// The panel's last-resort handler; on an app we don't own only when the app asked.
		this.notFound = ctx.notFound && (this.ownsApp || ctx.customNotFound) ? ctx.notFound : undefined;

		if (this.bodyLimitOption) {
			console.warn(
				'[kratosjs] new FastifyAdapter({ bodyLimit }) is deprecated: use panel.http({ bodyLimit }) ' +
					'and per-route limits (panel.route(method, path, { bodyLimit }, handler)).',
			);
		}
		this.defaultBodyLimit = parseByteSize(this.bodyLimitOption ?? ctx.bodyLimit);

		// Security headers and allowIps on every response of an app we own (routes, static
		// files, the admin client, preflights, 404s); on a shared app only on the panel's own
		// answers: its routes, its static mounts and the admin client
		this.securityHeaders = ctx.securityHeaders ?? {};
		this.clientAllowed = ctx.clientAllowed;
		const gate = async (request: FastifyRequest, fastifyReply: FastifyReply) => {
			if (!this.admit(request, fastifyReply)) return fastifyReply;
		};
		if (this.ownsApp) {
			this.app.addHook('onRequest', gate);
		} else {
			// The panel's static mounts (registered by @fastify/static after this)
			this.app.addHook('onRoute', (route: RouteOptions) => {
				const methods = [route.method].flat();
				const url = route.url ?? '';
				const isPanelFile =
					methods.includes('GET') &&
					this.staticPrefixes.some(
						prefix => url === prefix || url.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`),
					);
				if (isPanelFile) route.onRequest = [gate, ...[route.onRequest ?? []].flat()];
			});
		}

		if (this.ownsApp) {
			// Express-parity JSON parsing: tolerate an empty body instead of 400ing.
			this.app.removeContentTypeParser('application/json');
			this.app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
				if (body === '' || body === undefined) {
					done(null, undefined);
					return;
				}
				try {
					done(null, JSON.parse(body as string));
				} catch (error: any) {
					error.statusCode = 400;
					done(error, undefined);
				}
			});

			if (ctx.cors !== false) {
				await this.app.register(fastifyCors, {
					origin: ctx.cors.origin,
					credentials: ctx.cors.credentials,
				});
			}
		}
	}

	/**
	 * The panel's security headers, then `allowIps`: false (403 sent) when the client may
	 * not be served.
	 */
	private admit(request: FastifyRequest, fastifyReply: FastifyReply): boolean {
		fastifyReply.headers(this.securityHeaders);
		if (!this.clientAllowed || this.clientAllowed(request.raw.socket?.remoteAddress, request.headers)) return true;
		this.sendErrorResponse(
			fastifyReply,
			this.panel.errorResponse(adapterErrors.ipNotAllowed(), toKratosRequest(request, this.panel)),
		);
		return false;
	}

	/**
	 * What Fastify refuses before any hook runs (an address it can't decode, a parameter over
	 * {@link MAX_PARAM_LENGTH}): in the panel's error shape, with its headers and `allowIps`.
	 */
	private answerFrameworkError(error: { code?: string }, request: any, reply: any): void {
		if (!this.admit(request, reply)) return;
		const known =
			error.code === 'FST_ERR_BAD_URL'
				? adapterErrors.badAddress()
				: error.code === 'FST_ERR_MAX_PARAM_LENGTH'
					? adapterErrors.addressTooLong()
					: error;
		this.sendErrorResponse(reply, this.panel.errorResponse(known, toKratosRequest(request, this.panel)));
	}

	private sendErrorResponse(fastifyReply: FastifyReply, answer: ErrorResponse): void {
		fastifyReply.code(answer.status).headers(answer.headers).send(answer.body);
	}

	registerRoute(route: RouteDefinition): void {
		const options: RouteOptions = {
			method: route.method,
			url: route.path,
			bodyLimit: route.bodyLimit ? parseByteSize(route.bodyLimit) : this.defaultBodyLimit,
			// Before fastify reads the body: the panel's headers and allowIps (shared app),
			// credentials on large-body routes, then the body's type (JSON only, or JSON and
			// urlencoded forms on `body: 'form'` routes: 415 otherwise)
			onRequest: async (request: FastifyRequest, fastifyReply: FastifyReply) => {
				if (!this.ownsApp && !this.admit(request, fastifyReply)) return fastifyReply;
				if (route.requiresCredentials && !hasAuthCredentials(request.headers, route.requiresCredentials)) {
					const answer = missingCredentialsResponse(error =>
						this.panel.errorResponse(error, toKratosRequest(request, this.panel)),
					);
					this.sendErrorResponse(fastifyReply, answer);
					return fastifyReply;
				}
				if (classifyRequestBody(request.method, request.headers, route.body) === 'unsupported') {
					this.sendErrorResponse(
						fastifyReply,
						this.panel.errorResponse(
							adapterErrors.unsupportedMediaType(),
							toKratosRequest(request, this.panel),
						),
					);
					return fastifyReply;
				}
			},
			// Errors before the handler (body too large, invalid JSON, wrong content type)
			// answer in the panel's error shape, not fastify's
			errorHandler: (error: any, request: FastifyRequest, fastifyReply: FastifyReply) => {
				const answer = this.panel.errorResponse(
					bodyParserError(error) ?? error,
					toKratosRequest(request, this.panel),
				);
				fastifyReply.code(answer.status).headers(answer.headers).send(answer.body);
			},
			handler: async (request: FastifyRequest, fastifyReply: FastifyReply) => {
				const kratosRequest = toKratosRequest(request, this.panel);
				if (!this.ownsApp) fastifyReply.headers(this.securityHeaders);
				const reply = createReply(new FastifyReplyDriver(fastifyReply));
				await route.handler(kratosRequest, reply);
				// A handler that never responded would otherwise hang fastify's
				// async-route contract — end with an empty 200, like the reference adapter.
				if (!reply.sent && !fastifyReply.sent) {
					fastifyReply.send('');
				}
			},
		};
		if (route.body !== 'form') {
			this.app.route(options);
			return;
		}
		// Form routes live in a scope whose urlencoded parser is core's flat one (whatever
		// parser the app or Nest installed for the rest)
		if (!this.formRoutes) {
			const formRoutes: RouteOptions[] = (this.formRoutes = []);
			this.app.register(async scope => {
				if (scope.hasContentTypeParser(FORM_CONTENT_TYPE)) scope.removeContentTypeParser(FORM_CONTENT_TYPE);
				scope.addContentTypeParser(FORM_CONTENT_TYPE, { parseAs: 'string' }, (_req, body, done) => {
					done(null, parseFormBody(body as string));
				});
				for (const formRoute of formRoutes) scope.route(formRoute);
			});
		}
		this.formRoutes.push(options);
	}

	useStatic(mount: StaticMount): void {
		const root = path.resolve(mount.directory);
		this.staticPrefixes.push(mount.urlPath);
		this.app.register(fastifyStatic, {
			root,
			prefix: mount.urlPath,
			// Only the first registration may decorate the reply object
			decorateReply: this.staticMountCount === 0,
			index: false,
			// A `.br`/`.gz` sibling the request accepts; upload folders send files as stored
			preCompressed: !mount.untrusted,
			// @fastify/static >= 10 passes the FastifyReply
			setHeaders: (reply: FastifyReply, filePath: string) => {
				// Upload folders: nosniff + a sandbox CSP so a stored file can't run script here
				if (mount.untrusted) {
					for (const [name, value] of Object.entries(untrustedFileHeaders(filePath))) {
						reply.header(name, value);
					}
				}
				const cacheControl = mountCacheControl(mount, servedRelativePath(root, filePath));
				if (cacheControl) reply.header('cache-control', cacheControl);
			},
		});
		this.staticMountCount++;
	}

	async serveAdminSpa(spa: AdminSpaService): Promise<void> {
		this.spa = spa;

		if (spa.mode === 'production') {
			// Hashed assets (JS/CSS/images). `wildcard: false` registers one exact
			// route per built file — exact routes outrank the `/prefix/*` wildcards
			// of useStatic() mounts (fastify routes don't fall through like express
			// middleware, so a `/assets` mount would otherwise shadow `/assets/*.js`
			// from the bundle). Unknown paths reach the not-found handler → SPA shell.
			const root = path.resolve(spa.adminDistDir!);
			this.staticPrefixes.push(spa.panelPath);
			this.app.register(fastifyStatic, {
				root,
				// Serve the built bundle under the panel path (e.g. /admin/assets/app.js).
				prefix: spa.panelPath,
				wildcard: false,
				decorateReply: this.staticMountCount === 0,
				index: false,
				// Hashed assets are cached for good, precompressed siblings served when accepted
				preCompressed: true,
				setHeaders: (reply: FastifyReply, filePath: string) => {
					const cacheControl = adminFileCacheControl(servedRelativePath(root, filePath));
					if (cacheControl) reply.header('cache-control', cacheControl);
				},
			});
			this.staticMountCount++;
		} else {
			// Development: Vite middleware mode (HMR) via connect-style middleware.
			await this.app.register(middie);
			const dev = await spa.createDevServer();
			this.app.use(dev.middlewares);
		}

		this.installNotFoundHandler();
	}

	/**
	 * The SPA fallback (unrouted GET/HEAD under the panel path get the shell), then the
	 * panel's not-found handler, else a JSON 404. On an instance we own all of it is fastify's
	 * one not-found handler. A shared instance has its owner's (NestJS sets its own at init:
	 * a second `setNotFoundHandler` makes `app.listen()` throw), so there the shell is served
	 * by `GET <panelPath>/*` routes instead, which hand other requests to the owner's 404
	 * (`callNotFound()`), and the not-found handler is set only when the app asked for the
	 * panel's (`customNotFound`).
	 */
	private installNotFoundHandler(): void {
		if (this.notFoundInstalled) return;
		if (!this.spa && !this.notFound) return; // leave the app's own handler alone
		this.notFoundInstalled = true;
		const spa = this.spa;
		const notFound = this.notFound;

		/** Answer with the shell when the request is the SPA's; false otherwise. */
		const serveShell = async (request: FastifyRequest, fastifyReply: FastifyReply): Promise<boolean> => {
			const pathname = request.url.split('?')[0];
			if (!spa?.shouldFallback(request.method, pathname)) return false;
			if (!this.ownsApp && !this.admit(request, fastifyReply)) return true;
			const html =
				spa.mode === 'production'
					? spa.getIndexHtml()
					: await (await spa.createDevServer()).renderIndexHtml(request.url);
			// HTML type, no-cache (it names the current hashed assets) and the document CSP
			fastifyReply.code(200).headers(spa.indexHeaders()).send(html);
			return true;
		};

		if (!this.ownsApp && spa?.shouldFallback('GET', spa.panelPath)) {
			const shellRoute = async (request: FastifyRequest, fastifyReply: FastifyReply) => {
				if (!(await serveShell(request, fastifyReply))) fastifyReply.callNotFound();
			};
			const paths = spa.panelPath === '/' ? ['/*'] : [spa.panelPath, `${spa.panelPath}/*`];
			for (const url of paths) this.app.route({ method: 'GET', url, handler: shellRoute });
		}
		if (!this.ownsApp && !notFound) return;

		this.app.setNotFoundHandler(async (request: FastifyRequest, fastifyReply: FastifyReply) => {
			if (await serveShell(request, fastifyReply)) return;
			if (notFound) {
				const reply = createReply(new FastifyReplyDriver(fastifyReply));
				await notFound(toKratosRequest(request, this.panel), reply);
				if (!reply.sent && !fastifyReply.sent) fastifyReply.code(404).send('');
				return;
			}
			const answer = this.panel.errorResponse(
				new NotFoundError(`Cannot ${request.method} ${request.url}`),
				toKratosRequest(request, this.panel),
			);
			fastifyReply.code(answer.status).headers(answer.headers).send(answer.body);
		});
	}

	async listen(port: number, callback?: () => void): Promise<void> {
		this.installNotFoundHandler();
		applyServerTimeouts(this.app.server, this.serverOptions);
		await this.app.listen({ port, host: this.serverOptions?.host ?? '0.0.0.0' });
		this.listened = true;
		callback?.();
	}

	/** listen() ran: panel.start() bound the port, so panel.stop() closes it */
	private listened = false;

	async close(): Promise<void> {
		await this.spa?.close();
		// A shared instance the app listens on itself (NestJS) is the app's to close
		if (this.ownsApp || this.listened) await this.app?.close();
		this.listened = false;
	}

	getNative<T = unknown>(): T {
		return this.app as unknown as T;
	}

	getPort(): number {
		const address = this.app?.server.address();
		if (address && typeof address === 'object') {
			return address.port;
		}
		throw new Error('[kratosjs] Server is not listening');
	}
}
