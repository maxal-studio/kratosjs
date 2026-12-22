import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Panel, S3MediaAdapter } from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';
import { AdminSpaService, transformAdminIndexHtml } from '../src/http/adminSpa';
import { classifyRequestBody, parseFormBody } from '../src/http/bodies';
import { compileClientFilter } from '../src/http/clientIp';
import { withRequestLifecycle } from '../src/http/lifecycle';
import { createReply } from '../src/http/reply';
import { buildKratosRequest } from '../src/http/request';
import { documentCsp, resolveDocumentSecurityHeaders, resolveSecurityHeaders } from '../src/http/securityHeaders';

// Theme D (5.0): the panel-level parts of #19 (allowIps), #20/#39 (security headers) and
// #35 (viewsOnly) that the shared HTTP contract suite does not reach.

describe('panel.http({ allowIps }) (#19)', () => {
	const adapters: InMemoryHttpAdapter[] = [];
	afterEach(async () => {
		await Promise.all(adapters.splice(0).map(adapter => adapter.close()));
	});

	const panelWith = (options: Parameters<Panel['http']>[0]) => {
		const adapter = new InMemoryHttpAdapter();
		adapters.push(adapter);
		const panel = Panel.make('site').httpAdapter(adapter).adminClient(false).http(options);
		panel.route('get', '/', (_req, reply) => reply.json({ ok: true }));
		return { panel, adapter };
	};

	it('refuses trustProxy: true (X-Forwarded-For would pick the address)', () => {
		expect(() => panelWith({ allowIps: ['10.0.0.0/8'], trustProxy: true })).toThrow(
			/allowIps.*trustProxy: true.*number of proxies/s,
		);
	});

	it('starts with a hop count or the proxies’ CIDRs, and checks the resolved client', async () => {
		for (const trustProxy of [1, ['loopback']]) {
			const { panel, adapter } = panelWith({ allowIps: ['203.0.113.0/24'], trustProxy });
			await panel.start(0);
			const url = `http://127.0.0.1:${adapter.getPort()}/`;
			expect((await fetch(url, { headers: { 'X-Forwarded-For': '203.0.113.9' } })).status).toBe(200);
			const refused = await fetch(url, { headers: { 'X-Forwarded-For': '198.51.100.1' } });
			expect(refused.status).toBe(403);
			expect(await refused.json()).toMatchObject({ code: 'ip_not_allowed' });
		}
	});

	it('serves the direct client when it is allowed and there is no proxy', async () => {
		const { panel, adapter } = panelWith({ allowIps: 'loopback' });
		await panel.start(0);
		expect((await fetch(`http://127.0.0.1:${adapter.getPort()}/`)).status).toBe(200);
	});

	it('refuses trustProxy: true already in http(), whichever comes first', () => {
		expect(() => Panel.make('x').http({ allowIps: '10.0.0.0/8', trustProxy: true })).toThrow(/allowIps/);
		expect(() => Panel.make('x').http({ trustProxy: true }).http({ allowIps: '10.0.0.0/8' })).toThrow(/allowIps/);
		expect(() => Panel.make('x').http({ allowIps: '10.0.0.0/8' }).http({ trustProxy: true })).toThrow(/allowIps/);
	});

	it('refuses a trustProxy list that trusts every address (/0), like trustProxy: true', () => {
		for (const trustProxy of ['0.0.0.0/0', ['10.0.0.0/8', '::/0']]) {
			expect(() => Panel.make('x').http({ allowIps: '10.0.0.0/8', trustProxy })).toThrow(/allowIps.*trustProxy/s);
			expect(() => Panel.make('x').http({ trustProxy }).http({ allowIps: '10.0.0.0/8' })).toThrow(/allowIps/);
		}
		expect(() => Panel.make('x').http({ allowIps: '10.0.0.0/8', trustProxy: '10.0.0.0/8' })).not.toThrow();
	});

	it('matches IPv4-mapped IPv6 clients and entries, and CIDR edges', () => {
		const filter = compileClientFilter(['203.0.113.0/24', '::ffff:198.51.100.0/120', '2001:db8::/32'], undefined);
		expect(filter('::ffff:203.0.113.255', {})).toBe(true);
		expect(filter('::ffff:cb00:7101', {})).toBe(true); // 203.0.113.1, hex form
		expect(filter('203.0.114.0', {})).toBe(false);
		expect(filter('198.51.100.7', {})).toBe(true);
		expect(filter('2001:db8:ffff::1', {})).toBe(true);
		expect(filter('2001:db9::1', {})).toBe(false);
		expect(filter(undefined, {})).toBe(false);
		expect(filter('not-an-ip', {})).toBe(false);
	});

	it("checks the client the adapters check, not the framework's req.ip (shared apps)", async () => {
		// A shared Express/Koa app may trust X-Forwarded-For itself (`trust proxy`): its req.ip
		// is then the client's pick. The panel's own check (e.g. its not-found page there) must
		// use the connecting address, as the adapters do.
		const panel = Panel.make('x').http({ allowIps: '203.0.113.0/24' });
		const handler = withRequestLifecycle(panel, async (_req, reply) => reply.json({ ok: true }));
		const answer = async (init: { ip?: string; remoteAddress?: string }) => {
			const reply = createReply({
				setStatus: () => undefined,
				setHeader: () => undefined,
				appendHeader: () => undefined,
				sendBody: () => undefined,
				raw: undefined,
			});
			const req = buildKratosRequest({
				method: 'GET',
				url: '/',
				protocol: 'http',
				headers: {},
				panel,
				raw: undefined,
				...init,
			});
			await handler(req, reply);
			return reply.statusCode;
		};
		expect(await answer({ ip: '203.0.113.9', remoteAddress: '198.51.100.1' })).toBe(403);
		expect(await answer({ ip: '198.51.100.1', remoteAddress: '203.0.113.9' })).toBe(200);
	});

	it('fails fast on an entry that is not an address or CIDR', () => {
		expect(() => Panel.make('x').http({ allowIps: ['10.0.0.0/99'] })).toThrow(/allowIps.*prefix/);
		expect(() => Panel.make('x').http({ allowIps: 'intranet' })).toThrow(/allowIps.*not an IP/);
	});
});

describe('document security headers (#20, #39)', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("adds the media adapters' origins to img-src", () => {
		const panel = Panel.make('admin').mediaAdapters([
			new S3MediaAdapter({
				name: 's3',
				bucket: 'photos',
				region: 'eu-west-1',
				accessKeyId: 'x',
				secretAccessKey: 'y',
				publicUrl: 'https://cdn.example.com/media',
			} as never),
		]);
		const csp = panel.getSecurityHeaderSet().document['Content-Security-Policy'];
		expect(csp).toContain(
			"img-src 'self' data: blob: https://cdn.example.com https://photos.s3.eu-west-1.amazonaws.com;",
		);
	});

	it('lets Vite’s inline scripts and HMR websocket through only with NODE_ENV=development', () => {
		expect(resolveDocumentSecurityHeaders(undefined, { env: 'development' })['Content-Security-Policy']).toBe(
			documentCsp({ development: true }),
		);
		expect(documentCsp({ development: true })).toContain("script-src 'self' 'unsafe-inline'");
		expect(documentCsp({ development: true })).toContain("connect-src 'self' ws: wss:");
		expect(documentCsp()).toContain("script-src 'self';");
	});

	it("lets Vite's blob: ping worker run in development (worker-src), never in production", () => {
		expect(documentCsp({ development: true })).toContain("worker-src 'self' blob:");
		expect(documentCsp()).not.toContain('worker-src');
	});

	// 5.1.2: `npm run dev` (tsx watch, NODE_ENV unset) ran the Vite dev server but sent the
	// strict policy, so the HMR websocket and the React refresh preamble were refused and an
	// admin entry with its own components rendered a blank page.
	describe('follows the Vite dev server, not NODE_ENV=development', () => {
		const adapters: InMemoryHttpAdapter[] = [];
		afterEach(async () => {
			await Promise.all(adapters.splice(0).map(adapter => adapter.close()));
			vi.restoreAllMocks();
		});

		const stubDevServer = () =>
			vi.spyOn(AdminSpaService.prototype, 'createDevServer').mockResolvedValue({
				middlewares: (_req, _res, next) => next(),
				renderIndexHtml: async () => '<html>dev shell</html>',
				ssrLoadModule: async () => ({}),
				transformIndexHtml: async (_url, html) => html,
				ssrFixStacktrace: () => undefined,
				close: async () => undefined,
			});

		const startPanel = async (configure: (panel: Panel) => Panel = panel => panel) => {
			const adapter = new InMemoryHttpAdapter();
			adapters.push(adapter);
			const panel = configure(Panel.make('admin').httpAdapter(adapter));
			panel.route('get', '/page', (_req, reply) => reply.html('<p>page</p>'));
			await panel.start(0);
			const base = `http://127.0.0.1:${adapter.getPort()}`;
			const csp = async (url: string) => (await fetch(`${base}${url}`)).headers.get('content-security-policy');
			return { shell: await csp('/'), page: await csp('/page'), api: await csp('/kratosjs/api/nope') };
		};

		it('relaxes the admin shell and HTML pages while the dev server serves (NODE_ENV unset)', async () => {
			vi.stubEnv('NODE_ENV', undefined);
			const devServer = stubDevServer();
			const { shell, page } = await startPanel();
			expect(devServer).toHaveBeenCalled();
			for (const csp of [shell, page]) {
				expect(csp).toContain("script-src 'self' 'unsafe-inline'");
				expect(csp).toContain("connect-src 'self' ws: wss:");
				expect(csp).toContain("worker-src 'self' blob:");
			}
			expect(shell).toContain("'unsafe-eval'");
		});

		it('stays strict with no dev server (admin client off, no views) outside production', async () => {
			vi.stubEnv('NODE_ENV', 'test');
			const devServer = stubDevServer();
			const { page } = await startPanel(panel => panel.adminClient(false));
			expect(devServer).not.toHaveBeenCalled();
			expect(page).toBe(documentCsp());
		});

		it('stays strict in production', async () => {
			vi.stubEnv('NODE_ENV', 'production');
			const devServer = stubDevServer();
			const { page, api } = await startPanel(panel => panel.adminClient(false).auth(false));
			expect(devServer).not.toHaveBeenCalled();
			expect(page).toBe(documentCsp());
			expect(api).toBe("default-src 'none'; frame-ancestors 'none'");
		});
	});

	it("allows 'unsafe-eval' on the admin shell only (serialized resource functions)", () => {
		const set = Panel.make('admin').getSecurityHeaderSet();
		expect(set.admin['Content-Security-Policy']).toContain("script-src 'self' 'unsafe-eval';");
		expect(set.document['Content-Security-Policy']).toContain("script-src 'self';");
		expect(set.api['Content-Security-Policy']).toBe("default-src 'none'; frame-ancestors 'none'");
	});

	it('changes the document policy with adminCsp(base), and follows frameOptions', () => {
		const headers = resolveDocumentSecurityHeaders(
			{ frameOptions: 'SAMEORIGIN', adminCsp: base => `${base}; report-uri /csp` },
			{ env: 'production' },
		);
		expect(headers['Content-Security-Policy']).toContain("frame-ancestors 'self'");
		expect(headers['Content-Security-Policy']).toMatch(/; report-uri \/csp$/);
		expect(resolveDocumentSecurityHeaders({ adminCsp: () => false })).toEqual({});
		// frameOptions: false (framing allowed): no frame-ancestors either
		const unframed = resolveDocumentSecurityHeaders({ frameOptions: false }, { env: 'production' });
		expect(unframed['Content-Security-Policy']).not.toContain('frame-ancestors');
		expect(resolveSecurityHeaders({ frameOptions: false })['Content-Security-Policy']).toBe("default-src 'none'");
		expect(resolveDocumentSecurityHeaders(false)).toEqual({});
	});

	it('writes a title or a catalog value with $ patterns as is (no String.replace specials)', () => {
		// `$'`, `$&` and `` $` `` in a replacement string insert parts of the document
		const panel = Panel.make('admin').title("Shop $' $& $` $$");
		const template =
			'<head><!-- KRATOS_PANEL_TITLE --></head><body><!-- KRATOS_PANEL_SETTINGS --><p>tail</p></body>';
		const html = transformAdminIndexHtml(panel, template);
		expect(html).toContain('<title>Shop $&#39; $&amp; $` $$</title></head>');
		expect(html.match(/<p>tail<\/p>/g)).toHaveLength(1);
		const settings = /<script type="application\/json" id="kratos-settings">([^<]*)<\/script>/.exec(html);
		expect(JSON.parse(settings![1]).apiBasePath).toBe('/kratosjs/api');
	});

	it("lets media adapters' videos and audio play (media-src), blob: previews too", () => {
		const panel = Panel.make('admin').mediaAdapters([
			new S3MediaAdapter({
				name: 's3',
				bucket: 'clips',
				region: 'eu-west-1',
				accessKeyId: 'x',
				secretAccessKey: 'y',
			} as never),
		]);
		for (const set of ['document', 'admin'] as const) {
			const csp = panel.getSecurityHeaderSet()[set]['Content-Security-Policy'];
			expect(csp).toContain("media-src 'self' data: blob: https://clips.s3.eu-west-1.amazonaws.com;");
		}
	});

	it('escapes the favicon path in the shell', () => {
		const panel = Panel.make('admin').favicon('/x.svg" onload="alert(1)');
		const html = transformAdminIndexHtml(panel, '<head><!-- KRATOS_PANEL_FAVICON --></head>');
		expect(html).toContain('href="/x.svg&quot; onload=&quot;alert(1)"');
	});
});

describe('bodies (#13)', () => {
	it('classifies a body by its media type and the route', () => {
		const headers = (type?: string, length = '3') => ({
			'content-length': length,
			...(type ? { 'content-type': type } : {}),
		});
		expect(classifyRequestBody('POST', headers('application/json; charset=utf-8'))).toBe('json');
		expect(classifyRequestBody('POST', headers('Application/JSON'))).toBe('json');
		expect(classifyRequestBody('POST', headers('application/x-www-form-urlencoded'))).toBe('unsupported');
		expect(classifyRequestBody('POST', headers('application/x-www-form-urlencoded'), 'form')).toBe('form');
		expect(classifyRequestBody('POST', headers('text/plain'), 'form')).toBe('unsupported');
		expect(classifyRequestBody('POST', headers(undefined))).toBe('unsupported');
		expect(classifyRequestBody('POST', headers('text/plain', '0'))).toBe('none');
		expect(classifyRequestBody('GET', headers('text/plain'))).toBe('none');
		expect(classifyRequestBody('PATCH', { 'transfer-encoding': 'chunked', 'content-type': 'text/xml' })).toBe(
			'unsupported',
		);
	});

	it('parses forms flat and prototype-safe', () => {
		const body = parseFormBody('__proto__[x]=1&__proto__=2&a=1&a=2&b+c=d%20e');
		expect(body).toEqual({ '__proto__[x]': '1', a: '1', 'b c': 'd e' });
		expect(Object.getPrototypeOf(body)).toBe(Object.prototype);
		expect(({} as any).x).toBeUndefined();
	});
});

describe("theme C's form block submit route takes theme D's rules (#13, #35)", () => {
	it('is JSON-only (415 before auth or the body) and not served by viewsOnly()', async () => {
		const adapter = new InMemoryHttpAdapter();
		const panel = Panel.make('admin').httpAdapter(adapter).adminClient(false);
		await panel.start(0);
		try {
			const submit = `${panel.getBasePath()}/pages/:page/blocks/:block/submit`;
			expect(panel.printRoutes()).toContain(`POST ${submit} (panel)`);
			const res = await fetch(
				`http://127.0.0.1:${adapter.getPort()}${panel.getBasePath()}/pages/p/blocks/b/submit`,
				{
					method: 'POST',
					headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
					body: 'email=a%40example.com',
				},
			);
			expect(res.status).toBe(415);
			expect(await res.json()).toMatchObject({ code: 'unsupported_media_type' });
		} finally {
			await panel.stop();
		}
		const site = Panel.make('web').httpAdapter(new InMemoryHttpAdapter()).viewsOnly();
		expect(site.printRoutes()).not.toContain('/blocks/');
	});
});

describe('viewsOnly() (#35)', () => {
	const cwd = process.cwd();
	let appRoot: string | undefined;
	afterEach(() => {
		process.chdir(cwd);
		vi.unstubAllEnvs();
		if (appRoot) fs.rmSync(appRoot, { recursive: true, force: true });
		appRoot = undefined;
	});

	it('serves no admin client, catch-all or bundled /assets even with the admin client built', async () => {
		appRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-views-only-'));
		fs.mkdirSync(path.join(appRoot, 'dist', 'admin'), { recursive: true });
		fs.writeFileSync(path.join(appRoot, 'dist', 'admin', 'index.html'), '<html>admin shell</html>');
		process.chdir(appRoot);
		vi.stubEnv('NODE_ENV', 'production');

		const build = async (viewsOnly: boolean) => {
			const adapter = new InMemoryHttpAdapter();
			const panel = Panel.make('web').httpAdapter(adapter);
			if (viewsOnly) panel.viewsOnly();
			else panel.auth(false); // 5.0: production refuses an admin API without auth
			panel.route('get', '/', (_req, reply) => reply.html('<p>home</p>'));
			await panel.start(0);
			const base = `http://127.0.0.1:${adapter.getPort()}`;
			const statuses = {
				home: (await fetch(`${base}/`)).status,
				clientRoute: (await fetch(`${base}/users/1`)).status,
				branding: (await fetch(`${base}/assets/icon.png`)).status,
				api: (await fetch(`${base}/kratosjs/api/meta`)).status,
			};
			await panel.stop();
			return { statuses, routes: panel.printRoutes() };
		};

		// The same app without viewsOnly() serves the admin client and its API
		const admin = await build(false);
		expect(admin.statuses).toEqual({ home: 200, clientRoute: 200, branding: 200, api: 200 });

		const site = await build(true);
		expect(site.statuses).toEqual({ home: 200, clientRoute: 404, branding: 404, api: 404 });
		expect(site.routes).toBe('GET / (app)\nGET /kratosjs/api/media/file/:bucket/:token (panel)');
	});
});
