import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ViteDevServer } from 'vite';
import { adminRoute, ForbiddenError, NotFoundError, requireAuth, sessionGuard, viewAuth } from '../src';
import { collectSsrCss } from '../src/http/devCss';
import { createTestClient, InMemoryHttpAdapter, MemoryAuthStore, memoryUsers } from '../src/http/testing';
import { Panel } from '../src';
import { ViewService, type ViewRenderFn } from '../src/views/ViewService';
import { withoutClientScripts } from '../src/views/staticPage';
import type { ViewPage } from '../src/views/protocol';
import { ALICE, SECRET } from './authPanel';
import { asBrowser, asView } from './viewTestPanel';

// Views without client JavaScript: reply.view(name, props, { hydrate: false })

const SHELL =
	'<html><head><!--kratos-head-->' +
	'<script type="module" crossorigin src="/views/assets/entry.js"></script>' +
	'<link rel="modulepreload" crossorigin href="/views/assets/vendor.js">' +
	'<link rel="stylesheet" crossorigin href="/views/assets/entry.css">' +
	'</head><body><div id="root"><!--kratos-app--></div><!--kratos-page--></body></html>';

/** Prints the page as a form with its token, so the tests can post it. */
const render: ViewRenderFn = (page: ViewPage, options) => ({
	html:
		`<main data-component="${page.component}" data-static="${options?.static === true}">` +
		`${JSON.stringify(page.props.message ?? '')}|${JSON.stringify(page.props.errors ?? null)}` +
		(page.component === 'Form'
			? `<form method="post"><input name="_csrf" value="${String(page.props.csrfToken)}"></form>`
			: '') +
		'</main>',
	headTags: '<title>t</title>',
});

describe('views without client JavaScript', () => {
	let panel: Panel;
	let base: string;
	const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-static-'));
	/** What the onResponse hook was told: `[path, status, error code]` */
	const answered: unknown[][] = [];
	let handled = 0;
	const collectCss = vi.fn(async (entries: string[]) => entries.map(entry => `${entry}.css`));

	beforeAll(async () => {
		fs.writeFileSync(path.join(appRoot, 'views.html'), SHELL);
		fs.mkdirSync(path.join(appRoot, 'src/views/pages'), { recursive: true });
		for (const file of ['entry-client.tsx', 'pages/Terms.tsx']) {
			fs.writeFileSync(path.join(appRoot, 'src/views', file), '');
		}
		const adapter = new InMemoryHttpAdapter();
		panel = Panel.make('site').httpAdapter(adapter).adminClient(false);
		panel.auth({
			secret: SECRET,
			users: { admins: memoryUsers([ALICE]) },
			guards: { admin: sessionGuard({ users: 'admins' }) },
			store: new MemoryAuthStore(),
		});
		panel.views({ version: 'v2' });
		// Asynchronous on purpose: a refusal must stop the request before its page is ready
		panel.errorView(async (_req, reply, info) => {
			await new Promise(resolve => setTimeout(resolve, 5));
			await reply.view('Failed', { message: info.message }, { hydrate: false, status: info.status });
		});
		panel.notFound((_req, reply) => reply.view('Missing', {}, { hydrate: false }));
		panel.onResponse((req, _reply, info) => {
			answered.push([req.path, info.statusCode, (info.error as { code?: string } | undefined)?.code]);
		});
		for (const [url, guard] of [
			['/save-view', viewAuth(panel)],
			['/save-required', requireAuth(panel)],
			['/save-admin', adminRoute(panel)],
		] as const) {
			panel.route('post', url, guard, (_req, reply) => {
				handled++;
				reply.json({ ok: true });
			});
		}
		panel.route('post', '/gone', () => {
			throw new NotFoundError('No such thing');
		});
		panel.route('get', '/cached-fails', (_req, reply) => {
			reply.header('Cache-Control', 'public, max-age=300');
			throw new ForbiddenError('Not allowed here');
		});
		panel.route('get', '/cached-app', (_req, reply) =>
			reply.header('Cache-Control', 'public, max-age=300').view('App'),
		);
		const secret = { message: 'server-only-value' };
		panel.route('get', '/terms', (_req, reply) => reply.view('Terms', secret, { hydrate: false }));
		panel.route('get', '/cached', (_req, reply) =>
			reply.header('Cache-Control', 'public, max-age=300').view('Terms', {}, { hydrate: false }),
		);
		panel.route('get', '/contact', (_req, reply) => reply.view('Form', {}, { hydrate: false, csrf: true }));
		panel.route('get', '/forgot', (_req, reply) => reply.view('Form', {}, { hydrate: false }));
		panel.route('get', '/account', viewAuth(panel), (_req, reply) => reply.view('Form', {}, { hydrate: false }));
		panel.route('post', '/contact', { body: 'form' }, (req, reply) => {
			if (!(req.body as { email?: string }).email) return reply.back({ errors: { email: 'Required' } });
			reply.redirect('/terms', 303);
		});
		panel.route('post', '/thanks', (_req, reply) => reply.view('Thanks', secret, { hydrate: false }));
		panel.route('post', '/fails', () => {
			throw new ForbiddenError('Not allowed here');
		});
		panel.route('get', '/fails', () => {
			throw new ForbiddenError('Not allowed here');
		});
		panel.route('get', '/app', (_req, reply) => reply.view('App', secret));
		(panel as unknown as { shouldActivateViews: () => boolean }).shouldActivateViews = () => false;
		await panel.start(0);
		const service = new ViewService(panel, panel.getResolvedViewsConfig(), { appRoot, mode: 'development' });
		service.bindDevServer({
			transformIndexHtml: async (_url: string, html: string) =>
				html.replace('<head>', '<head><script type="module" src="/@vite/client"></script>'),
			ssrLoadModule: async () => ({ render }),
			collectCss,
		} as never);
		(panel as unknown as { _viewService: ViewService })._viewService = service;
		base = `http://127.0.0.1:${adapter.getPort()}`;
	});

	afterAll(async () => {
		await panel.stop();
		fs.rmSync(appRoot, { recursive: true, force: true });
	});

	it('sends HTML and stylesheets only: no script, preload, page data or cookie', async () => {
		const res = await fetch(`${base}/terms`, { headers: asBrowser });
		const html = await res.text();
		expect(res.status).toBe(200);
		expect(html).toContain('data-component="Terms" data-static="true"');
		expect(html).toContain('<title>t</title>');
		expect(html).not.toContain('<script');
		expect(html).not.toContain('modulepreload');
		expect(html).not.toContain('kratos-page');
		expect(res.headers.getSetCookie()).toEqual([]);
		// The shell's stylesheet stays; the client entry's and the page's own are linked
		expect(html).toContain('href="/views/assets/entry.css"');
		expect(html).toContain('<link rel="stylesheet" href="/src/views/entry-client.tsx.css">');
		expect(html).toContain('<link rel="stylesheet" href="/src/views/pages/Terms.tsx.css">');
	});

	it('leaves hydrated pages as they were', async () => {
		const res = await fetch(`${base}/app`, { headers: asBrowser });
		const html = await res.text();
		expect(html).toContain('data-static="false"');
		expect(html).toContain('src="/views/assets/entry.js"');
		expect(html).toContain('__KRATOS_VIEW_PAGE__');
		expect(html).toContain('server-only-value');
		expect(res.headers.getSetCookie().join()).toContain('kratos_flow');
	});

	it('never answers its props to the client router: 409 with the address, no-store', async () => {
		for (const route of ['/terms?x=1', '/cached']) {
			const res = await fetch(`${base}${route}`, { headers: asView });
			expect(res.status).toBe(409);
			expect(res.headers.get('x-kratos-location')).toBe(route);
			expect(res.headers.get('cache-control')).toBe('no-store');
			expect(await res.text()).not.toContain('server-only-value');
		}
	});

	it('sends a client-router write back to the page it came from', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const res = await fetch(`${base}/thanks`, {
			method: 'POST',
			headers: { ...asView, 'Content-Type': 'application/json', Referer: `${base}/app?step=2` },
			body: '{}',
		});
		expect(res.status).toBe(409);
		expect(res.headers.get('x-kratos-location')).toBe('/app?step=2');
		expect(await res.text()).not.toContain('server-only-value');
		expect(warn.mock.calls.flat().join(' ')).toContain('Redirect after the write');
		warn.mockRestore();
	});

	it('answers a failed client-router write with its error, not as if it had worked', async () => {
		const post = await fetch(`${base}/fails`, {
			method: 'POST',
			headers: { ...asView, 'Content-Type': 'application/json' },
			body: '{}',
		});
		expect(post.status).toBe(403);
		expect(await post.json()).toMatchObject({ message: 'Not allowed here' });
		// A failed visit loads as a document, which shows the error page
		const get = await fetch(`${base}/fails`, { headers: asView });
		expect(get.status).toBe(409);
		const page = await fetch(`${base}/fails`, { headers: asBrowser });
		expect(page.status).toBe(403);
		expect(await page.text()).toContain('data-component="Failed" data-static="true"');
	});

	it('answers a client-router write that ends in a static not-found page', async () => {
		const json = { ...asView, 'Content-Type': 'application/json' };
		for (const [url, message] of [
			['/gone', 'No such thing'],
			['/no-such-route', 'Cannot POST /no-such-route'],
		]) {
			const res = await fetch(`${base}${url}`, {
				method: 'POST',
				headers: json,
				body: '{}',
				signal: AbortSignal.timeout(3000),
			});
			expect(res.status).toBe(404);
			expect(await res.json()).toMatchObject({ message });
		}
		const page = await fetch(`${base}/no-such-route`, { headers: asBrowser });
		expect(page.status).toBe(404);
		expect(await page.text()).toContain('data-component="Missing"');
	});

	it('stops a signed-in write without the token, whatever the error page takes', async () => {
		const client = createTestClient(panel);
		await client.login({ email: ALICE.email, password: 'alice-password' });
		const cookie = `kratos_admin_session=${client.cookie('kratos_admin_session')}`;
		const post = (url: string, headers: Record<string, string>) =>
			fetch(`${base}${url}`, {
				method: 'POST',
				headers: { ...headers, Origin: base, Cookie: cookie, 'Content-Type': 'application/json' },
				body: '{}',
			});
		answered.length = 0;
		for (const url of ['/save-view', '/save-required']) {
			const res = await post(url, asBrowser);
			expect(res.status).toBe(419);
			expect(res.headers.get('cache-control')).toBe('no-store');
			expect(await res.text()).toContain('data-component="Failed"');
		}
		// The audit hook still learns why
		expect(answered).toEqual([
			['/save-view', 419, 'csrf_mismatch'],
			['/save-required', 419, 'csrf_mismatch'],
		]);
		// The client router and the panel's own API keep their JSON
		for (const [url, headers] of [
			['/save-view', asView],
			[`${panel.getBasePath()}/save-admin`, asBrowser],
		] as const) {
			const res = await post(url, headers);
			expect(res.status).toBe(419);
			expect(await res.json()).toMatchObject({ code: 'csrf_mismatch' });
		}
		await new Promise(resolve => setTimeout(resolve, 20));
		expect(handled).toBe(0);
	});

	it('keeps errors, a dead session and a version change out of shared caches', async () => {
		const failed = await fetch(`${base}/cached-fails`, { headers: asBrowser });
		expect(failed.status).toBe(403);
		expect(failed.headers.get('cache-control')).toBe('no-store');

		const dead = await fetch(`${base}/cached`, {
			headers: { ...asBrowser, Cookie: `kratos_admin_session=${'A'.repeat(43)}` },
		});
		expect(dead.headers.getSetCookie().join()).toContain('kratos_admin_session=;');
		expect(dead.headers.get('cache-control')).toBe('no-store');

		const stale = await fetch(`${base}/cached-app`, { headers: { ...asView, 'X-Kratos-View-Version': 'v1' } });
		expect(stale.status).toBe(409);
		expect(stale.headers.get('cache-control')).toBe('no-store');
	});

	it('lets a route cache an anonymous page, never one with something of the visitor in it', async () => {
		const anonymous = await fetch(`${base}/cached`, { headers: asBrowser });
		expect(anonymous.headers.get('cache-control')).toBe('public, max-age=300');
		const flashed = await fetch(`${base}/cached`, {
			headers: { ...asBrowser, Cookie: 'kratosjs_view_flash=e30' },
		});
		expect(flashed.headers.get('cache-control')).toBe('no-store');

		const client = createTestClient(panel);
		await client.login({ email: ALICE.email, password: 'alice-password' });
		const signedIn = await client.get('/cached', { root: true, headers: asBrowser });
		expect(signedIn.headers.get('cache-control')).toBe('no-store');
	});

	it('gives an anonymous form a token with csrf: true, and warns about one without', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const withToken = await fetch(`${base}/contact`, { headers: asBrowser });
		expect(withToken.headers.getSetCookie().join()).toContain('kratos_flow');
		expect(withToken.headers.get('cache-control')).toBe('no-store');
		expect(warn).not.toHaveBeenCalled();

		const without = await fetch(`${base}/forgot`, { headers: asBrowser });
		expect(without.headers.getSetCookie()).toEqual([]);
		expect(await without.text()).toContain('value="null"');
		expect(warn.mock.calls.flat().join(' ')).toContain('csrf: true');
		await (await fetch(`${base}/forgot`, { headers: asBrowser })).text();
		expect(warn).toHaveBeenCalledTimes(1);
		warn.mockRestore();
	});

	it("gives a signed-in visitor's page the session's token without being asked", async () => {
		const client = createTestClient(panel);
		await client.login({ email: ALICE.email, password: 'alice-password' });
		const page = await client.get<string>('/account', { root: true, headers: asBrowser });
		expect(String(page.body)).toMatch(/name="_csrf" value="[\w-]{20,}"/);
	});

	it('round-trips a plain form: refused with an error page, errors by back(), then the redirect', async () => {
		const first = await fetch(`${base}/contact`, { headers: asBrowser });
		const cookie = first.headers.getSetCookie()[0].split(';')[0];
		const token = (await first.text()).match(/name="_csrf" value="([^"]+)"/)![1];
		const post = (fields: Record<string, string>, cookies = cookie) =>
			fetch(`${base}/contact`, {
				method: 'POST',
				redirect: 'manual',
				headers: { ...asBrowser, Origin: base, Referer: `${base}/contact`, Cookie: cookies },
				body: new URLSearchParams(fields),
			});

		// Expired or missing token: the app's page with 419, not JSON
		const refused = await post({ email: 'a@example.com' });
		expect(refused.status).toBe(419);
		expect(refused.headers.get('content-type')).toContain('text/html');
		expect(await refused.text()).toContain('data-component="Failed"');

		const invalid = await post({ _csrf: token });
		expect(invalid.status).toBe(303);
		expect(invalid.headers.get('location')).toBe('/contact');
		const flash = invalid.headers.getSetCookie()[0].split(';')[0];
		// The client router must not use up the errors: the document load shows them
		const probe = await fetch(`${base}/contact`, { headers: { ...asView, Cookie: `${cookie}; ${flash}` } });
		expect(probe.headers.getSetCookie()).toEqual([]);
		const again = await fetch(`${base}/contact`, { headers: { ...asBrowser, Cookie: `${cookie}; ${flash}` } });
		expect(await again.text()).toContain('{"email":"Required"}');

		const done = await post({ _csrf: token, email: 'a@example.com' });
		expect(done.status).toBe(303);
		expect(done.headers.get('location')).toBe('/terms');
	});

	it('still answers JSON to an API client that the CSRF check refuses', async () => {
		const res = await fetch(`${base}/contact`, {
			method: 'POST',
			headers: { Accept: 'application/json', Origin: base },
			body: new URLSearchParams({ email: 'a@example.com' }),
		});
		expect(res.status).toBe(419);
		expect(await res.json()).toMatchObject({ code: 'csrf_mismatch' });
	});
});

describe('withoutClientScripts', () => {
	it('removes module scripts and module preloads in any spelling, and nothing else', () => {
		const removed = [
			'<script type="module" src="/a.js"></script>',
			"<script async type='module'>import '/x';</script >",
			'<SCRIPT TYPE=module src=/a.js></SCRIPT>',
			'<script data-x="a > b" type="module">1</script>',
			'<script nomodule src="/legacy.js"></script>',
			'<link rel="modulepreload" href="/a.js">',
			"<link href=/a.js rel='ModulePreload'>",
		];
		const kept = [
			'<!--kratos-app-->',
			'<!-- <script type="module"> -->',
			'<script src="/analytics.js"></script>',
			'<script type="application/ld+json">{"a":"type=module"}</script>',
			'<script data-type="module" src="/x.js"></script>',
			'<link rel="stylesheet" href="/a.css">',
			'<link rel="icon" href="/modulepreload.png">',
		];
		const shell = kept.flatMap((tag, index) => [tag, removed[index] ?? '']).join('\n');
		const out = withoutClientScripts(shell);
		for (const tag of kept) expect(out).toContain(tag);
		expect(out.replace(/\s+/g, '')).toBe(kept.join('').replace(/\s+/g, ''));
	});
});

describe('a production build', () => {
	it("links the page's stylesheets, and keeps the tags of the two kinds apart", async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-static-prod-'));
		const client = path.join(root, 'dist/views/client');
		fs.mkdirSync(path.join(client, '.vite'), { recursive: true });
		fs.mkdirSync(path.join(root, 'dist/views/server'), { recursive: true });
		fs.writeFileSync(path.join(client, 'views.html'), SHELL);
		fs.writeFileSync(
			path.join(client, '.vite/manifest.json'),
			JSON.stringify({
				'views.html': { file: 'assets/entry.js', css: ['assets/entry.css'] },
				'src/views/pages/Terms.tsx': { file: 'assets/Terms.js', css: ['assets/Terms.css'] },
			}),
		);
		fs.writeFileSync(
			path.join(root, 'dist/views/server/entry-server.mjs'),
			'export const render = (page, options) => ({ html: `<main>${options?.static === true}</main>`, headTags: "" });',
		);
		const adapter = new InMemoryHttpAdapter();
		const panel = Panel.make('prod').httpAdapter(adapter).adminClient(false).views({ csrf: false });
		panel.route('get', '/static', (_req, reply) => reply.view('Terms', {}, { hydrate: false }));
		panel.route('get', '/hydrated', (_req, reply) => reply.view('Terms'));
		(panel as unknown as { shouldActivateViews: () => boolean }).shouldActivateViews = () => false;
		await panel.start(0);
		const service = new ViewService(panel, panel.getResolvedViewsConfig(), { appRoot: root, mode: 'production' });
		await service.initProd();
		(panel as unknown as { _viewService: ViewService })._viewService = service;
		try {
			const get = async (url: string) =>
				(await fetch(`http://127.0.0.1:${adapter.getPort()}${url}`, { headers: asBrowser })).text();
			const hydrated = await get('/hydrated');
			const plain = await get('/static');
			expect(hydrated).toContain('<link rel="modulepreload" crossorigin href="/views/assets/Terms.js">');
			expect(plain).toContain('<main>true</main>');
			expect(plain).toContain('<link rel="stylesheet" crossorigin href="/views/assets/Terms.css">');
			expect(plain).toContain('/views/assets/entry.css');
			expect(plain).not.toMatch(/<script|modulepreload|\.js"/);
		} finally {
			await panel.stop();
			fs.rmSync(root, { recursive: true, force: true });
		}
	});
});

describe('stylesheets in development (a real Vite server)', () => {
	let vite: ViteDevServer;
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-static-vite-')));

	beforeAll(async () => {
		const files: Record<string, string> = {
			'src/views/entry-client.ts':
				"import '../styles/site.css'; import { plugins } from 'virtual:plugins';\n" +
				"export const pages = import.meta.glob('./pages/*.ts'); export { plugins };",
			'src/styles/site.css': 'body{margin:0}',
			'src/plugin.ts': "import './plugin.css'; export default 1;",
			'src/plugin.css': '.plugin{}',
			'src/shared.ts': "import './shared.module.css'; export const shared = 1;",
			'src/shared.module.css': '.box{color:red}',
			'src/views/pages/A.ts':
				"import '../../styles/a.css'; import text from '../../styles/raw.css?raw';\n" +
				"import { shared } from '../../shared'; export default [shared, text];",
			'src/views/pages/B.ts': "import '../../styles/b.css'; export default 1;",
			'src/styles/a.css': '.a{color:green}',
			'src/styles/b.css': '.b{}',
			'src/styles/raw.css': '.raw{}',
		};
		for (const [file, text] of Object.entries(files)) {
			fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
			fs.writeFileSync(path.join(root, file), text);
		}
		const { createServer } = await import('vite');
		vite = await createServer({
			configFile: false,
			root,
			base: '/admin/',
			appType: 'custom',
			logLevel: 'error',
			cacheDir: path.join(root, '.vite'),
			optimizeDeps: { noDiscovery: true },
			server: { middlewareMode: true, ws: false, watch: null },
			plugins: [
				{
					name: 'plugins',
					resolveId: id => (id === 'virtual:plugins' ? '\0virtual:plugins' : null),
					load: id =>
						id === '\0virtual:plugins'
							? "import p from '/src/plugin.ts'; export const plugins = [p];"
							: null,
				},
			],
		});
	});

	afterAll(async () => {
		await vite?.close();
		fs.rmSync(root, { recursive: true, force: true });
	});

	it("finds the entry's, the plugins' and this page's CSS, not other pages'", async () => {
		// Another page was shown before: its CSS is in Vite's module graph too
		await vite.ssrLoadModule('/src/views/pages/B.ts');
		const css = await collectSsrCss(vite, ['/src/views/entry-client.ts', '/src/views/pages/A.ts']);
		expect([...css].sort()).toEqual([
			'/admin/src/plugin.css',
			'/admin/src/shared.module.css',
			'/admin/src/styles/a.css',
			'/admin/src/styles/site.css',
		]);
		expect(css.indexOf('/admin/src/styles/site.css')).toBe(0);
	});
});
