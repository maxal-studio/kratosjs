import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
