import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { viewAuth } from '../src';
import type { InMemoryHttpAdapter } from '../src/http/testing';
import { asBrowser, asView, startViewPanel } from './viewTestPanel';

// `panel.route()` handlers rendering views, end to end (see viewTestPanel.ts).

describe('reply.view() status', () => {
	let adapter: InMemoryHttpAdapter;
	let baseUrl: string;

	beforeAll(async () => {
		({ adapter, baseUrl } = await startViewPanel(panel => {
			panel.route('get', '/status-then-view', (_req, reply) => {
				reply.status(404);
				return reply.view('Missing');
			});
			panel.route('get', '/chained', (_req, reply) => reply.status(422).view('Form', { message: 'Fix it' }));
			panel.route(
				'get',
				'/middleware-status',
				async (_req, reply, next) => {
					reply.status(403);
					await next();
				},
				(_req, reply) => reply.view('Denied'),
			);
			panel.route('get', '/option-wins', (_req, reply) => reply.status(404).view('Gone', {}, { status: 410 }));
			panel.route('get', '/default', (_req, reply) => reply.view('Home'));
		}));
	});

	afterAll(async () => {
		await adapter.close();
	});

	it('keeps a status set with reply.status() before view() (HTML and JSON)', async () => {
		const html = await fetch(`${baseUrl}/status-then-view`, { headers: asBrowser });
		expect(html.status).toBe(404);
		expect(await html.text()).toContain('data-component="Missing"');

		const json = await fetch(`${baseUrl}/status-then-view`, { headers: asView });
		expect(json.status).toBe(404);
		expect((await json.json()).component).toBe('Missing');
	});

	it('chains reply.status(code).view(...)', async () => {
		const res = await fetch(`${baseUrl}/chained`, { headers: asView });
		expect(res.status).toBe(422);
		expect(res.headers.get('x-kratos-view')).toBe('true');
		expect((await res.json()).props.message).toBe('Fix it');
	});

	it('keeps a status set by a route middleware', async () => {
		const res = await fetch(`${baseUrl}/middleware-status`, { headers: asBrowser });
		expect(res.status).toBe(403);
	});

	it('lets { status } in the view options win, and defaults to 200', async () => {
		expect((await fetch(`${baseUrl}/option-wins`, { headers: asView })).status).toBe(410);
		expect((await fetch(`${baseUrl}/default`, { headers: asView })).status).toBe(200);
	});
});

describe('views cache headers', () => {
	let adapter: InMemoryHttpAdapter;
	let baseUrl: string;

	beforeAll(async () => {
		({ adapter, baseUrl } = await startViewPanel(panel => {
			panel.views({ loginPath: '/login' });
			panel.route('get', '/', (_req, reply) => reply.view('Home'));
			panel.route('get', '/cached', (_req, reply) =>
				reply.header('Cache-Control', 'public, max-age=60').header('Vary', 'Accept-Language').view('Home'),
			);
			panel.route('get', '/account', viewAuth(panel), (_req, reply) => reply.view('Account'));
		}));
	});

	afterAll(async () => {
		await adapter.close();
	});

	it('varies every answer on the view header; pages with the CSRF token are no-store (#20)', async () => {
		const html = await fetch(`${baseUrl}/`, { headers: asBrowser });
		expect(html.headers.get('vary')).toBe('X-Kratos-View, Cookie');
		expect(html.headers.get('cache-control')).toBe('no-store');

		const json = await fetch(`${baseUrl}/`, { headers: asView });
		expect(json.headers.get('vary')).toBe('X-Kratos-View, Cookie');
		expect(json.headers.get('cache-control')).toBe('no-store');
	});

	it("keeps the route's Cache-Control and merges its Vary", async () => {
		const res = await fetch(`${baseUrl}/cached`, { headers: asBrowser });
		expect(res.headers.get('cache-control')).toBe('public, max-age=60');
		expect(res.headers.get('vary')).toBe('Accept-Language, X-Kratos-View, Cookie');
	});

	it("varies viewAuth's redirect and 409 too", async () => {
		const redirect = await fetch(`${baseUrl}/account`, { headers: asBrowser, redirect: 'manual' });
		expect(redirect.status).toBe(302);
		expect(redirect.headers.get('vary')).toBe('X-Kratos-View');

		const conflict = await fetch(`${baseUrl}/account`, { headers: asView });
		expect(conflict.status).toBe(409);
		expect(conflict.headers.get('vary')).toBe('X-Kratos-View');
		expect(conflict.headers.get('cache-control')).toBe('no-store');
	});
});

describe('views Vary with CORS', () => {
	let adapter: InMemoryHttpAdapter;
	let baseUrl: string;

	beforeAll(async () => {
		({ adapter, baseUrl } = await startViewPanel(panel => {
			panel.http({ cors: { origin: ['https://app.example.com'], credentials: true } });
			panel.route('get', '/', (_req, reply) => reply.view('Home'));
		}));
	});

	afterAll(async () => {
		await adapter.close();
	});

	it("keeps the framework's Vary: Origin (a cache must not serve one origin's answer to another)", async () => {
		const res = await fetch(`${baseUrl}/`, { headers: { ...asBrowser, Origin: 'https://app.example.com' } });
		expect(res.headers.get('access-control-allow-origin')).toBe('https://app.example.com');
		expect(res.headers.get('vary')).toBe('Origin, X-Kratos-View, Cookie');
	});
});

describe('views cache headers without CSRF (#20)', () => {
	let adapter: InMemoryHttpAdapter;
	let baseUrl: string;

	beforeAll(async () => {
		({ adapter, baseUrl } = await startViewPanel(panel => {
			panel.views({ csrf: false });
			panel.route('get', '/', (_req, reply) => reply.view('Home'));
			panel.route(
				'get',
				'/signed-in',
				(req, _reply, next) => {
					req.authUser = { id: 1 } as never;
					return next();
				},
				(_req, reply) => reply.view('Home'),
			);
		}));
	});

	afterAll(async () => {
		await adapter.close();
	});

	it('keeps an anonymous page without a CSRF token private, no-cache', async () => {
		const html = await fetch(`${baseUrl}/`, { headers: asBrowser });
		expect(html.headers.get('cache-control')).toBe('private, no-cache');
		expect(html.headers.get('vary')).toBe('X-Kratos-View');
	});

	it('sends a page carrying auth.user with no-store and Vary: Cookie', async () => {
		const html = await fetch(`${baseUrl}/signed-in`, { headers: asBrowser });
		expect(html.headers.get('cache-control')).toBe('no-store');
		expect(html.headers.get('vary')).toBe('X-Kratos-View, Cookie');
	});
});
