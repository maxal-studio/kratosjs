import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Panel } from '@maxal_studio/kratosjs';
import { FastifyAdapter } from '../src';

/** Fastify refuses a long path parameter itself, before any hook: headers and `allowIps` still apply. */
describe('an address with a parameter over 2000 characters', () => {
	const start = async (allowIps?: string[]) => {
		const adapter = new FastifyAdapter();
		const panel = Panel.make('admin')
			.httpAdapter(adapter)
			.adminClient(false)
			.http({ server: { host: '127.0.0.1' }, ...(allowIps ? { allowIps } : {}) });
		panel.route('get', '/items/:id', (req, reply) => reply.json({ length: req.params.id.length }));
		await panel.start(0);
		return { adapter, url: `http://127.0.0.1:${adapter.getPort()}/items/` };
	};
	let open: Awaited<ReturnType<typeof start>>;
	let closed: Awaited<ReturnType<typeof start>>;
	beforeAll(async () => {
		open = await start();
		closed = await start(['203.0.113.0/24']);
	});
	afterAll(async () => {
		await open.adapter.close();
		await closed.adapter.close();
	});

	it('is answered in the panel shape, with its headers, without repeating the address', async () => {
		const res = await fetch(open.url + 'k'.repeat(2001));
		const text = await res.text();
		expect(res.status).toBe(414);
		expect(JSON.parse(text)).toMatchObject({ code: 'address_too_long' });
		expect(text).not.toContain('kkkk');
		expect(res.headers.get('x-content-type-options')).toBe('nosniff');
		expect(await (await fetch(open.url + 'k'.repeat(2000))).json()).toEqual({ length: 2000 });
	});

	it('does not pass allowIps', async () => {
		const res = await fetch(closed.url + 'k'.repeat(2001));
		expect(res.status).toBe(403);
		expect(await res.json()).toMatchObject({ code: 'ip_not_allowed' });
	});
});
