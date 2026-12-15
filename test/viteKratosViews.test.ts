import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain ESM module without its own declaration file next to it
import { kratosClientPlugin, discoverClientPackages } from '../vite/kratosClient.mjs';

// The views bundle gets only plugins' views manifests, never their admin code.

function appWithPlugins(): string {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-vite-'));
	const plugin = (name: string, kratosjs: Record<string, string>) => {
		const dir = path.join(root, 'node_modules', name);
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', kratosjs }));
	};
	plugin('kratos-2fa', { client: 'kratos-2fa/client' });
	plugin('kratos-cms', { client: 'kratos-cms/client', views: 'kratos-cms/views' });
	fs.writeFileSync(
		path.join(root, 'package.json'),
		JSON.stringify({ name: 'app', dependencies: { 'kratos-2fa': '1.0.0', 'kratos-cms': '1.0.0' } }),
	);
	return root;
}

function load(root: string, id: string, options: Record<string, unknown> = {}): string {
	const plugin = kratosClientPlugin(options);
	plugin.configResolved({ root });
	return plugin.load(plugin.resolveId(id));
}

describe('virtual:kratos-views', () => {
	it('imports only the views manifests', () => {
		const root = appWithPlugins();
		const views = load(root, 'virtual:kratos-views');
		expect(views).toContain('"kratos-cms/views"');
		expect(views).not.toContain('kratos-2fa');
		expect(views).not.toContain('/client');
		expect(views).toContain('export const pluginViews = [c0];');
	});

	it('leaves virtual:kratos-client (the admin entry) as it was', () => {
		const client = load(appWithPlugins(), 'virtual:kratos-client');
		expect(client).toContain('"kratos-2fa/client"');
		expect(client).toContain('"kratos-cms/client"');
		expect(client).toContain('export const pluginClients = [c0, c1];');
	});

	it('takes explicit viewsEntries and keeps every plugin package bundled for SSR', () => {
		const root = appWithPlugins();
		expect(load(root, 'virtual:kratos-views', { autoDiscover: false, viewsEntries: ['x/views'] })).toContain(
			'"x/views"',
		);
		expect(discoverClientPackages(root, ['@acme/only-views/views'])).toEqual(
			expect.arrayContaining(['kratos-2fa', 'kratos-cms', '@acme/only-views']),
		);
	});
});
