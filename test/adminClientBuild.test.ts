import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Panel } from '../src/Panel';
import { AdminSpaService } from '../src/http/adminSpa';
import { InMemoryHttpAdapter } from '../src/http/testing';
// @ts-expect-error — plain .mjs entry, typed by vite/index.d.mts for apps
import { kratosAdminVite } from '../vite/index.mjs';

// Gamnoid #34: the admin client's production build needed `vite` and `@vitejs/plugin-react`
// in the app, `kratosAdminVite()` dropped its optimizeDeps defaults when the app passed
// `include` (and named ids the app cannot resolve under pnpm), and the server looked for the
// bundle only under `process.cwd()/dist/admin-client`.

const KRATOS_ROOT = path.resolve(__dirname, '..');
const dirs: string[] = [];
const adapters: InMemoryHttpAdapter[] = [];

afterEach(async () => {
	await Promise.all(adapters.splice(0).map(adapter => adapter.close()));
	vi.unstubAllEnvs();
	for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
	dirs.push(dir);
	return dir;
}

function write(file: string, content: string): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, content);
}

/** Link `node_modules/<name>` of `root` to a package directory. */
function link(root: string, name: string, target: string): void {
	const at = path.join(root, 'node_modules', name);
	fs.mkdirSync(path.dirname(at), { recursive: true });
	fs.symlinkSync(target, at, 'dir');
}

/** A real package directory as this repo resolves it. */
function packageDir(name: string): string {
	return path.dirname(require.resolve(`${name}/package.json`, { paths: [KRATOS_ROOT] }));
}

describe('kratosAdminVite() optimizeDeps (Gamnoid #34)', () => {
	it('keeps its defaults when the app passes its own include', () => {
		const config = kratosAdminVite({
			vite: { optimizeDeps: { include: ['lodash-es'], exclude: ['left-pad'] } },
		});
		expect(config.optimizeDeps.include).toEqual(expect.arrayContaining(['react-dom', 'lodash-es']));
		expect(config.optimizeDeps.include.some((id: string) => id.endsWith('react-hook-form'))).toBe(true);
		expect(config.optimizeDeps.exclude).toEqual(['left-pad']);
	});

	it('resolves the ids the app cannot (pnpm: no hoisting) through KratosJs packages, and drops the rest', () => {
		// An app that depends on kratosjs-react but not on react-hook-form (its dependency)
		const root = tempDir('kratos-optimize-');
		write(path.join(root, 'package.json'), '{"name":"app","private":true}');
		link(root, '@maxal_studio/kratosjs', KRATOS_ROOT);
		link(root, '@maxal_studio/kratosjs-react', path.join(KRATOS_ROOT, 'packages', 'kratosjs-react'));
		link(root, 'react', packageDir('react'));

		const include: string[] = kratosAdminVite({ root }).optimizeDeps.include;
		expect(include).toContain('react');
		expect(include).toContain('@maxal_studio/kratosjs-react > react-hook-form');
		expect(include).toContain('@maxal_studio/kratosjs/dist/validation');

		// Nothing to resolve from: no id vite would warn about
		const bare = tempDir('kratos-optimize-bare-');
		write(path.join(bare, 'package.json'), '{"name":"bare","private":true}');
		expect(kratosAdminVite({ root: bare }).optimizeDeps.include).toEqual([]);
	});
});

describe('admin client folder (Gamnoid #34)', () => {
	const BUILT = '<!doctype html><html><head><!-- KRATOS_PANEL_TITLE --></head><body>built</body></html>';

	it('AdminSpaService serves the bundle from distDir, relative to the app root', () => {
		const appRoot = tempDir('kratos-distdir-');
		write(path.join(appRoot, 'build', 'ui', 'index.html'), BUILT);
		const spa = new AdminSpaService(Panel.make('admin'), { appRoot, mode: 'production', distDir: 'build/ui' });
		expect(spa.adminDistDir).toBe(path.join(appRoot, 'build', 'ui'));
		expect(
			() => new AdminSpaService(Panel.make('admin'), { appRoot, mode: 'production', distDir: 'nope' }),
		).toThrow(/nope/);
	});

	it('panel.adminClient({ distDir }) serves the bundle from that folder', async () => {
		const distDir = tempDir('kratos-distdir-panel-');
		write(path.join(distDir, 'index.html'), BUILT);
		vi.stubEnv('NODE_ENV', 'production');
		vi.stubEnv('JWT_SECRET', 'a-test-secret-that-is-long-enough-for-production-0123456789');
		const adapter = new InMemoryHttpAdapter();
		adapters.push(adapter);
		const panel = Panel.make('admin').httpAdapter(adapter).views(false).adminClient({ distDir }).auth(false);
		await panel.start(0);

		const res = await fetch(`http://127.0.0.1:${adapter.getPort()}/admin`);
		expect(res.status).toBe(200);
		expect(await res.text()).toContain('built');
	});
});

describe('buildAdminClient() (Gamnoid #34)', () => {
	/**
	 * An app without `vite` or `@vitejs/plugin-react` of its own: only KratosJs, React and a
	 * plugin whose package.json declares a `kratosjs.client` manifest.
	 */
	function appWithoutVite(): string {
		const root = tempDir('kratos-build-admin-');
		write(
			path.join(root, 'package.json'),
			JSON.stringify({
				name: 'app',
				private: true,
				dependencies: { '@maxal_studio/kratosjs': '*', react: '*', 'kratos-fixture-plugin': '*' },
			}),
		);
		link(root, '@maxal_studio/kratosjs', KRATOS_ROOT);
		link(root, 'react', packageDir('react'));
		const plugin = path.join(root, 'node_modules', 'kratos-fixture-plugin');
		write(
			path.join(plugin, 'package.json'),
			JSON.stringify({
				name: 'kratos-fixture-plugin',
				type: 'module',
				exports: { './client': './client.js' },
				kratosjs: { client: 'kratos-fixture-plugin/client' },
			}),
		);
		write(path.join(plugin, 'client.js'), "export default { name: 'fixture-plugin-client-marker' };\n");
		write(
			path.join(root, 'index.html'),
			'<!doctype html><html><head><!-- KRATOS_PANEL_TITLE --></head><body><div id="root"></div>' +
				'<script type="module" src="/src/admin/main.tsx"></script></body></html>\n',
		);
		write(
			path.join(root, 'src', 'admin', 'main.tsx'),
			"import { pluginClients } from 'virtual:kratos-client';\n" +
				'const names = <div>{pluginClients.map((p: { name: string }) => p.name).join(",")}</div>;\n' +
				'console.log(names);\n',
		);
		return root;
	}

	function bundle(root: string, outDir = 'dist/admin-client'): string {
		const assets = path.join(root, outDir, 'assets');
		return fs
			.readdirSync(assets)
			.filter(file => file.endsWith('.js'))
			.map(file => fs.readFileSync(path.join(assets, file), 'utf8'))
			.join('\n');
	}

	it("builds with KratosJs's own vite, through the app's vite.config, composing plugin clients", async () => {
		const { buildAdminClient } = await import('../vite/buildAdmin.mjs');
		const root = appWithoutVite();
		// The scaffolded config: no `vite` import, so the app needs no vite of its own
		write(
			path.join(root, 'vite.config.mts'),
			"import { kratosAdminVite } from '@maxal_studio/kratosjs/vite';\n\nexport default kratosAdminVite();\n",
		);

		const result = await buildAdminClient({ root, logLevel: 'silent' });
		expect(result.outDir).toBe(path.join(root, 'dist', 'admin-client'));
		expect(fs.existsSync(path.join(root, 'dist', 'admin-client', 'index.html'))).toBe(true);
		expect(bundle(root)).toContain('fixture-plugin-client-marker');
	}, 120_000);

	it('builds without a vite.config (the defaults), into outDir', async () => {
		const { buildAdminClient } = await import('../vite/buildAdmin.mjs');
		const root = appWithoutVite();

		const result = await buildAdminClient({ root, outDir: 'build/admin', logLevel: 'silent' });
		expect(result.outDir).toBe(path.join(root, 'build', 'admin'));
		expect(fs.existsSync(path.join(root, 'build', 'admin', 'index.html'))).toBe(true);
		expect(bundle(root, 'build/admin')).toContain('fixture-plugin-client-marker');
	}, 120_000);

	it('says what to do when the app has no admin entry', async () => {
		const { buildAdminClient } = await import('../vite/buildAdmin.mjs');
		const root = tempDir('kratos-build-admin-empty-');
		await expect(buildAdminClient({ root, logLevel: 'silent' })).rejects.toThrow(/kratosjs init/);
	});
});
