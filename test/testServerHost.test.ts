import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Panel } from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';

/**
 * Test-server port shadowing on macOS (W7 core item 8; the W6 merge hook flaked once with
 * "createTestClient: could not get a CSRF token (404)"). The in-memory adapter listened on the
 * wildcard address and the test client connects to 127.0.0.1: another vitest worker could then
 * bind 127.0.0.1 on the same port and answer those requests. With no host configured the
 * testing adapter now listens on 127.0.0.1, so a second bind there fails with EADDRINUSE.
 */
const bind = (port: number, host: string) =>
	new Promise<net.Server>((resolve, reject) => {
		const server = net.createServer();
		server.once('error', reject);
		server.listen(port, host, () => resolve(server));
	});

describe('the in-memory test server address', () => {
	let panel: Panel;
	let port: number;

	beforeAll(async () => {
		panel = Panel.make('admin').httpAdapter(new InMemoryHttpAdapter()).adminClient(false).viewsOnly();
		panel.route('get', '/hello', (_req, reply) => reply.json({ hello: true }));
		await panel.start(0);
		port = panel.getHttpAdapter()!.getPort();
	});

	afterAll(async () => {
		await panel.stop();
	});

	it('listens on 127.0.0.1 when no host is configured', () => {
		const address = panel.getHttpAdapter()!.getNative<import('node:http').Server>().address();
		expect(address).toMatchObject({ address: '127.0.0.1', port });
	});

	it('cannot be shadowed by another server on 127.0.0.1 and the same port', async () => {
		let shadow: net.Server | undefined;
		try {
			shadow = await bind(port, '127.0.0.1');
		} catch (error) {
			expect((error as NodeJS.ErrnoException).code).toBe('EADDRINUSE');
		}
		shadow?.close();
		expect(shadow).toBeUndefined();
		const res = await fetch(`http://127.0.0.1:${port}/hello`);
		expect(await res.json()).toEqual({ hello: true });
	});

	it('still takes a configured host', async () => {
		const other = Panel.make('admin').httpAdapter(new InMemoryHttpAdapter()).adminClient(false).viewsOnly();
		other.http({ host: '0.0.0.0' });
		other.route('get', '/hello', (_req, reply) => reply.json({ hello: true }));
		await other.start(0);
		try {
			const address = other.getHttpAdapter()!.getNative<import('node:http').Server>().address();
			expect(address).toMatchObject({ address: '0.0.0.0' });
		} finally {
			await other.stop();
		}
	});
});
