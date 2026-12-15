import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Panel } from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';

// KJS-20: the app answers unknown paths itself (e.g. a 404 view), on every adapter.
describe('panel.notFound()', () => {
	let adapter: InMemoryHttpAdapter;
	let baseUrl: string;

	beforeAll(async () => {
		adapter = new InMemoryHttpAdapter();
		const panel = Panel.make('site').httpAdapter(adapter).adminClient(false);
		panel.route('get', '/', (_req, reply) => reply.html('<h1>Home</h1>'));
		panel.notFound((req, reply) => reply.html(`<h1>Nothing at ${req.path}</h1>`));
		await panel.start(0);
		baseUrl = `http://127.0.0.1:${adapter.getPort()}`;
	});

	afterAll(async () => {
		await adapter.close();
	});

	it('runs the app handler for unknown paths with the status preset to 404', async () => {
		const res = await fetch(`${baseUrl}/no/such/page`);
		expect(res.status).toBe(404);
		expect(res.headers.get('content-type')).toContain('text/html');
		expect(await res.text()).toBe('<h1>Nothing at /no/such/page</h1>');
	});

	it('keeps the JSON 404 under the API base path', async () => {
		const res = await fetch(`${baseUrl}/kratosjs/api/nope`);
		expect(res.status).toBe(404);
		expect(await res.json()).toMatchObject({ message: 'Cannot GET /kratosjs/api/nope', code: 'not_found' });
	});

	it('does not touch matched routes', async () => {
		const res = await fetch(`${baseUrl}/`);
		expect(res.status).toBe(200);
	});

	it('without panel.notFound(), unknown paths get a JSON 404', async () => {
		const other = new InMemoryHttpAdapter();
		const plain = Panel.make('plain').httpAdapter(other).adminClient(false);
		plain.route('get', '/', (_req, reply) => reply.json({ ok: true }));
		await plain.start(0);
		try {
			const res = await fetch(`http://127.0.0.1:${other.getPort()}/missing`);
			expect(res.status).toBe(404);
			expect(await res.json()).toMatchObject({ message: 'Cannot GET /missing', code: 'not_found' });
		} finally {
			await other.close();
		}
	});
});
