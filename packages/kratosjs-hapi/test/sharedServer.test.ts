import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Hapi from '@hapi/hapi';
import Inert from '@hapi/inert';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveSecurityHeaders } from '@maxal_studio/kratosjs';
import { createStubPanel } from '@maxal_studio/kratosjs/testing';
import { HapiAdapter } from '../src/index.js';

// A panel mounted onto a Hapi server the app owns and starts itself.
describe('HapiAdapter on a shared server', () => {
	const server = Hapi.server({ host: '127.0.0.1', port: 0 });
	const adapter = new HapiAdapter({ app: server });
	let staticDir: string;
	let baseUrl: string;

	beforeAll(async () => {
		staticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-hapi-shared-'));
		fs.writeFileSync(path.join(staticDir, 'a.txt'), 'file');
		await server.register(Inert); // a shared server brings its own file serving
		server.route({ method: 'GET', path: '/app-owned', handler: () => ({ app: true }) });
		await adapter.init({
			panel: createStubPanel(),
			basePath: '/kratosjs/api',
			panelPath: '/',
			bodyLimit: '1mb',
			cors: false,
			securityHeaders: resolveSecurityHeaders(undefined, 'test'),
		});
		adapter.useStatic({ urlPath: '/files', directory: staticDir });
		await server.start();
		baseUrl = server.info.uri;
	});

	afterAll(async () => {
		await server.stop();
		fs.rmSync(staticDir, { recursive: true, force: true });
	});

	it("sends the panel's security headers on its static files, not on the app's routes", async () => {
		const file = await fetch(`${baseUrl}/files/a.txt`);
		expect(await file.text()).toBe('file');
		expect(file.headers.get('x-frame-options')).toBe('DENY');
		expect(file.headers.get('x-content-type-options')).toBe('nosniff');

		const own = await fetch(`${baseUrl}/app-owned`);
		expect(own.status).toBe(200);
		expect(own.headers.get('x-frame-options')).toBeNull();
	});

	it('leaves the server running when the panel stops (the app started it)', async () => {
		await adapter.close();
		const res = await fetch(`${baseUrl}/app-owned`);
		expect(await res.json()).toEqual({ app: true });
	});
});
