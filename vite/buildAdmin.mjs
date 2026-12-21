import fs from 'fs';
import path from 'path';
import { kratosAdminVite } from './index.mjs';

const VITE_CONFIG_FILES = ['vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vite.config.mjs'];

/**
 * Build the admin client for production with KratosJs's own `vite` and `@vitejs/plugin-react`
 * (Gamnoid #34), so the app needs neither as a dependency. Plugin clients are composed into
 * `virtual:kratos-client` exactly as in development: every dependency whose package.json
 * declares `kratosjs.client` is bundled. This is what `kratosjs build-admin` and
 * `npx kratosjs-build-admin` run.
 *
 * The app's `vite.config.*` is used when there is one (its options win over the defaults);
 * it must then load without the app's own vite, so import nothing from `vite` in it
 * (`export default kratosAdminVite()`, as scaffolded since 5.0). Without a config file the
 * `kratosAdminVite()` defaults are used.
 *
 * @param {object} [options]
 * @param {string} [options.root] App root, holding index.html (default `process.cwd()`)
 * @param {string} [options.outDir] Output folder, relative to the root (default: the
 *   config's, `dist/admin-client`). Serve another folder with `panel.adminClient({ distDir })`.
 * @param {string | false} [options.configFile] Vite config file, relative to the root;
 *   `false` ignores the app's config (default: the root's `vite.config.*`, if any)
 * @param {string} [options.mode] Vite mode (default 'production')
 * @param {import('vite').LogLevel} [options.logLevel] Vite log level
 * @returns {Promise<{ outDir: string }>} The absolute output folder
 */
export async function buildAdminClient(options = {}) {
	const root = path.resolve(options.root ?? process.cwd());
	if (!fs.existsSync(path.join(root, 'index.html'))) {
		throw new Error(
			`[kratosjs] No admin client entry (index.html) in ${root}. ` +
				'Run "npx kratosjs init" there to scaffold it (index.html, src/admin/main.tsx, vite.config.mts).',
		);
	}

	let configFile = options.configFile;
	if (configFile === undefined) {
		const found = VITE_CONFIG_FILES.map(file => path.join(root, file)).find(file => fs.existsSync(file));
		configFile = found ?? false;
	} else if (configFile !== false) {
		configFile = path.resolve(root, configFile);
	}

	// KratosJs's own vite: resolved from this file, never from the app.
	const { build } = await import('vite');

	let outDir = '';
	const defaults = configFile ? {} : kratosAdminVite({ root });
	try {
		await build({
			...defaults,
			root,
			configFile,
			mode: options.mode ?? 'production',
			...(options.logLevel ? { logLevel: options.logLevel } : {}),
			build: { ...(defaults.build ?? {}), ...(options.outDir ? { outDir: options.outDir } : {}) },
			plugins: [
				...(defaults.plugins ?? []),
				{
					name: 'kratos-build-admin-out-dir',
					configResolved(config) {
						outDir = path.resolve(config.root, config.build.outDir);
					},
				},
			],
		});
	} catch (error) {
		if (configFile && /Cannot find (package|module) 'vite'/.test(String(error?.message))) {
			throw new Error(
				`[kratosjs] ${path.basename(configFile)} imports 'vite', which this app does not install. ` +
					"Remove that import (write `export default kratosAdminVite();` without defineConfig), add vite to the app's " +
					'devDependencies, or build with the defaults: kratosjs build-admin --no-config.\n' +
					`Cause: ${error.message}`,
			);
		}
		throw error;
	}
	return { outDir };
}
