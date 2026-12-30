import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { Panel } from '../../Panel';
import { ViewService } from '../../views/ViewService';
import type { KratosHttpAdapter } from '../KratosHttpAdapter';
import type { KratosHandler, KratosMiddleware, KratosRequest } from '../types';
import { composeHandler } from '../pipeline';
import { AdminSpaService } from '../adminSpa';
import { runAuthContractSection } from './authContract';
import { runJobsContractSection } from './jobsContract';
import { ValidationError } from '../../resource/types';
import { ConflictError, ForbiddenError, HttpError, NotFoundError } from '../HttpError';
import { buildErrorResponse, defaultErrorBody, type ErrorFormatter } from '../errorFormat';
import { compileClientFilter, compileTrustProxy, type TrustProxy } from '../clientIp';
import { API_CSP, resolveDocumentSecurityHeaders, resolveSecurityHeaders } from '../securityHeaders';

/**
 * The test-runner primitives the suite needs, injected by the calling test file.
 * This module must NOT import vitest itself: it ships compiled to CommonJS, and
 * vitest cannot be require()d — the consumer's (ESM-transformed) test file passes
 * its own imports in instead.
 */
export interface ContractSuiteTestTools {
	describe: (name: string, fn: () => void) => void;
	it: (name: string, fn: () => void | Promise<void>) => void;
	beforeAll: (fn: () => void | Promise<void>) => void;
	afterAll: (fn: () => void | Promise<void>) => void;
	expect: (actual: any) => any;
}

/** `name` (plain) with `name.br` and `name.gz` siblings holding different scripts */
function writeCompressedFixture(directory: string, name: string): void {
	fs.writeFileSync(path.join(directory, name), 'console.log("plain")');
	fs.writeFileSync(path.join(directory, `${name}.br`), zlib.brotliCompressSync('console.log("br")'));
	fs.writeFileSync(path.join(directory, `${name}.gz`), zlib.gzipSync('console.log("gzip")'));
}

const TRICKY_TITLE = 'Suite </title><script>alert("x")</script> & Co';

/** The policy of HTML documents (views, `reply.html()`) in production (no media origins in the suite). */
const DOCUMENT_CSP =
	"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; " +
	"connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

/** The admin shell's: the admin client compiles serialized functions (`'unsafe-eval'`). */
const SHELL_CSP = DOCUMENT_CSP.replace("script-src 'self'", "script-src 'self' 'unsafe-eval'");

const INDEX_HTML_TEMPLATE = [
	'<!doctype html><html><head>',
	'<!-- KRATOS_PANEL_TITLE -->',
	'<!-- KRATOS_PANEL_FAVICON -->',
	'<!-- KRATOS_PANEL_SETTINGS -->',
	'</head><body><div id="root"></div></body></html>',
].join('\n');

export interface HttpContractSuiteConfig {
	/** Human-readable adapter name for the describe block */
	name: string;
	/** Fresh, un-initialized adapter instance */
	createAdapter: () => KratosHttpAdapter;
	/** Test-runner primitives from the calling test file: pass `{ describe, it, expect, beforeAll, afterAll }` from 'vitest' */
	test: ContractSuiteTestTools;
	/**
	 * False for an adapter mounted onto an app it does not own (NestJS): the app answers
	 * CORS, unknown paths and owns the server's settings, so those tests are skipped.
	 * Default true.
	 */
	ownsServer?: boolean;
}

/**
 * Minimal Panel stand-in for adapter-level contract tests.
 * Only the surface the HTTP layer itself touches is implemented.
 */
export function createStubPanel(
	basePath = '/kratosjs/api',
	panelPath = '/',
	options: { trustProxy?: TrustProxy; formatError?: ErrorFormatter; title?: string } = {},
): Panel {
	const trustProxyFn = options.trustProxy === undefined ? undefined : compileTrustProxy(options.trustProxy);
	return {
		getRequestIdHeader: () => 'x-request-id',
		errorResponse: (error: unknown, req?: KratosRequest) =>
			buildErrorResponse(error, { formatter: options.formatError, req }),
		getTrustProxyFn: () => trustProxyFn,
		getBasePath: () => basePath,
		getPanelPath: () => panelPath,
		getTitle: () => options.title ?? 'Contract Suite',
		getFavicon: () => undefined,
		getClientI18nConfig: () => ({}),
		transformMediaFieldsForStorage: async () => undefined,
		formatMediaKey: async (key: string, bucketName?: string) => ({ key, bucket: bucketName || 'default' }),
		resolveMediaUrl: async (mediaValue: any) =>
			typeof mediaValue === 'string' ? `/media/${mediaValue}` : undefined,
	} as unknown as Panel;
}

/**
 * Shared test suite asserting the KratosHttpAdapter contract against a live server.
 *
 * Every adapter (the in-repo InMemoryHttpAdapter reference and each published
 * framework adapter) must pass this suite unmodified — it pins the behaviors the
 * core relies on: request field mapping, reply semantics, cookie serialization,
 * error mapping, route precedence, static serving, and body limits.
 */
export function runHttpAdapterContractSuite(config: HttpContractSuiteConfig): void {
	const { describe, it, beforeAll, afterAll, expect } = config.test;
	const ownsServer = config.ownsServer !== false;
	/** Tests that need the adapter to own the server (CORS, 404s, server settings). */
	const itOwned = (name: string, fn: () => void | Promise<void>) => {
		if (ownsServer) it(name, fn);
	};

	describe(`HTTP adapter contract: ${config.name}`, () => {
		let adapter: KratosHttpAdapter;
		let baseUrl: string;
		let staticDir: string;
		const als = new AsyncLocalStorage<{ traceId: string }>();
		const callOrder: string[] = [];

		beforeAll(async () => {
			adapter = config.createAdapter();
			// Trust proxies on loopback: the suite's own requests come from 127.0.0.1
			// Error answers carry a marker, so the suite sees the panel's formatter was used
			const panel = createStubPanel('/kratosjs/api', '/', {
				trustProxy: 'loopback',
				formatError: info => ({ ...defaultErrorBody(info), formatted: true }),
			});

			await adapter.init({
				panel,
				basePath: '/kratosjs/api',
				panelPath: '/',
				trustProxy: 'loopback',
				// The panel's last-resort handler (panel.notFound() or its JSON 404)
				notFound: composeHandler([], async (req, reply) => {
					reply.status(404).json({ notFound: true, method: req.method, path: req.path });
				}),
				customNotFound: true,
				// Small default so an over-limit body still fits in socket buffers: Fastify
				// closes the connection after a 413, and a client still writing megabytes
				// would see a reset instead of the response.
				bodyLimit: '16kb',
				cors: { origin: true, credentials: true },
				securityHeaders: resolveSecurityHeaders(undefined, 'test'),
				// Node server settings the adapter applies to the server it creates
				server: { host: '127.0.0.1', keepAliveTimeout: 7000 },
			});

			// Static mount fixture
			staticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-http-contract-'));
			fs.writeFileSync(path.join(staticDir, 'hello.txt'), 'static hello');
			adapter.useStatic({ urlPath: '/assets', directory: staticDir });
			// Nested mount (two-segment prefix) — the Views system serves built assets
			// under `/views/assets`, which real adapters (express.static, @fastify/static)
			// mount differently than a single-segment prefix.
			adapter.useStatic({ urlPath: '/views/assets', directory: staticDir });
			// An upload folder (untrusted): served with nosniff + a sandbox CSP
			fs.writeFileSync(
				path.join(staticDir, 'evil.svg'),
				'<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>',
			);
			fs.writeFileSync(path.join(staticDir, 'page.html'), '<script>1</script>');
			adapter.useStatic({ urlPath: '/uploads', directory: staticDir, untrusted: true });
			// Precompressed siblings (served when accepted, never from upload folders), a
			// MediaAdapter-named upload and an immutable (content-hashed) mount
			writeCompressedFixture(staticDir, 'bundle.js');
			fs.writeFileSync(path.join(staticDir, `photo-${'0a'.repeat(16)}.png`), 'png');
			adapter.useStatic({ urlPath: '/built', directory: staticDir, immutable: true });

			// --- Routes. Registration order matters: /echo/greet must beat /echo/:resource ---

			// Body limits: the default (16kb here) and per-route limits above and below it
			const bodySize: KratosHandler = async (req, reply) =>
				reply.json({ size: typeof req.body?.file === 'string' ? req.body.file.length : 0 });
			adapter.registerRoute({ method: 'POST', path: '/limits/default', source: 'app', handler: bodySize });
			adapter.registerRoute({
				method: 'POST',
				path: '/limits/big/:id',
				source: 'app',
				bodyLimit: '8mb',
				handler: bodySize,
			});
			adapter.registerRoute({
				method: 'POST',
				path: '/limits/signed-in/:id',
				source: 'panel',
				bodyLimit: '8mb',
				requiresCredentials: true,
				handler: bodySize,
			});
			// Only the guards the route accepts count (5.0): a web session cookie, no bearer token
			adapter.registerRoute({
				method: 'POST',
				path: '/limits/web-only/:id',
				source: 'app',
				bodyLimit: '8mb',
				requiresCredentials: { cookies: ['kratos_web_session', '__Host-kratos_web_session'], bearer: false },
				handler: bodySize,
			});
			adapter.registerRoute({
				method: 'POST',
				path: '/limits/tiny',
				source: 'app',
				bodyLimit: '1kb',
				handler: bodySize,
			});

			// Bodies (#13): JSON-only by default, JSON or urlencoded on a form route
			const echoBody: KratosHandler = async (req, reply) => reply.json({ body: req.body ?? null });
			adapter.registerRoute({ method: 'POST', path: '/bodies/json', source: 'panel', handler: echoBody });
			adapter.registerRoute({
				method: 'POST',
				path: '/bodies/form',
				source: 'app',
				body: 'form',
				bodyLimit: '1kb',
				handler: echoBody,
			});

			adapter.registerRoute({
				method: 'GET',
				path: '/errors/throttled',
				source: 'app',
				handler: composeHandler([], async () => {
					throw new HttpError(429, 'Slow down', { code: 'slow_down', headers: { 'Retry-After': '7' } });
				}),
			});

			adapter.registerRoute({
				method: 'GET',
				path: '/request-id',
				source: 'app',
				handler: async (req, reply) => reply.json({ id: req.id }),
			});

			adapter.registerRoute({
				method: 'GET',
				path: '/client-ip',
				source: 'app',
				handler: async (req, reply) => reply.json({ ip: req.ip }),
			});

			adapter.registerRoute({
				method: 'GET',
				path: '/echo/greet',
				source: 'app',
				handler: async (_req, reply) => reply.json({ winner: 'literal' }),
			});

			adapter.registerRoute({
				method: 'GET',
				path: '/echo/:resource',
				source: 'panel',
				handler: async (req, reply) => reply.json({ winner: 'param', resource: req.params.resource }),
			});

			adapter.registerRoute({
				method: 'POST',
				path: '/echo/:resource/:id',
				source: 'app',
				handler: async (req, reply) => {
					reply.json({
						method: req.method,
						path: req.path,
						url: req.url,
						protocol: req.protocol,
						host: req.host,
						hasIp: typeof req.ip === 'string' && req.ip.length > 0,
						params: req.params,
						query: req.query,
						body: req.body,
						contentType: req.header('Content-Type'),
						cookies: req.cookies,
					});
				},
			});

			adapter.registerRoute({
				method: 'GET',
				path: '/replies/status-header',
				source: 'app',
				handler: async (_req, reply) => {
					reply.status(201).header('X-KratosJs-Refresh-Badges', 'true').json({ created: true });
				},
			});

			adapter.registerRoute({
				method: 'GET',
				path: '/replies/cookies',
				source: 'app',
				handler: async (_req, reply) => {
					reply
						.cookie('kratosjs_access_token', 'abc123', {
							httpOnly: true,
							sameSite: 'lax',
							path: '/',
							maxAge: 15 * 60 * 1000,
						})
						.cookie('kratosjs_refresh_token', 'def456', {
							httpOnly: true,
							sameSite: 'lax',
							path: '/kratosjs/api/auth/refresh',
							maxAge: 7 * 24 * 60 * 60 * 1000,
						})
						.json({ ok: true });
				},
			});

			adapter.registerRoute({
				method: 'GET',
				path: '/replies/clear-cookies',
				source: 'app',
				handler: async (_req, reply) => {
					reply.clearCookie('kratosjs_access_token', { path: '/' }).json({ ok: true });
				},
			});

			adapter.registerRoute({
				method: 'GET',
				path: '/replies/redirect',
				source: 'app',
				handler: async (_req, reply) => reply.redirect('https://example.com/next'),
			});

			// Views coerce post-mutation redirects to 303 (See Other) — the adapter must
			// pass an explicit redirect status through unchanged. Top-level path (no basePath).
			adapter.registerRoute({
				method: 'POST',
				path: '/views/submit',
				source: 'app',
				handler: async (_req, reply) => reply.redirect('/thanks', 303),
			});

			adapter.registerRoute({
				method: 'GET',
				path: '/replies/redirect-to',
				source: 'app',
				handler: async (_req, reply) => reply.redirectTo('/page/permissions', { message: 'Saved' }),
			});

			adapter.registerRoute({
				method: 'GET',
				path: '/replies/export',
				source: 'app',
				handler: async (_req, reply) => {
					reply
						.header('Content-Type', 'text/csv')
						.header('Content-Disposition', 'attachment; filename="export.csv"')
						.send(Buffer.from('id,name\n1,Alice\n'));
				},
			});

			adapter.registerRoute({
				method: 'GET',
				path: '/replies/html',
				source: 'app',
				handler: async (_req, reply) => reply.html('<h1>hello</h1>'),
			});

			// --- Error mapping through the composed pipeline ---

			adapter.registerRoute({
				method: 'GET',
				path: '/errors/validation',
				source: 'app',
				handler: composeHandler([], async () => {
					throw new ValidationError('Name is required', 'name', 'required');
				}),
			});

			adapter.registerRoute({
				method: 'GET',
				path: '/errors/not-found',
				source: 'app',
				handler: composeHandler([], async () => {
					throw new NotFoundError('Record not found');
				}),
			});

			adapter.registerRoute({
				method: 'GET',
				path: '/errors/forbidden',
				source: 'app',
				handler: composeHandler([], async () => {
					throw new ForbiddenError('Not your record', { code: 'not_owner' });
				}),
			});

			adapter.registerRoute({
				method: 'GET',
				path: '/errors/conflict',
				source: 'app',
				handler: composeHandler([], async () => {
					throw new ConflictError('Email already taken', { details: { field: 'email' } });
				}),
			});

			adapter.registerRoute({
				method: 'GET',
				path: '/errors/plain-not-found',
				source: 'app',
				handler: composeHandler([], async () => {
					throw new Error('Category not found');
				}),
			});

			adapter.registerRoute({
				method: 'GET',
				path: '/errors/generic',
				source: 'app',
				handler: composeHandler([], async () => {
					throw new Error('Something exploded');
				}),
			});

			// --- Pipeline semantics over the adapter ---

			const contextStep: KratosMiddleware = async (_req, _reply, next) => {
				callOrder.push('context');
				await als.run({ traceId: 'trace-42' }, () => next());
			};

			const authStep: KratosMiddleware = async (req, reply, next) => {
				callOrder.push('auth');
				if (req.header('Authorization') !== 'Bearer good') {
					reply.status(401).json({ error: 'Unauthorized' });
					return;
				}
				await next();
			};

			adapter.registerRoute({
				method: 'GET',
				path: '/pipeline/guarded',
				source: 'app',
				handler: composeHandler([contextStep, authStep], async (_req, reply) => {
					callOrder.push('handler');
					reply.json({ traceId: als.getStore()?.traceId ?? null });
				}),
			});

			await adapter.listen(0);
			baseUrl = `http://127.0.0.1:${adapter.getPort()}`;
		});

		afterAll(async () => {
			await adapter.close();
			fs.rmSync(staticDir, { recursive: true, force: true });
		});

		it('resolves req.ip through trusted proxies (trustProxy)', async () => {
			const ip = async (forwardedFor?: string) =>
				(
					await (
						await fetch(`${baseUrl}/client-ip`, {
							headers: forwardedFor ? { 'X-Forwarded-For': forwardedFor } : {},
						})
					).json()
				).ip;

			// No header: the connecting (loopback) address
			expect(['127.0.0.1', '::1']).toContain(await ip());
			// One trusted hop (the loopback socket): the forwarded client
			expect(await ip('203.0.113.7')).toBe('203.0.113.7');
			// Walks right to left and stops at the first untrusted hop: a client cannot
			// pick its own address by prepending one
			expect(await ip('198.51.100.9, 203.0.113.7')).toBe('203.0.113.7');
		});

		itOwned('takes a long key, and one with reserved characters, as a path parameter', async () => {
			for (const id of ['k'.repeat(1000), 'a/b c?d#e%f', '1~é!']) {
				const res = await fetch(`${baseUrl}/echo/users/${encodeURIComponent(id)}`, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: '{}',
				});
				expect(res.status).toBe(200);
				expect((await res.json()).params).toEqual({ resource: 'users', id });
			}
		});

		it('maps request fields: params, query, body, headers, cookies, ip, protocol, host', async () => {
			const res = await fetch(`${baseUrl}/echo/users/42?filter=active&tag=a&tag=b`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Cookie: 'kratosjs_access_token=tok123; other=x',
				},
				body: JSON.stringify({ hello: 'world', nested: { n: 1 } }),
			});

			expect(res.status).toBe(200);
			const data = await res.json();
			expect(data.method).toBe('POST');
			expect(data.path).toBe('/echo/users/42');
			expect(data.url).toContain('filter=active');
			expect(data.protocol).toBe('http');
			expect(typeof data.host).toBe('string');
			expect(data.hasIp).toBe(true);
			expect(data.params).toEqual({ resource: 'users', id: '42' });
			expect(data.query.filter).toBe('active');
			expect(data.query.tag).toEqual(['a', 'b']);
			expect(data.body).toEqual({ hello: 'world', nested: { n: 1 } });
			expect(data.contentType).toContain('application/json');
			expect(data.cookies).toEqual({ kratosjs_access_token: 'tok123', other: 'x' });
		});

		it('honors X-Forwarded-Proto and X-Forwarded-Host from a trusted proxy', async () => {
			const res = await fetch(`${baseUrl}/echo/users/1`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					'X-Forwarded-Proto': 'https',
					'X-Forwarded-Host': 'admin.example.com',
				},
				body: JSON.stringify({}),
			});
			const data = await res.json();
			expect(data.protocol).toBe('https');
			expect(data.host).toBe('admin.example.com');
		});

		it('refuses or drops __proto__ and constructor.prototype keys in JSON bodies', async () => {
			const res = await fetch(`${baseUrl}/echo/users/1`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: '{"a":1,"__proto__":{"polluted":true},"nested":{"constructor":{"prototype":{"polluted":true}}},"list":[{"__proto__":{"x":1}}]}',
			});
			// Either refused (Hapi's and Koa's parsers answer 400) or the keys are dropped
			if (res.status === 400) {
				expect(({} as any).polluted).toBeUndefined();
				return;
			}
			const data = await res.json();
			expect(data.body).toEqual({ a: 1, nested: { constructor: {} }, list: [{}] });
			const merged = Object.assign({}, data.body);
			expect((merged as any).polluted).toBeUndefined();
			expect(({} as any).polluted).toBeUndefined();
		});

		it('registration order wins over pattern specificity (custom routes beat params)', async () => {
			const literal = await fetch(`${baseUrl}/echo/greet`);
			expect(await literal.json()).toEqual({ winner: 'literal' });

			const param = await fetch(`${baseUrl}/echo/posts`);
			expect(await param.json()).toEqual({ winner: 'param', resource: 'posts' });
		});

		it('sends status codes and custom headers', async () => {
			const res = await fetch(`${baseUrl}/replies/status-header`);
			expect(res.status).toBe(201);
			expect(res.headers.get('X-KratosJs-Refresh-Badges')).toBe('true');
			expect(await res.json()).toEqual({ created: true });
		});

		it('serializes cookies exactly (path scoping, HttpOnly, SameSite, Max-Age in seconds)', async () => {
			const res = await fetch(`${baseUrl}/replies/cookies`);
			const setCookies = res.headers.getSetCookie();
			expect(setCookies).toHaveLength(2);

			const access = setCookies.find(cookie => cookie.startsWith('kratosjs_access_token='))!;
			expect(access).toContain('kratosjs_access_token=abc123');
			expect(access).toContain('Max-Age=900');
			expect(access).toContain('Path=/');
			expect(access).toContain('HttpOnly');
			expect(access).toContain('SameSite=Lax');

			const refresh = setCookies.find(cookie => cookie.startsWith('kratosjs_refresh_token='))!;
			// The refresh cookie MUST be scoped to the refresh endpoint (v1 regression guard)
			expect(refresh).toContain('Path=/kratosjs/api/auth/refresh');
			expect(refresh).toContain('Max-Age=604800');
		});

		it('clears cookies with an epoch expiry', async () => {
			const res = await fetch(`${baseUrl}/replies/clear-cookies`);
			const setCookies = res.headers.getSetCookie();
			expect(setCookies).toHaveLength(1);
			expect(setCookies[0]).toContain('kratosjs_access_token=');
			expect(setCookies[0]).toContain('Expires=Thu, 01 Jan 1970');
			expect(setCookies[0]).toContain('Path=/');
		});

		it('issues real HTTP redirects', async () => {
			const res = await fetch(`${baseUrl}/replies/redirect`, { redirect: 'manual' });
			expect(res.status).toBe(302);
			expect(res.headers.get('Location')).toBe('https://example.com/next');
		});

		it('passes an explicit redirect status through (303 for view form posts)', async () => {
			const res = await fetch(`${baseUrl}/views/submit`, { method: 'POST', redirect: 'manual' });
			expect(res.status).toBe(303);
			expect(res.headers.get('Location')).toBe('/thanks');
		});

		it('redirectTo responds with the JSON redirect shape', async () => {
			const res = await fetch(`${baseUrl}/replies/redirect-to`);
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual({ redirect: '/page/permissions', message: 'Saved' });
		});

		it('sends binary bodies with explicit content type (export download)', async () => {
			const res = await fetch(`${baseUrl}/replies/export`);
			expect(res.headers.get('Content-Type')).toContain('text/csv');
			expect(res.headers.get('Content-Disposition')).toBe('attachment; filename="export.csv"');
			expect(await res.text()).toBe('id,name\n1,Alice\n');
		});

		it('sends HTML with the right content type', async () => {
			const res = await fetch(`${baseUrl}/replies/html`);
			expect(res.headers.get('Content-Type')).toContain('text/html');
			expect(await res.text()).toBe('<h1>hello</h1>');
		});

		it('maps ValidationError to a structured 400', async () => {
			const res = await fetch(`${baseUrl}/errors/validation`);
			expect(res.status).toBe(400);
			const data = await res.json();
			expect(data.message).toBe('Name is required');
			expect(data.field).toBe('name');
			expect(data.rule).toBe('required');
		});

		it('maps typed HTTP errors to their status', async () => {
			const notFound = await fetch(`${baseUrl}/errors/not-found`);
			expect(notFound.status).toBe(404);
			expect((await notFound.json()).message).toBe('Record not found');

			const forbidden = await fetch(`${baseUrl}/errors/forbidden`);
			expect(forbidden.status).toBe(403);
			expect(await forbidden.json()).toMatchObject({ message: 'Not your record', code: 'not_owner' });

			const conflict = await fetch(`${baseUrl}/errors/conflict`);
			expect(conflict.status).toBe(409);
			expect(await conflict.json()).toMatchObject({
				message: 'Email already taken',
				details: { field: 'email' },
			});
		});

		it('does not guess a status from the message of a plain Error', async () => {
			const res = await fetch(`${baseUrl}/errors/plain-not-found`);
			expect(res.status).toBe(500);
			expect((await res.json()).message).toBe('Internal server error');
		});

		it('maps unexpected errors to 500 without leaking their message', async () => {
			const res = await fetch(`${baseUrl}/errors/generic`);
			expect(res.status).toBe(500);
			expect((await res.json()).message).toBe('Internal server error');
		});

		it('middleware short-circuits without reaching the handler, in order', async () => {
			callOrder.length = 0;
			const denied = await fetch(`${baseUrl}/pipeline/guarded`);
			expect(denied.status).toBe(401);
			expect(callOrder).toEqual(['context', 'auth']);
		});

		it('AsyncLocalStorage context set in middleware is visible in the handler', async () => {
			callOrder.length = 0;
			const res = await fetch(`${baseUrl}/pipeline/guarded`, {
				headers: { Authorization: 'Bearer good' },
			});
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual({ traceId: 'trace-42' });
			expect(callOrder).toEqual(['context', 'auth', 'handler']);
		});

		it('serves a nested static mount (views assets)', async () => {
			const res = await fetch(`${baseUrl}/views/assets/hello.txt`);
			expect(res.status).toBe(200);
			expect(await res.text()).toBe('static hello');
		});

		itOwned('answers unmatched requests with the panel not-found handler, after static files', async () => {
			const get = await fetch(`${baseUrl}/no/such/page?x=1`);
			expect(get.status).toBe(404);
			expect(await get.json()).toEqual({ notFound: true, method: 'GET', path: '/no/such/page' });

			const post = await fetch(`${baseUrl}/no/such/thing`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ a: 1 }),
			});
			expect(post.status).toBe(404);
			expect(await post.json()).toMatchObject({ notFound: true, method: 'POST' });

			// A missing file under a static mount also ends here
			const missing = await fetch(`${baseUrl}/uploads/missing.png`);
			expect(missing.status).toBe(404);
			expect(await missing.json()).toMatchObject({ notFound: true });
		});

		it('serves untrusted mounts (uploads) with nosniff and a sandbox CSP', async () => {
			const png = await fetch(`${baseUrl}/uploads/hello.txt`);
			expect(png.status).toBe(200);
			expect(png.headers.get('x-content-type-options')).toBe('nosniff');

			const svg = await fetch(`${baseUrl}/uploads/evil.svg`);
			expect(svg.status).toBe(200);
			expect(svg.headers.get('x-content-type-options')).toBe('nosniff');
			expect(svg.headers.get('content-security-policy')).toContain('sandbox');

			const html = await fetch(`${baseUrl}/uploads/page.html`);
			expect(html.headers.get('content-security-policy')).toContain('sandbox');
			expect(html.headers.get('content-disposition')).toBe('attachment');

			// Trusted mounts keep the panel's (API) policy
			const trusted = await fetch(`${baseUrl}/assets/hello.txt`);
			expect(trusted.headers.get('content-security-policy')).toBe(API_CSP);
		});

		it('serves the precompressed sibling the request accepts (F4)', async () => {
			const fetchAs = (url: string, encoding: string) =>
				fetch(`${baseUrl}${url}`, { headers: { 'Accept-Encoding': encoding } });

			const br = await fetchAs('/assets/bundle.js', 'gzip, deflate, br');
			expect(br.headers.get('content-encoding')).toBe('br');
			expect(br.headers.get('content-type')).toContain('javascript');
			expect(br.headers.get('vary')).toMatch(/accept-encoding/i);
			expect(await br.text()).toBe('console.log("br")');

			const gzip = await fetchAs('/assets/bundle.js', 'gzip');
			expect(gzip.headers.get('content-encoding')).toBe('gzip');
			expect(await gzip.text()).toBe('console.log("gzip")');

			const plain = await fetchAs('/assets/bundle.js', 'identity');
			expect(plain.headers.get('content-encoding')).toBeNull();
			expect(await plain.text()).toBe('console.log("plain")');

			// Upload folders send the file as stored
			const upload = await fetchAs('/uploads/bundle.js', 'gzip, br');
			expect(upload.headers.get('content-encoding')).toBeNull();
			expect(await upload.text()).toBe('console.log("plain")');
		});

		it('caches immutable mounts and MediaAdapter-named uploads for a year (F4)', async () => {
			const cacheOf = async (url: string) => {
				const res = await fetch(`${baseUrl}${url}`);
				await res.arrayBuffer();
				expect(res.status).toBe(200);
				return res.headers.get('cache-control') ?? '';
			};
			expect(await cacheOf('/built/hello.txt')).toBe('public, max-age=31536000, immutable');
			expect(await cacheOf(`/uploads/photo-${'0a'.repeat(16)}.png`)).toBe('public, max-age=31536000, immutable');
			expect(await cacheOf('/uploads/hello.txt')).not.toContain('immutable');
			expect(await cacheOf('/assets/hello.txt')).not.toContain('immutable');
		});

		it('serves static mounts', async () => {
			const res = await fetch(`${baseUrl}/assets/hello.txt`);
			expect(res.status).toBe(200);
			expect(await res.text()).toBe('static hello');
		});

		const postJson = (url: string, size: number) =>
			fetch(`${baseUrl}${url}`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ file: 'a'.repeat(size) }),
			});

		it('accepts multi-megabyte JSON bodies on a route with a raised bodyLimit (uploads)', async () => {
			const res = await postJson('/limits/big/1', 4 * 1024 * 1024);
			expect(res.status).toBe(200);
			expect((await res.json()).size).toBe(4 * 1024 * 1024);
		});

		it('answers a JSON 413 above the default body limit', async () => {
			expect((await postJson('/limits/default', 8 * 1024)).status).toBe(200);
			const res = await postJson('/limits/default', 32 * 1024);
			expect(res.status).toBe(413);
			expect(res.headers.get('content-type')).toContain('application/json');
			expect(typeof (await res.json()).message).toBe('string');
		});

		it('answers 401 before reading the body on a requiresCredentials route without credentials', async () => {
			// A small body: with a large unread one some servers close the connection after
			// answering, which the client may see before the 401 (the body is never parsed)
			const anonymous = await postJson('/limits/signed-in/1', 1024);
			expect(anonymous.status).toBe(401);
			expect((await anonymous.json()).code).toBe('missing_credentials');

			const credentials: Record<string, string>[] = [
				{ cookie: 'kratos_admin_session=abc' },
				{ authorization: 'Bearer abc' },
			];
			for (const headers of credentials) {
				const res = await fetch(`${baseUrl}/limits/signed-in/1`, {
					method: 'POST',
					headers: { 'content-type': 'application/json', ...headers },
					body: JSON.stringify({ file: 'a'.repeat(4 * 1024 * 1024) }),
				});
				expect(res.status).toBe(200);
				expect((await res.json()).size).toBe(4 * 1024 * 1024);
			}
		});

		it("checks only the credentials of the route's guards before reading the body", async () => {
			const send = (headers: Record<string, string>) =>
				fetch(`${baseUrl}/limits/web-only/1`, {
					method: 'POST',
					headers: { 'content-type': 'application/json', ...headers },
					body: JSON.stringify({ file: 'a'.repeat(1024) }),
				});
			const refused: Record<string, string>[] = [
				{ cookie: 'kratos_admin_session=abc' },
				{ authorization: 'Bearer abc' },
				{},
			];
			for (const headers of refused) {
				const res = await send(headers);
				expect({ headers, status: res.status }).toEqual({ headers, status: 401 });
				expect((await res.json()).code).toBe('missing_credentials');
			}
			const ok = await send({ cookie: 'other=1; kratos_web_session=abc' });
			expect(ok.status).toBe(200);
			expect((await ok.json()).size).toBe(1024);
		});

		it('answers body, credential and thrown errors in the panel error shape', async () => {
			const tooLarge = await postJson('/limits/default', 32 * 1024);
			expect(await tooLarge.json()).toMatchObject({ code: 'payload_too_large', formatted: true });

			const invalid = await fetch(`${baseUrl}/limits/default`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: '{"file": ',
			});
			expect(invalid.status).toBe(400);
			expect(await invalid.json()).toMatchObject({ code: 'invalid_json', formatted: true });

			const anonymous = await postJson('/limits/signed-in/1', 10);
			const missing = await anonymous.json();
			expect(missing).toMatchObject({ code: 'missing_credentials', formatted: true });
			expect(missing.error).toBe(missing.message);

			const thrown = await fetch(`${baseUrl}/errors/throttled`);
			expect(thrown.status).toBe(429);
			expect(thrown.headers.get('retry-after')).toBe('7');
			const thrownBody = await thrown.json();
			expect(thrownBody).toMatchObject({ message: 'Slow down', code: 'slow_down', formatted: true });
			expect(typeof thrownBody.requestId).toBe('string');
		});

		it('gives errors answered before the handler a request id (body and header)', async () => {
			const answers = [
				await postJson('/limits/default', 32 * 1024),
				await fetch(`${baseUrl}/limits/default`, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: '{"file": ',
				}),
				await postJson('/limits/signed-in/1', 10),
			];
			for (const res of answers) {
				const body = await res.json();
				expect(typeof body.requestId).toBe('string');
				expect(res.headers.get('x-request-id')).toBe(body.requestId);
			}
		});

		itOwned('applies the server settings (host, keep-alive timeout) to the server it creates', async () => {
			const res = await fetch(`${baseUrl}/echo/greet`);
			expect(res.status).toBe(200);
			expect(res.headers.get('keep-alive')).toContain('timeout=7');
		});

		it('gives every request an id (core builds it from the trusted header or a UUID)', async () => {
			const fresh = await (await fetch(`${baseUrl}/request-id`)).json();
			expect(fresh.id).toMatch(/^[0-9a-f-]{36}$/);
			const trusted = await (
				await fetch(`${baseUrl}/request-id`, { headers: { 'x-request-id': 'lb-7' } })
			).json();
			expect(trusted.id).toBe('lb-7');
		});

		it('answers a JSON 413 above a lowered per-route limit', async () => {
			expect((await postJson('/limits/tiny', 100)).status).toBe(200);
			const res = await postJson('/limits/tiny', 4 * 1024);
			expect(res.status).toBe(413);
			expect(res.headers.get('content-type')).toContain('application/json');
		});

		itOwned('returns CORS headers reflecting the origin with credentials', async () => {
			const res = await fetch(`${baseUrl}/echo/greet`, {
				headers: { Origin: 'http://localhost:5173' },
			});
			expect(res.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:5173');
			expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true');
		});

		itOwned('answers a CORS preflight with 204 and the allowed methods and headers', async () => {
			const res = await fetch(`${baseUrl}/bodies/json`, {
				method: 'OPTIONS',
				headers: {
					Origin: 'http://localhost:5173',
					'Access-Control-Request-Method': 'POST',
					'Access-Control-Request-Headers': 'content-type',
				},
			});
			expect(res.status).toBe(204);
			expect(res.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:5173');
			expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true');
			expect(res.headers.get('Access-Control-Allow-Methods')).toContain('POST');
			expect((res.headers.get('Access-Control-Allow-Headers') ?? '').toLowerCase()).toContain('content-type');
			expect(res.headers.get('x-content-type-options')).toBe('nosniff');
			expect(res.headers.get('x-frame-options')).toBe('DENY');
			expect(res.headers.get('content-security-policy')).toBe(API_CSP);
		});

		const post = (url: string, body: BodyInit | undefined, contentType?: string) =>
			fetch(`${baseUrl}${url}`, {
				method: 'POST',
				headers: contentType ? { 'Content-Type': contentType } : {},
				body,
			});

		it('answers 415 for a body that is not JSON on a JSON route, in the panel shape (#13)', async () => {
			const refused: Array<[string | undefined, BodyInit]> = [
				['text/plain', '{"a":1}'],
				['application/x-www-form-urlencoded', 'a=1'],
				[
					'multipart/form-data; boundary=x',
					'--x\r\nContent-Disposition: form-data; name="a"\r\n\r\n1\r\n--x--',
				],
				// A body without a Content-Type
				[undefined, new Uint8Array([123, 125])],
			];
			for (const [type, body] of refused) {
				const res = await post('/bodies/json', body, type);
				expect(res.status).toBe(415);
				expect(res.headers.get('content-type')).toContain('application/json');
				const answer = await res.json();
				expect(answer).toMatchObject({ code: 'unsupported_media_type', formatted: true });
				expect(typeof answer.requestId).toBe('string');
			}
		});

		it('refuses a non-JSON body on every spelling of a JSON route the router matches (#13)', async () => {
			// Express and @koa/router match paths case-insensitively and with a trailing slash:
			// the body check must match them the same way, or the body is parsed (Koa parsed
			// forms) and the handler runs. A spelling the router does not match is a 404.
			for (const spelling of ['/bodies/JSON', '/Bodies/Json/', '/bodies/json/', '/bodies/%6Ason']) {
				for (const [type, body] of [
					['application/x-www-form-urlencoded', 'a=1'],
					['text/plain', '{"a":1}'],
				]) {
					const res = await post(spelling, body, type);
					await res.arrayBuffer();
					expect({ spelling, type, status: res.status }).toEqual({
						spelling,
						type,
						status: res.status === 404 ? 404 : 415,
					});
				}
			}
		});

		it('answers 401 before reading the body on every spelling of a requiresCredentials route', async () => {
			for (const spelling of ['/limits/SIGNED-IN/1', '/Limits/signed-in/1/']) {
				const res = await postJson(spelling, 1024);
				await res.arrayBuffer();
				expect({ spelling, status: res.status }).toEqual({
					spelling,
					status: res.status === 404 ? 404 : 401,
				});
			}
		});

		it('reads JSON, with or without a charset, and a request without a body (#13)', async () => {
			const json = await post('/bodies/json', '{"a":1}', 'application/json; charset=utf-8');
			expect(json.status).toBe(200);
			expect(await json.json()).toEqual({ body: { a: 1 } });

			const empty = await fetch(`${baseUrl}/bodies/json`, { method: 'POST' });
			expect(empty.status).toBe(200);
			expect(await empty.json()).toEqual({ body: null });
		});

		it('parses urlencoded bodies flat on a form route, without prototype keys (#13)', async () => {
			const res = await post(
				'/bodies/form',
				'a=1&b%5Bc%5D=2&a=3&list%5B%5D=x&list%5B%5D=y&__proto__=p&constructor=c&prototype=q&empty=&n=%F0%9F%99%82',
				'application/x-www-form-urlencoded',
			);
			expect(res.status).toBe(200);
			const { body } = await res.json();
			// Flat key -> string: brackets stay in the key, the first value wins
			expect(body).toEqual({ a: '1', 'b[c]': '2', 'list[]': 'x', empty: '', n: '\u{1F642}' });
			expect(({} as any).p).toBeUndefined();

			// JSON is still accepted on a form route
			const json = await post('/bodies/form', '{"a":[1,2]}', 'application/json');
			expect(await json.json()).toEqual({ body: { a: [1, 2] } });

			// Other types are refused there too
			expect((await post('/bodies/form', 'a=1', 'text/plain')).status).toBe(415);
		});

		it("answers a JSON 413 above a form route's limit (#13)", async () => {
			const res = await post('/bodies/form', `a=${'x'.repeat(4 * 1024)}`, 'application/x-www-form-urlencoded');
			expect(res.status).toBe(413);
			expect(await res.json()).toMatchObject({ code: 'payload_too_large', formatted: true });
		});

		it('answers 413 from a declared Content-Length before the body arrives (JSON and form routes)', async () => {
			// The client announces 8 MB and sends 1 kB: an adapter that waits for the whole body
			// before refusing it never answers
			const send = (url: string, contentType: string) =>
				new Promise<{ status: number; body: string }>((resolve, reject) => {
					const request = http.request(`${baseUrl}${url}`, {
						method: 'POST',
						headers: { 'Content-Type': contentType, 'Content-Length': String(8 * 1024 * 1024) },
					});
					const timer = setTimeout(() => {
						request.destroy();
						reject(new Error(`${url}: no answer before the body was sent`));
					}, 3000);
					request.on('response', response => {
						let body = '';
						response.on('data', chunk => (body += chunk));
						response.on('end', () => {
							clearTimeout(timer);
							request.destroy();
							resolve({ status: response.statusCode ?? 0, body });
						});
					});
					request.on('error', error => {
						clearTimeout(timer);
						reject(error);
					});
					request.write(contentType === 'application/json' ? '{"a":"' : 'a=');
					request.write('x'.repeat(1024));
				});
			for (const [url, type] of [
				['/bodies/form', 'application/x-www-form-urlencoded'],
				['/bodies/form', 'application/json'],
				['/limits/tiny', 'application/json'],
			]) {
				const answer = await send(url, type);
				expect({ url, type, status: answer.status }).toEqual({ url, type, status: 413 });
				expect(JSON.parse(answer.body)).toMatchObject({ code: 'payload_too_large' });
			}
		});

		it('sends JSON answers and errors with Cache-Control: no-store (#20)', async () => {
			const answers = [
				await fetch(`${baseUrl}/echo/greet`),
				await fetch(`${baseUrl}/errors/forbidden`),
				await post('/bodies/json', 'a', 'text/plain'),
				await postJson('/limits/default', 32 * 1024),
			];
			for (const res of answers) {
				await res.arrayBuffer();
				expect(res.headers.get('cache-control')).toBe('no-store');
				expect(res.headers.get('content-security-policy')).toBe(API_CSP);
				expect(res.headers.get('x-frame-options')).toBe('DENY');
			}
		});
	});

	describe(`HTTP adapter contract: ${config.name} — admin SPA (production)`, () => {
		let adapter: KratosHttpAdapter;
		let baseUrl: string;
		let appRoot: string;

		beforeAll(async () => {
			// Fixture app with a built admin bundle
			appRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-http-spa-'));
			const adminDist = path.join(appRoot, 'dist', 'admin');
			fs.mkdirSync(path.join(adminDist, 'assets'), { recursive: true });
			fs.writeFileSync(path.join(adminDist, 'index.html'), INDEX_HTML_TEMPLATE);
			fs.writeFileSync(path.join(adminDist, 'assets', 'app.js'), 'console.log("bundle");');
			writeCompressedFixture(path.join(adminDist, 'assets'), 'index-B1c2D3e4.js');

			adapter = config.createAdapter();
			// A title that would break out of <title> (and the settings) if it were not escaped
			const panel = createStubPanel('/kratosjs/api', '/', { title: TRICKY_TITLE });

			await adapter.init({
				panel,
				basePath: '/kratosjs/api',
				panelPath: '/',
				bodyLimit: '1mb',
				cors: false,
				securityHeaders: resolveSecurityHeaders(undefined, 'production'),
				server: { host: '127.0.0.1' }, // loopback: a wildcard bind can be shadowed on macOS
			});

			fs.writeFileSync(path.join(appRoot, 'note.txt'), 'a file');
			adapter.useStatic({ urlPath: '/files', directory: appRoot });

			adapter.registerRoute({
				method: 'GET',
				path: '/kratosjs/api/meta',
				source: 'panel',
				handler: async (_req, reply) => reply.json({ api: true }),
			});
			adapter.registerRoute({
				method: 'GET',
				path: '/kratosjs/api/client-ip',
				source: 'panel',
				handler: async (req, reply) => reply.json({ ip: req.ip, protocol: req.protocol, host: req.host }),
			});
			adapter.registerRoute({
				method: 'GET',
				path: '/kratosjs/api/framable',
				source: 'panel',
				handler: async (_req, reply) => reply.header('X-Frame-Options', 'SAMEORIGIN').json({ ok: true }),
			});
			adapter.registerRoute({
				method: 'POST',
				path: '/kratosjs/api/meta',
				source: 'panel',
				handler: async (_req, reply) => reply.json({ api: true }),
			});
			// Early refusals (413, 401) and a redirect carry the headers too
			adapter.registerRoute({
				method: 'POST',
				path: '/kratosjs/api/tiny',
				source: 'panel',
				bodyLimit: '1kb',
				handler: async (_req, reply) => reply.json({ ok: true }),
			});
			adapter.registerRoute({
				method: 'POST',
				path: '/kratosjs/api/signed-in',
				source: 'panel',
				bodyLimit: '1mb',
				requiresCredentials: true,
				handler: async (_req, reply) => reply.json({ ok: true }),
			});
			adapter.registerRoute({
				method: 'GET',
				path: '/kratosjs/api/go',
				source: 'panel',
				handler: async (_req, reply) => reply.redirect('/kratosjs/api/meta'),
			});

			const spa = new AdminSpaService(panel, {
				appRoot,
				mode: 'production',
				documentHeaders: resolveDocumentSecurityHeaders(undefined, { env: 'production', adminClient: true }),
			});
			await adapter.serveAdminSpa(spa);
			await adapter.listen(0);
			baseUrl = `http://127.0.0.1:${adapter.getPort()}`;
		});

		afterAll(async () => {
			await adapter.close();
			fs.rmSync(appRoot, { recursive: true, force: true });
		});

		it('ignores X-Forwarded-For when trustProxy is unset (the default)', async () => {
			const res = await fetch(`${baseUrl}/kratosjs/api/client-ip`, {
				headers: { 'X-Forwarded-For': '203.0.113.7' },
			});
			const { ip } = await res.json();
			expect(ip).not.toBe('203.0.113.7');
			expect(ip).toMatch(/127\.0\.0\.1|::1/);
		});

		it('ignores X-Forwarded-Proto and X-Forwarded-Host when trustProxy is unset', async () => {
			const res = await fetch(`${baseUrl}/kratosjs/api/client-ip`, {
				headers: { 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'evil.example' },
			});
			const { protocol, host } = await res.json();
			expect(protocol).toBe('http');
			expect(host).toMatch(/^127\.0\.0\.1:\d+$/);
		});

		it('sends the security headers on routes, the shell, assets, static files, errors and 404s (#20, #39)', async () => {
			const answers: Array<[string, Response]> = [
				['route', await fetch(`${baseUrl}/kratosjs/api/meta`)],
				['shell', await fetch(`${baseUrl}/some/client/route`)],
				['admin asset', await fetch(`${baseUrl}/assets/app.js`)],
				['static file', await fetch(`${baseUrl}/files/note.txt`)],
				['415', await fetch(`${baseUrl}/kratosjs/api/meta`, { method: 'POST', body: 'x' })],
				['HEAD route', await fetch(`${baseUrl}/kratosjs/api/meta`, { method: 'HEAD' })],
				['HEAD shell', await fetch(`${baseUrl}/some/client/route`, { method: 'HEAD' })],
				[
					'413',
					await fetch(`${baseUrl}/kratosjs/api/tiny`, {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({ a: 'x'.repeat(4096) }),
					}),
				],
				[
					'401 before the body',
					await fetch(`${baseUrl}/kratosjs/api/signed-in`, {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: '{}',
					}),
				],
				['redirect', await fetch(`${baseUrl}/kratosjs/api/go`, { redirect: 'manual' })],
			];
			if (ownsServer) {
				// The adapter's own 404 (no route, file or shell for a POST)
				answers.push(['404', await fetch(`${baseUrl}/kratosjs/api/nope`, { method: 'POST' })]);
				// An OPTIONS request (cors is off here: the adapter's own answer)
				answers.push(['OPTIONS', await fetch(`${baseUrl}/kratosjs/api/meta`, { method: 'OPTIONS' })]);
			}
			for (const [what, res] of answers) {
				await res.arrayBuffer();
				const headers = Object.fromEntries(
					['x-content-type-options', 'x-frame-options', 'referrer-policy', 'strict-transport-security'].map(
						name => [name, res.headers.get(name)],
					),
				);
				expect({ what, ...headers }).toEqual({
					what,
					'x-content-type-options': 'nosniff',
					'x-frame-options': 'DENY',
					'referrer-policy': 'same-origin',
					'strict-transport-security': 'max-age=15552000',
				});
				const csp = res.headers.get('content-security-policy');
				expect({ what, csp }).toEqual({ what, csp: what.endsWith('shell') ? SHELL_CSP : API_CSP });
			}
		});

		itOwned('sends the security headers on a server error outside the routes (an unreadable file)', async () => {
			// Root reads any file: the error this provokes does not happen there
			if (process.getuid?.() === 0) return;
			const locked = path.join(appRoot, 'locked.txt');
			fs.writeFileSync(locked, 'secret');
			fs.chmodSync(locked, 0);
			try {
				const res = await fetch(`${baseUrl}/files/locked.txt`);
				await res.arrayBuffer();
				expect(res.status).toBeGreaterThanOrEqual(400);
				expect(res.headers.get('x-content-type-options')).toBe('nosniff');
				expect(res.headers.get('x-frame-options')).toBe('DENY');
				expect(res.headers.get('content-security-policy')).toMatch(/^default-src 'none'/);
			} finally {
				fs.chmodSync(locked, 0o644);
				fs.rmSync(locked);
			}
		});

		it('lets a route set its own value for a security header', async () => {
			const res = await fetch(`${baseUrl}/kratosjs/api/framable`);
			expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN');
		});

		it('puts the shell settings in escaped JSON, with no inline executable script (#39)', async () => {
			const html = await (await fetch(`${baseUrl}/some/client/route`)).text();
			const scripts = [...html.matchAll(/<script\b([^>]*)>/g)].map(match => match[1]);
			for (const attributes of scripts) {
				expect(attributes).toMatch(/\bsrc=|type="application\/json"/);
			}
			const settings = /<script type="application\/json" id="kratos-settings">([^<]*)<\/script>/.exec(html);
			expect(settings).not.toBeNull();
			expect(JSON.parse(settings![1])).toEqual({
				apiBasePath: '/kratosjs/api',
				panelPath: '/',
				title: 'Suite </title><script>alert("x")</script> & Co',
				i18n: {},
			});
			expect(html).toContain(
				'<title>Suite &lt;/title&gt;&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; Co</title>',
			);
			expect(html).not.toContain('<script>alert');
		});

		it('sends no CORS headers when cors is false (the panel default)', async () => {
			const res = await fetch(`${baseUrl}/kratosjs/api/meta`, { headers: { Origin: 'https://evil.example' } });
			expect(res.status).toBe(200);
			expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
			expect(res.headers.get('Access-Control-Allow-Credentials')).toBeNull();
		});

		it('serves the transformed index.html as SPA fallback with the injected settings', async () => {
			const res = await fetch(`${baseUrl}/some/client/route`);
			expect(res.status).toBe(200);
			expect(res.headers.get('Content-Type')).toContain('text/html');
			const html = await res.text();
			expect(html).toContain('<script type="application/json" id="kratos-settings">');
			expect(html).toContain('"apiBasePath":"/kratosjs/api"');
		});

		it('serves built admin assets statically', async () => {
			const res = await fetch(`${baseUrl}/assets/app.js`);
			expect(res.status).toBe(200);
			expect(await res.text()).toContain('bundle');
		});

		it('caches hashed admin assets for good, precompressed, and never the shell (F4)', async () => {
			const hashed = await fetch(`${baseUrl}/assets/index-B1c2D3e4.js`, {
				headers: { 'Accept-Encoding': 'br' },
			});
			expect(hashed.status).toBe(200);
			expect(hashed.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
			expect(hashed.headers.get('content-encoding')).toBe('br');
			expect(hashed.headers.get('content-type')).toContain('javascript');
			expect(await hashed.text()).toBe('console.log("br")');

			const unhashed = await fetch(`${baseUrl}/assets/app.js`);
			await unhashed.arrayBuffer();
			expect(unhashed.headers.get('cache-control') ?? '').not.toContain('immutable');

			const shell = await fetch(`${baseUrl}/some/client/route`);
			await shell.text();
			expect(shell.headers.get('cache-control')).toBe('no-cache');
		});

		it('API routes win over the SPA fallback', async () => {
			const res = await fetch(`${baseUrl}/kratosjs/api/meta`);
			expect(res.headers.get('Content-Type')).toContain('application/json');
			expect(await res.json()).toEqual({ api: true });
		});

		it('does not SPA-fallback non-GET requests', async () => {
			const res = await fetch(`${baseUrl}/some/client/route`, { method: 'POST' });
			expect(res.status).toBe(404);
		});
	});

	describe(`HTTP adapter contract: ${config.name} — admin SPA scoped to /admin (production)`, () => {
		let adapter: KratosHttpAdapter;
		let baseUrl: string;
		let appRoot: string;

		beforeAll(async () => {
			appRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-http-spa-admin-'));
			const adminDist = path.join(appRoot, 'dist', 'admin');
			fs.mkdirSync(path.join(adminDist, 'assets'), { recursive: true });
			fs.writeFileSync(path.join(adminDist, 'index.html'), INDEX_HTML_TEMPLATE);
			fs.writeFileSync(path.join(adminDist, 'assets', 'app.js'), 'console.log("bundle");');

			adapter = config.createAdapter();
			// API stays at /kratosjs/api; the admin UI is scoped to /admin.
			const panel = createStubPanel('/kratosjs/api', '/admin');

			await adapter.init({
				panel,
				basePath: '/kratosjs/api',
				panelPath: '/admin',
				bodyLimit: '1mb',
				cors: { origin: true, credentials: true },
				server: { host: '127.0.0.1' }, // loopback: a wildcard bind can be shadowed on macOS
			});

			adapter.registerRoute({
				method: 'GET',
				path: '/kratosjs/api/meta',
				source: 'panel',
				handler: async (_req, reply) => reply.json({ api: true }),
			});

			const spa = new AdminSpaService(panel, { appRoot, mode: 'production', panelPath: '/admin' });
			await adapter.serveAdminSpa(spa);
			await adapter.listen(0);
			baseUrl = `http://127.0.0.1:${adapter.getPort()}`;
		});

		afterAll(async () => {
			await adapter.close();
			fs.rmSync(appRoot, { recursive: true, force: true });
		});

		it('serves the SPA shell under the panel path with the injected panel path global', async () => {
			const res = await fetch(`${baseUrl}/admin/some/client/route`);
			expect(res.status).toBe(200);
			expect(res.headers.get('Content-Type')).toContain('text/html');
			const html = await res.text();
			expect(html).toContain('"panelPath":"/admin"');
			expect(html).toContain('"apiBasePath":"/kratosjs/api"');
		});

		it('serves built admin assets under the panel path', async () => {
			const res = await fetch(`${baseUrl}/admin/assets/app.js`);
			expect(res.status).toBe(200);
			expect(await res.text()).toContain('bundle');
		});

		itOwned('does NOT serve the SPA outside the panel path (root is free)', async () => {
			const res = await fetch(`${baseUrl}/some/client/route`);
			expect(res.status).toBe(404);
		});

		it('API routes win and are reachable regardless of the panel path', async () => {
			const res = await fetch(`${baseUrl}/kratosjs/api/meta`);
			expect(res.headers.get('Content-Type')).toContain('application/json');
			expect(await res.json()).toEqual({ api: true });
		});

		it('does not SPA-fallback non-GET requests under the panel path', async () => {
			const res = await fetch(`${baseUrl}/admin/some/route`, { method: 'POST' });
			expect(res.status).toBe(404);
		});
	});

	describe(`HTTP adapter contract: ${config.name} — allowIps (#19)`, () => {
		let adapter: KratosHttpAdapter;
		let baseUrl: string;
		let appRoot: string;

		beforeAll(async () => {
			appRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-http-allow-'));
			const adminDist = path.join(appRoot, 'dist', 'admin');
			fs.mkdirSync(path.join(adminDist, 'assets'), { recursive: true });
			fs.writeFileSync(path.join(adminDist, 'index.html'), INDEX_HTML_TEMPLATE);
			fs.writeFileSync(path.join(adminDist, 'assets', 'app.js'), 'console.log("bundle");');
			fs.writeFileSync(path.join(appRoot, 'note.txt'), 'a file');

			adapter = config.createAdapter();
			// The suite's requests come from loopback: trusted, so X-Forwarded-For names the client
			const panel = createStubPanel('/kratosjs/api', '/admin', { trustProxy: 'loopback' });
			await adapter.init({
				panel,
				basePath: '/kratosjs/api',
				panelPath: '/admin',
				bodyLimit: '16kb',
				cors: { origin: true, credentials: true },
				trustProxy: 'loopback',
				securityHeaders: resolveSecurityHeaders(undefined, 'test'),
				clientAllowed: compileClientFilter(['203.0.113.0/24'], compileTrustProxy('loopback')),
				notFound: composeHandler([], async (_req, reply) => reply.status(404).json({ notFound: true })),
				customNotFound: true,
				server: { host: '127.0.0.1' }, // loopback: a wildcard bind can be shadowed on macOS
			});
			adapter.useStatic({ urlPath: '/files', directory: appRoot });
			adapter.registerRoute({
				method: 'GET',
				path: '/kratosjs/api/meta',
				source: 'panel',
				handler: async (_req, reply) => reply.json({ api: true }),
			});
			adapter.registerRoute({
				method: 'POST',
				path: '/kratosjs/api/echo',
				source: 'panel',
				handler: async (req, reply) => reply.json({ body: req.body ?? null }),
			});
			adapter.registerRoute({
				method: 'GET',
				path: '/kratosjs/api/items/:id',
				source: 'panel',
				handler: async (req, reply) => reply.json({ id: req.params.id }),
			});
			await adapter.serveAdminSpa(
				new AdminSpaService(panel, { appRoot, mode: 'production', panelPath: '/admin' }),
			);
			await adapter.listen(0);
			baseUrl = `http://127.0.0.1:${adapter.getPort()}`;
		});

		afterAll(async () => {
			await adapter.close();
			fs.rmSync(appRoot, { recursive: true, force: true });
		});

		const every = async (forwardedFor?: string): Promise<Array<[string, Response]>> => {
			const from: Record<string, string> = forwardedFor ? { 'X-Forwarded-For': forwardedFor } : {};
			const answers: Array<[string, Response]> = [
				['route', await fetch(`${baseUrl}/kratosjs/api/meta`, { headers: from })],
				[
					'route with a body',
					await fetch(`${baseUrl}/kratosjs/api/echo`, {
						method: 'POST',
						headers: { ...from, 'Content-Type': 'application/json' },
						body: '{"a":1}',
					}),
				],
				['static file', await fetch(`${baseUrl}/files/note.txt`, { headers: from })],
				['shell', await fetch(`${baseUrl}/admin/some/page`, { headers: from })],
				['admin asset', await fetch(`${baseUrl}/admin/assets/app.js`, { headers: from })],
			];
			if (ownsServer) {
				answers.push(['404', await fetch(`${baseUrl}/no/such/page`, { headers: from })]);
				answers.push([
					'preflight',
					await fetch(`${baseUrl}/kratosjs/api/echo`, {
						method: 'OPTIONS',
						headers: { ...from, Origin: 'http://localhost:5173', 'Access-Control-Request-Method': 'POST' },
					}),
				]);
			}
			return answers;
		};

		it('refuses every answer to a client outside allowIps with a 403 in the panel shape', async () => {
			for (const forwardedFor of [undefined, '198.51.100.9']) {
				for (const [what, res] of await every(forwardedFor)) {
					expect({ what, status: res.status }).toEqual({ what, status: 403 });
					expect({ what, code: (await res.json()).code }).toEqual({ what, code: 'ip_not_allowed' });
					expect(res.headers.get('x-content-type-options')).toBe('nosniff');
				}
			}
		});

		it('serves a client inside allowIps, resolved through the trusted proxies', async () => {
			const expected: Record<string, number> = {
				route: 200,
				'route with a body': 200,
				'static file': 200,
				shell: 200,
				'admin asset': 200,
				'404': 404,
				preflight: 204,
			};
			for (const [what, res] of await every('203.0.113.7')) {
				await res.arrayBuffer();
				expect({ what, status: res.status }).toEqual({ what, status: expected[what] });
			}
		});

		/** Addresses the framework refuses itself, before a route or a hook of ours runs. */
		const refusedByFramework = ['/kratosjs/api/items/%zz-marker', '/files/%zz-marker'];

		itOwned('answers a malformed address in the panel shape, with its headers, without repeating it', async () => {
			for (const address of refusedByFramework) {
				const res = await fetch(`${baseUrl}${address}`, { headers: { 'X-Forwarded-For': '203.0.113.7' } });
				const text = await res.text();
				expect({ address, status: res.status }).toEqual({ address, status: 400 });
				expect({ address, code: JSON.parse(text).code }).toEqual({ address, code: 'bad_address' });
				expect(text).not.toContain('marker');
				expect(res.headers.get('x-content-type-options')).toBe('nosniff');
				expect(res.headers.get('x-request-id')).toBeTruthy();
			}
		});

		itOwned('refuses a malformed address to a client outside allowIps as any other', async () => {
			for (const address of refusedByFramework) {
				const res = await fetch(`${baseUrl}${address}`);
				expect({ address, status: res.status }).toEqual({ address, status: 403 });
				expect((await res.json()).code).toBe('ip_not_allowed');
			}
		});

		it('cannot be passed by prepending an allowed address to X-Forwarded-For', async () => {
			const res = await fetch(`${baseUrl}/kratosjs/api/meta`, {
				headers: { 'X-Forwarded-For': '203.0.113.7, 198.51.100.9' },
			});
			expect(res.status).toBe(403);
		});
	});

	describe(`HTTP adapter contract: ${config.name} — a real panel`, () => {
		let panel: Panel;
		let baseUrl: string;
		let appRoot: string;

		beforeAll(async () => {
			appRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-http-panel-'));
			const adapter = config.createAdapter();
			panel = Panel.make('contract').httpAdapter(adapter).adminClient(false);
			panel.route('get', '/page', (_req, reply) => reply.html('<p>page</p>'));
			panel.route('get', '/data', (_req, reply) => reply.json({ ok: true }));
			panel.route('post', '/contact', { body: 'form' }, (req, reply) => reply.json({ body: req.body }));
			panel.route('post', '/json-only', (req, reply) => reply.json({ body: req.body ?? null }));
			panel.route(
				'get',
				'/embeddable',
				{
					securityHeaders: {
						frameOptions: 'SAMEORIGIN',
						contentSecurityPolicy: base => `${base}; upgrade-insecure-requests`,
					},
				},
				(_req, reply) => reply.html('<p>embeddable</p>'),
			);
			panel.route('get', '/view', (_req, reply) => reply.view('Home'));
			panel.route('get', '/static', (_req, reply) =>
				reply.view('Terms', { secret: 'server-only' }, { hydrate: false }),
			);
			await startWithFakeViews(panel, appRoot);
			baseUrl = `http://127.0.0.1:${adapter.getPort()}`;
		});

		afterAll(async () => {
			await panel.stop();
			fs.rmSync(appRoot, { recursive: true, force: true });
		});

		it('gives HTML answers the document policy and the rest the API policy, JSON no-store (#20)', async () => {
			const page = await fetch(`${baseUrl}/page`);
			expect(await page.text()).toBe('<p>page</p>');
			expect(page.headers.get('content-security-policy')).toBe(DOCUMENT_CSP);
			expect(page.headers.get('x-frame-options')).toBe('DENY');

			const data = await fetch(`${baseUrl}/data`);
			expect(await data.json()).toEqual({ ok: true });
			expect(data.headers.get('content-security-policy')).toBe(API_CSP);
			expect(data.headers.get('cache-control')).toBe('no-store');
			expect(data.headers.get('referrer-policy')).toBe('same-origin');
		});

		it('serves a page without client JavaScript, and never its props to the client router', async () => {
			const page = await fetch(`${baseUrl}/static`, { headers: { Accept: 'text/html' } });
			const html = await page.text();
			expect(page.status).toBe(200);
			expect(html).toContain('data-component="Terms"');
			expect(html).not.toContain('<script');
			expect(page.headers.getSetCookie()).toEqual([]);

			const visit = await fetch(`${baseUrl}/static?a=1`, { headers: { 'X-Kratos-View': 'true' } });
			expect(visit.status).toBe(409);
			expect(visit.headers.get('x-kratos-location')).toBe('/static?a=1');
			expect(visit.headers.get('cache-control')).toBe('no-store');
			expect(await visit.text()).not.toContain('server-only');
		});

		it("applies a route's own security headers (#20)", async () => {
			const res = await fetch(`${baseUrl}/embeddable`);
			await res.text();
			expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN');
			// frameOptions opens frame-ancestors too (browsers follow the CSP over X-Frame-Options)
			expect(res.headers.get('content-security-policy')).toBe(
				`${DOCUMENT_CSP.replace("frame-ancestors 'none'", "frame-ancestors 'self'")}; upgrade-insecure-requests`,
			);
		});

		it('reads a form route through the pipeline; the panel API and other routes are JSON-only (#13)', async () => {
			const form = { 'Content-Type': 'application/x-www-form-urlencoded' };
			const contact = await fetch(`${baseUrl}/contact`, {
				method: 'POST',
				headers: form,
				body: 'name=Ada&_csrf=t',
			});
			expect(await contact.json()).toEqual({ body: { name: 'Ada', _csrf: 't' } });

			for (const url of ['/json-only', '/kratosjs/api/global-search', '/kratosjs/api/users/list']) {
				const res = await fetch(`${baseUrl}${url}`, { method: 'POST', headers: form, body: 'a=1' });
				expect({ url, status: res.status }).toEqual({ url, status: 415 });
				expect((await res.json()).code).toBe('unsupported_media_type');
			}
		});

		it('sends views that carry the CSRF token with no-store and Vary: Cookie (#20)', async () => {
			const html = await fetch(`${baseUrl}/view`, { headers: { Accept: 'text/html' } });
			expect(await html.text()).toContain('data-component="Home"');
			expect(html.headers.get('cache-control')).toBe('no-store');
			expect(html.headers.get('vary')).toBe('X-Kratos-View, Cookie');
			expect(html.headers.get('content-security-policy')).toBe(DOCUMENT_CSP);

			const json = await fetch(`${baseUrl}/view`, { headers: { 'X-Kratos-View': 'true' } });
			expect((await json.json()).component).toBe('Home');
			expect(json.headers.get('cache-control')).toBe('no-store');
			expect(json.headers.get('vary')).toBe('X-Kratos-View, Cookie');
		});
	});

	runAuthContractSection(config.name, config.createAdapter, config.test);
	runJobsContractSection(config.name, config.createAdapter, config.test);

	describe(`HTTP adapter contract: ${config.name} — viewsOnly() (#35)`, () => {
		let panel: Panel;
		let baseUrl: string;

		beforeAll(async () => {
			const adapter = config.createAdapter();
			panel = Panel.make('site').httpAdapter(adapter).adminClient(false).viewsOnly();
			panel.route('get', '/hello', (_req, reply) => reply.html('<p>hello</p>'));
			panel.http({ host: '127.0.0.1' }); // loopback: a wildcard bind can be shadowed on macOS
			await panel.start(0);
			baseUrl = `http://127.0.0.1:${adapter.getPort()}`;
		});

		afterAll(async () => {
			await panel.stop();
		});

		it('registers the app routes only: no panel API (printRoutes)', async () => {
			// Only the signed private-media links stay (view pages may show them)
			expect(panel.getRegisteredRoutes()).toEqual([
				{ method: 'GET', path: '/hello' },
				{ method: 'GET', path: '/kratosjs/api/media/file/:bucket/:token' },
			]);
			expect(panel.printRoutes()).toBe('GET /hello (app)\nGET /kratosjs/api/media/file/:bucket/:token (panel)');
		});

		it('serves the app routes and 404s the panel API', async () => {
			const hello = await fetch(`${baseUrl}/hello`);
			expect(await hello.text()).toBe('<p>hello</p>');
			for (const [method, url] of [
				['GET', '/kratosjs/api/meta'],
				['POST', '/kratosjs/api/users/list'],
			]) {
				const res = await fetch(`${baseUrl}${url}`, {
					method,
					headers: { 'Content-Type': 'application/json' },
					...(method === 'POST' ? { body: '{}' } : {}),
				});
				await res.arrayBuffer();
				expect({ url, status: res.status }).toEqual({ url, status: 404 });
			}
		});
	});
}

/** The views fixture: renders `<main data-component>` from a plain template, without Vite. */
const VIEWS_TEMPLATE = '<html><head><!--kratos-head--></head><body><!--kratos-app--><!--kratos-page--></body></html>';

/**
 * Start `panel` with a view service whose SSR render is a stub, so `reply.view()` answers
 * end to end on any adapter without a views build or a Vite dev server.
 */
async function startWithFakeViews(panel: Panel, appRoot: string): Promise<void> {
	fs.writeFileSync(path.join(appRoot, 'views.html'), VIEWS_TEMPLATE);
	const internals = panel as unknown as { shouldActivateViews: () => boolean; _viewService?: ViewService };
	// The real views machinery stays off (it would scaffold the client into the cwd and start Vite)
	internals.shouldActivateViews = () => false;
	panel.http({ host: '127.0.0.1' }); // loopback: a wildcard bind can be shadowed on macOS
	await panel.start(0);
	const service = new ViewService(panel, panel.getResolvedViewsConfig(), { appRoot, mode: 'development' });
	service.bindDevServer({
		transformIndexHtml: async (_url: string, html: string) => html,
		ssrLoadModule: async () => ({
			render: (page: { component: string }) => ({
				html: `<main data-component="${page.component}"></main>`,
				headTags: '',
			}),
		}),
	} as never);
	internals._viewService = service;
}
