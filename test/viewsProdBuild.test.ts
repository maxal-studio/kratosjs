import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import type { Panel } from '../src';
import { buildKratosRequest } from '../src/http/request';
import { createReply } from '../src/http/reply';
import { ViewService } from '../src/views/ViewService';

// A production views build: the page's own chunks are preloaded from the Vite manifest.

function prodApp(): string {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-views-prod-'));
	const client = path.join(root, 'dist', 'views', 'client');
	const server = path.join(root, 'dist', 'views', 'server');
	fs.mkdirSync(path.join(client, '.vite'), { recursive: true });
	fs.mkdirSync(server, { recursive: true });
	fs.writeFileSync(
		path.join(client, 'views.html'),
		'<html><head><!--kratos-head--><script type="module" crossorigin src="/views/assets/entry.js"></script></head>' +
			'<body><!--kratos-app--><!--kratos-page--></body></html>',
	);
	fs.writeFileSync(
		path.join(client, '.vite', 'manifest.json'),
		JSON.stringify({
			'views.html': {
				file: 'assets/entry.js',
				isEntry: true,
				imports: ['_react-vendor.js'],
				css: ['assets/entry.css'],
			},
			'_react-vendor.js': { file: 'assets/react-vendor.js' },
			'_shared.js': { file: 'assets/shared.js', css: ['assets/shared.css'] },
			'src/views/pages/blog/Show.tsx': {
				file: 'assets/Show.js',
				isDynamicEntry: true,
				imports: ['views.html', '_react-vendor.js', '_shared.js'],
				css: ['assets/Show.css'],
			},
		}),
	);
	fs.writeFileSync(
		path.join(server, 'entry-server.mjs'),
		'export function render(page) { return { html: `<main>${page.component}</main>`, headTags: "<title>t</title>" }; }',
	);
	return root;
}

const panelStub = {
	resolveLocale: () => 'en',
	getAuthService: () => undefined,
	getViewGuards: () => [],
	csrfTokenFor: async () => 'csrf-token',
	getViewShareFns: () => [],
	getPublicMetadata: () => undefined,
} as unknown as Panel;

async function renderPage(service: ViewService, component: string): Promise<string> {
	let body = '';
	const reply = createReply({
		raw: {},
		setStatus: () => {},
		setHeader: () => {},
		appendHeader: () => {},
		sendBody: b => {
			body = String(b);
		},
	});
	const req = buildKratosRequest({ method: 'GET', url: '/', protocol: 'http', headers: {}, panel: panelStub });
	await service.handleView(req, reply, component, {});
	return body;
}

describe('production views build', () => {
	it("preloads the page's own chunks and CSS, not the shell's", async () => {
		const service = new ViewService(
			panelStub,
			{ template: 'views.html', assetsBase: '/views/', loginPath: '/login', csrf: false },
			{ appRoot: prodApp(), mode: 'production' },
		);
		await service.initProd();

		const html = await renderPage(service, 'blog/Show');
		const head = html.slice(0, html.indexOf('</head>'));
		expect(head).toContain('<link rel="modulepreload" crossorigin href="/views/assets/Show.js">');
		expect(head).toContain('<link rel="modulepreload" crossorigin href="/views/assets/shared.js">');
		expect(head).toContain('<link rel="stylesheet" crossorigin href="/views/assets/Show.css">');
		expect(head).toContain('<link rel="stylesheet" crossorigin href="/views/assets/shared.css">');
		// Already loaded by the shell
		expect(head).not.toContain('modulepreload" crossorigin href="/views/assets/entry.js"');
		expect(head).not.toContain('react-vendor.js');
		expect(head).not.toContain('entry.css');
		expect(head).toContain('<title>t</title>');

		// Plugin pages live in the entry; unknown pages have nothing to preload
		expect(await renderPage(service, 'cms::Posts/Index')).not.toContain('modulepreload');
		expect(await renderPage(service, 'Missing')).not.toContain('modulepreload');
	});
});
