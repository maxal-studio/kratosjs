import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import type { Panel } from '../../Panel';
import type { KratosHttpAdapter } from '../KratosHttpAdapter';
import type { KratosHandler, KratosMiddleware, KratosRequest } from '../types';
import { composeHandler } from '../pipeline';
import { AdminSpaService } from '../adminSpa';
import { ValidationError } from '../../resource/types';
import { ConflictError, ForbiddenError, HttpError, NotFoundError } from '../HttpError';
import { buildErrorResponse, defaultErrorBody, type ErrorFormatter } from '../errorFormat';
import { compileTrustProxy, type TrustProxy } from '../clientIp';
import { resolveSecurityHeaders } from '../securityHeaders';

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
}

/**
 * Minimal Panel stand-in for adapter-level contract tests.
 * Only the surface the HTTP layer itself touches is implemented.
 */
export function createStubPanel(
	basePath = '/kratosjs/api',
	panelPath = '/',
	options: { trustProxy?: TrustProxy; formatError?: ErrorFormatter } = {},
): Panel {
	const trustProxyFn = options.trustProxy === undefined ? undefined : compileTrustProxy(options.trustProxy);
	return {
		getRequestIdHeader: () => 'x-request-id',
		errorResponse: (error: unknown, req?: KratosRequest) =>
			buildErrorResponse(error, { formatter: options.formatError, req }),
		getTrustProxyFn: () => trustProxyFn,
		getBasePath: () => basePath,
		getPanelPath: () => panelPath,
		getTitle: () => 'Contract Suite',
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
			adapter.registerRoute({
				method: 'POST',
				path: '/limits/tiny',
				source: 'app',
				bodyLimit: '1kb',
				handler: bodySize,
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

		it('answers unmatched requests with the panel not-found handler, after static files', async () => {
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

			// Trusted mounts are unchanged
			const trusted = await fetch(`${baseUrl}/assets/hello.txt`);
			expect(trusted.headers.get('content-security-policy')).toBeNull();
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
				{ cookie: 'kratosjs_access_token=abc' },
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

		it('applies the server settings (host, keep-alive timeout) to the server it creates', async () => {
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

		it('returns CORS headers reflecting the origin with credentials', async () => {
			const res = await fetch(`${baseUrl}/echo/greet`, {
				headers: { Origin: 'http://localhost:5173' },
			});
			expect(res.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:5173');
			expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true');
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
			const panel = createStubPanel();

			await adapter.init({
				panel,
				basePath: '/kratosjs/api',
				panelPath: '/',
				bodyLimit: '1mb',
				cors: false,
				securityHeaders: resolveSecurityHeaders(undefined, 'production'),
			});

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
				handler: async (_req, reply) => reply.header('X-Frame-Options', 'DENY').json({ ok: true }),
			});

			const spa = new AdminSpaService(panel, { appRoot, mode: 'production' });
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

		it('sends the security headers on routes, the admin client, assets and 404s', async () => {
			for (const url of ['/kratosjs/api/meta', '/some/client/route', '/assets/app.js', '/kratosjs/api/nope']) {
				const res = await fetch(`${baseUrl}${url}`);
				expect(res.headers.get('x-content-type-options')).toBe('nosniff');
				expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN');
				expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
				expect(res.headers.get('strict-transport-security')).toBe('max-age=15552000');
			}
		});

		it('lets a route set its own value for a security header', async () => {
			const res = await fetch(`${baseUrl}/kratosjs/api/framable`);
			expect(res.headers.get('x-frame-options')).toBe('DENY');
		});

		it('sends no CORS headers when cors is false (the panel default)', async () => {
			const res = await fetch(`${baseUrl}/kratosjs/api/meta`, { headers: { Origin: 'https://evil.example' } });
			expect(res.status).toBe(200);
			expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
			expect(res.headers.get('Access-Control-Allow-Credentials')).toBeNull();
		});

		it('serves the transformed index.html as SPA fallback with injected globals', async () => {
			const res = await fetch(`${baseUrl}/some/client/route`);
			expect(res.status).toBe(200);
			expect(res.headers.get('Content-Type')).toContain('text/html');
			const html = await res.text();
			expect(html).toContain("window.__KRATOS_API_BASE_PATH__ = '/kratosjs/api'");
			expect(html).toContain("window.__KRATOS_PANEL_PATH__ = '/'");
			expect(html).toContain('window.__KRATOS_I18N__ =');
			expect(html).toContain('<title>Contract Suite</title>');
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
			expect(html).toContain("window.__KRATOS_PANEL_PATH__ = '/admin'");
			expect(html).toContain("window.__KRATOS_API_BASE_PATH__ = '/kratosjs/api'");
		});

		it('serves built admin assets under the panel path', async () => {
			const res = await fetch(`${baseUrl}/admin/assets/app.js`);
			expect(res.status).toBe(200);
			expect(await res.text()).toContain('bundle');
		});

		it('does NOT serve the SPA outside the panel path (root is free)', async () => {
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
}
