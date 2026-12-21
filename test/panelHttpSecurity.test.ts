import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Panel, S3MediaAdapter } from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';
import { transformAdminIndexHtml } from '../src/http/adminSpa';
import { classifyRequestBody, parseFormBody } from '../src/http/bodies';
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
