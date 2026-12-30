import { hasAuthCredentials } from '../credentials';
import { applyServerTimeouts } from '../serverOptions';
import {
	adapterErrors,
	buildErrorResponse,
	isMalformedAddress,
	missingCredentialsResponse,
	type ErrorResponse,
} from '../errorFormat';
import { NotFoundError } from '../HttpError';
import http, { IncomingMessage, Server, ServerResponse } from 'node:http';
import fs from 'fs';
import { KratosHttpAdapter } from '../KratosHttpAdapter';
import type {
	AdapterInitContext,
	HttpMethod,
	KratosRequest,
	ReplyDriver,
	RouteDefinition,
	StaticMount,
} from '../types';
import type { AdminSpaService } from '../adminSpa';
import { buildKratosRequest, parseByteSize } from '../request';
import { createReply } from '../reply';
import { adminFileCacheControl, mountCacheControl, resolveStaticFile, type ResolvedStaticFile } from '../staticFiles';
import { getLogger } from '../logger';
import { BODY_TOO_LARGE, classifyRequestBody, parseFormBody, readRawBody } from '../bodies';

interface MatchedRoute {
	route: RouteDefinition;
	params: Record<string, string>;
}

/**
 * Reference HTTP adapter built on bare node:http — no framework at all.
 *
 * Exists to prove (and test) that the KratosHttpAdapter contract is complete:
 * if KratosJs runs on this, the contract carries everything an adapter needs.
 * Also handy for integration tests that shouldn't depend on Express.
 */
export class InMemoryHttpAdapter extends KratosHttpAdapter {
	readonly name = 'in-memory';

	private ctx!: AdapterInitContext;
	private routes: Array<{ route: RouteDefinition; segments: string[] }> = [];
	private staticMounts: StaticMount[] = [];
	private spa?: AdminSpaService;
	private spaDevMiddlewares?: (req: IncomingMessage, res: ServerResponse, next: (err?: any) => void) => void;
	private server?: Server;
	private bodyLimitBytes = 0;

	init(ctx: AdapterInitContext): void {
		this.ctx = ctx;
		this.bodyLimitBytes = parseByteSize(ctx.bodyLimit);
	}

	registerRoute(route: RouteDefinition): void {
		this.routes.push({ route, segments: route.path.split('/').filter(Boolean) });
	}

	useStatic(mount: StaticMount): void {
		this.staticMounts.push(mount);
	}

	async serveAdminSpa(spa: AdminSpaService): Promise<void> {
		this.spa = spa;
		if (spa.mode === 'development') {
			const dev = await spa.createDevServer();
			this.spaDevMiddlewares = dev.middlewares;
		}
	}

	async listen(port: number, callback?: () => void): Promise<void> {
		this.server = http.createServer((req, res) => {
			this.handle(req, res).catch(error => {
				getLogger().error('InMemoryHttpAdapter unhandled error', { error });
				if (!res.headersSent) {
					res.statusCode = 500;
					res.setHeader('Content-Type', 'application/json; charset=utf-8');
					res.end(JSON.stringify({ message: 'Internal server error' }));
				} else {
					res.end();
				}
			});
		});

		applyServerTimeouts(this.server, this.ctx.server);
		await new Promise<void>(resolve => {
			// Loopback unless a host is configured: the test client connects to 127.0.0.1, and on
			// macOS another process binding 127.0.0.1 on a port held on the wildcard address gets
			// that port's loopback requests (a test answered by another worker's server)
			this.server!.listen(port, this.ctx.server?.host ?? '127.0.0.1', () => {
				callback?.();
				resolve();
			});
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
		return this.server as T;
	}

	/** The port the server is listening on (0 → OS-assigned). */
	getPort(): number {
		const address = this.server?.address();
		if (address && typeof address === 'object') {
			return address.port;
		}
		throw new Error('[kratosjs] Server is not listening');
	}

	// ------------------------------------------------------------------
	// Request handling
	// ------------------------------------------------------------------

	private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
		const method = (req.method || 'GET').toUpperCase();
		const url = req.url || '/';
		const queryIndex = url.indexOf('?');
		const rawPathname = queryIndex === -1 ? url : url.slice(0, queryIndex);

		// Security headers on every response (a handler's own value wins)
		for (const [name, value] of Object.entries(this.ctx.securityHeaders ?? {})) res.setHeader(name, value);

		// panel.http({ allowIps }): before anything else, preflights and files included
		if (this.ctx.clientAllowed && !this.ctx.clientAllowed(req.socket.remoteAddress, req.headers)) {
			req.resume();
			this.sendErrorResponse(res, this.errorResponse(adapterErrors.ipNotAllowed(), req));
			return;
		}
		if (isMalformedAddress(url)) {
			req.resume();
			this.sendErrorResponse(res, this.errorResponse(adapterErrors.badAddress(), req));
			return;
		}
		const pathname = decodeURIComponent(rawPathname);

		if (this.applyCors(req, res, method)) {
			return; // preflight handled
		}

		// 1. Routes (registration order = match precedence)
		const matched = this.matchRoute(method, rawPathname);
		if (matched) {
			await this.dispatch(matched, req, res, url);
			return;
		}

		// 2. Static mounts
		if ((method === 'GET' || method === 'HEAD') && this.tryServeStatic(pathname, req, res)) {
			return;
		}

		// 3. Admin SPA (scoped to the panel path)
		if (this.spa && this.spa.shouldFallback(method, pathname)) {
			if (this.spa.mode === 'production') {
				const relative = this.spa.assetRelativePath(pathname);
				const file = resolveStaticFile(this.spa.adminDistDir!, relative, {
					acceptEncoding: req.headers['accept-encoding'],
					cacheControl: adminFileCacheControl(relative),
					precompressed: true,
				});
				if (file) {
					this.sendFile(file, res);
					return;
				}
				res.statusCode = 200;
				for (const [name, value] of Object.entries(this.spa.indexHeaders())) res.setHeader(name, value);
				res.end(this.spa.getIndexHtml());
				return;
			}

			// Development: let vite try (assets/HMR), then fall back to index.html
			const dev = await this.spa.createDevServer();
			await new Promise<void>(resolve => {
				this.spaDevMiddlewares!(req, res, () => resolve());
				res.on('finish', () => resolve());
			});
			if (!res.writableEnded) {
				const html = await dev.renderIndexHtml(url);
				res.statusCode = 200;
				for (const [name, value] of Object.entries(this.spa.indexHeaders())) res.setHeader(name, value);
				res.end(html);
			}
			return;
		}

		// Last resort: the panel's not-found handler (panel.notFound() or a JSON 404)
		if (this.ctx.notFound) {
			const route = {
				method: method as HttpMethod,
				path: '/*',
				handler: this.ctx.notFound,
				source: 'app' as const,
			};
			await this.dispatch({ route, params: {} }, req, res, url);
			return;
		}
		this.sendErrorResponse(res, this.errorResponse(new NotFoundError(`Cannot ${method} ${pathname}`), req));
	}

	/** The panel's error answer (`panel.http({ formatError })`), or the default shape. */
	private errorResponse(error: unknown, req?: IncomingMessage): ErrorResponse {
		// The request (without a body) so the answer carries its id, like every adapter
		const kratosRequest = req
			? buildKratosRequest({
					method: req.method ?? 'GET',
					url: req.url ?? '/',
					protocol: this.requestProtocol(req),
					ip: req.socket.remoteAddress,
					remoteAddress: req.socket.remoteAddress,
					headers: req.headers,
					raw: req,
					panel: this.ctx.panel,
				})
			: undefined;
		const panel = this.ctx.panel as { errorResponse?: (error: unknown, req?: KratosRequest) => ErrorResponse };
		return typeof panel?.errorResponse === 'function'
			? panel.errorResponse(error, kratosRequest)
			: buildErrorResponse(error, { req: kratosRequest });
	}

	private sendErrorResponse(res: ServerResponse, answer: ErrorResponse): void {
		res.statusCode = answer.status;
		for (const [name, value] of Object.entries(answer.headers)) res.setHeader(name, value);
		res.setHeader('Content-Type', 'application/json; charset=utf-8');
		res.end(JSON.stringify(answer.body));
	}

	/** Reflective CORS (origin: true, credentials) matching the v1 express defaults. Returns true when a preflight was answered. */
	private applyCors(req: IncomingMessage, res: ServerResponse, method: string): boolean {
		const cors = this.ctx.cors;
		if (cors === false) {
			return false;
		}

		const requestOrigin = req.headers.origin;
		let allowOrigin: string | undefined;
		if (cors.origin === true) {
			allowOrigin = requestOrigin || '*';
		} else if (typeof cors.origin === 'string') {
			allowOrigin = cors.origin;
		} else if (Array.isArray(cors.origin) && requestOrigin && cors.origin.includes(requestOrigin)) {
			allowOrigin = requestOrigin;
		}

		if (allowOrigin) {
			res.setHeader('Access-Control-Allow-Origin', allowOrigin);
			res.setHeader('Vary', 'Origin');
		}
		if (cors.credentials) {
			res.setHeader('Access-Control-Allow-Credentials', 'true');
		}

		if (method === 'OPTIONS') {
			res.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,PUT,PATCH,POST,DELETE');
			const requestHeaders = req.headers['access-control-request-headers'];
			if (requestHeaders) {
				res.setHeader('Access-Control-Allow-Headers', requestHeaders);
			}
			res.statusCode = 204;
			res.end();
			return true;
		}

		return false;
	}

	private matchRoute(method: string, pathname: string): MatchedRoute | undefined {
		const pathSegments = pathname.split('/').filter(Boolean).map(decodeURIComponent);
		// HEAD runs the GET route (Node sends the headers without the body), like every framework
		const routeMethod = method === 'HEAD' ? 'GET' : method;

		for (const { route, segments } of this.routes) {
			if (route.method !== routeMethod || segments.length !== pathSegments.length) {
				continue;
			}

			const params: Record<string, string> = {};
			let ok = true;
			for (let i = 0; i < segments.length; i++) {
				const pattern = segments[i];
				if (pattern.startsWith(':')) {
					params[pattern.slice(1)] = pathSegments[i];
				} else if (pattern !== pathSegments[i]) {
					ok = false;
					break;
				}
			}

			if (ok) {
				return { route, params };
			}
		}

		return undefined;
	}

	private async dispatch(
		matched: MatchedRoute,
		req: IncomingMessage,
		res: ServerResponse,
		url: string,
	): Promise<void> {
		// Large-body routes that need a user: no credentials, no body read
		if (matched.route.requiresCredentials && !hasAuthCredentials(req.headers, matched.route.requiresCredentials)) {
			this.sendErrorResponse(
				res,
				missingCredentialsResponse(error => this.errorResponse(error, req)),
			);
			return;
		}
		// JSON only, or JSON and urlencoded forms on `body: 'form'` routes: 415 before reading
		const kind = classifyRequestBody(req.method ?? 'GET', req.headers, matched.route.body);
		if (kind === 'unsupported') {
			req.resume();
			this.sendErrorResponse(res, this.errorResponse(adapterErrors.unsupportedMediaType(), req));
			return;
		}
		const limit = matched.route.bodyLimit ? parseByteSize(matched.route.bodyLimit) : this.bodyLimitBytes;
		const body = kind === 'none' ? undefined : await this.readBody(req, res, limit, kind);
		if (body === TOO_LARGE) {
			return; // 413 already sent
		}
		if (body === INVALID_JSON) {
			return; // 400 already sent
		}

		const kratosRequest: KratosRequest = buildKratosRequest({
			method: matched.route.method,
			url,
			protocol: this.requestProtocol(req),
			ip: req.socket.remoteAddress,
			remoteAddress: req.socket.remoteAddress,
			params: matched.params,
			query: this.parseQuery(url),
			body,
			headers: req.headers,
			raw: req,
			panel: this.ctx.panel,
		});

		const reply = createReply(new NodeReplyDriver(res));
		await matched.route.handler(kratosRequest, reply);

		if (!reply.sent && !res.writableEnded) {
			// Handler finished without responding — mirror a hung express handler as an empty 200 end.
			res.end();
		}
	}

	/** The connection's own protocol; core applies X-Forwarded-Proto from trusted proxies. */
	private requestProtocol(req: IncomingMessage): string {
		return (req.socket as any).encrypted ? 'https' : 'http';
	}

	private parseQuery(url: string): Record<string, any> {
		const queryIndex = url.indexOf('?');
		const query: Record<string, any> = {};
		if (queryIndex === -1) {
			return query;
		}
		for (const [key, value] of new URLSearchParams(url.slice(queryIndex + 1))) {
			const existing = query[key];
			if (existing === undefined) {
				query[key] = value;
			} else if (Array.isArray(existing)) {
				existing.push(value);
			} else {
				query[key] = [existing, value];
			}
		}
		return query;
	}

	private async readBody(
		req: IncomingMessage,
		res: ServerResponse,
		limit: number,
		kind: 'json' | 'form',
	): Promise<any> {
		// Over the limit: stop buffering but drain the rest, so the client reads the 413
		const raw = await readRawBody(req, limit);
		if (raw === BODY_TOO_LARGE) {
			this.sendErrorResponse(res, this.errorResponse(adapterErrors.payloadTooLarge(), req));
			return TOO_LARGE;
		}
		if (raw.length === 0) {
			return undefined;
		}
		if (kind === 'form') {
			return parseFormBody(raw);
		}
		try {
			return JSON.parse(raw.toString('utf-8'));
		} catch {
			this.sendErrorResponse(res, this.errorResponse(adapterErrors.invalidJson(), req));
			return INVALID_JSON;
		}
	}

	private tryServeStatic(pathname: string, req: IncomingMessage, res: ServerResponse): boolean {
		for (const mount of this.staticMounts) {
			if (pathname === mount.urlPath || pathname.startsWith(`${mount.urlPath}/`)) {
				const relative = pathname.slice(mount.urlPath.length).replace(/^\//, '');
				const file = resolveStaticFile(mount.directory, relative, {
					acceptEncoding: req.headers['accept-encoding'],
					cacheControl: mountCacheControl(mount, relative),
					untrusted: mount.untrusted,
					precompressed: true,
				});
				if (file) {
					this.sendFile(file, res);
					return true;
				}
			}
		}
		return false;
	}

	private sendFile(file: ResolvedStaticFile, res: ServerResponse): void {
		res.statusCode = 200;
		for (const [name, value] of Object.entries(file.headers)) res.setHeader(name, value);
		res.end(fs.readFileSync(file.filePath));
	}
}

const TOO_LARGE = Symbol('body-too-large');
const INVALID_JSON = Symbol('invalid-json');

/**
 * ReplyDriver over a bare node ServerResponse — the smallest possible driver,
 * and the template for what a real framework driver implements.
 */
class NodeReplyDriver implements ReplyDriver {
	constructor(private res: ServerResponse) {}

	get raw(): unknown {
		return this.res;
	}

	setStatus(code: number): void {
		this.res.statusCode = code;
	}

	setHeader(name: string, value: string): void {
		this.res.setHeader(name, value);
	}

	getHeader(name: string): string | undefined {
		const value = this.res.getHeader(name);
		if (value === undefined || value === null) return undefined;
		return Array.isArray(value) ? value.join(', ') : String(value);
	}

	appendHeader(name: string, value: string): void {
		this.res.appendHeader(name, value);
	}

	sendBody(body: string | Buffer): void {
		this.res.end(body);
	}
}
