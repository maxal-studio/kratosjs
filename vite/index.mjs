import fs from 'fs';
import path from 'path';
import react from '@vitejs/plugin-react';
import { kratosClientPlugin, discoverClientPackages } from './kratosClient.mjs';

export { buildAdminClient } from './buildAdmin.mjs';

/**
 * The installed directory of package `name` as Node would find it from `fromDir`: the first
 * `node_modules/<name>` walking up (hoisted installs included). Reads no `exports` map, so it
 * also finds packages that do not export their package.json.
 *
 * @param {string} fromDir
 * @param {string} name
 * @returns {string | undefined}
 */
function findPackageDir(fromDir, name) {
	for (let dir = path.resolve(fromDir); ; dir = path.dirname(dir)) {
		const candidate = path.join(dir, 'node_modules', name);
		if (fs.existsSync(path.join(candidate, 'package.json'))) return fs.realpathSync(candidate);
		if (path.dirname(dir) === dir) return undefined;
	}
}

/** Bare package name of an id ('@scope/pkg/sub' → '@scope/pkg', 'pkg/sub' → 'pkg'). */
function packageName(id) {
	const parts = id.split('/');
	return id.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

/** KratosJs packages whose own dependencies the admin and views bundles use. */
const KRATOS_CARRIERS = ['@maxal_studio/kratosjs-react', '@maxal_studio/kratosjs'];

/**
 * `optimizeDeps.include`: KratosJs's defaults, each resolved for the app at `root`, then the
 * app's own ids (Gamnoid #34). An id the app cannot resolve itself (pnpm installs
 * `react-hook-form` under kratosjs-react only) is named through the KratosJs package that
 * depends on it, with Vite's nested syntax (`@maxal_studio/kratosjs-react > react-hook-form`);
 * an id nothing provides is left out, so Vite never warns "Failed to resolve dependency".
 *
 * @param {string} root App root.
 * @param {string[]} defaults KratosJs's ids.
 * @param {string[]} [extra] The app's `optimizeDeps.include`, kept as given.
 * @returns {string[]}
 */
function optimizeDepsInclude(root, defaults, extra = []) {
	const resolved = [];
	for (const id of defaults) {
		const name = packageName(id);
		if (findPackageDir(root, name)) {
			resolved.push(id);
			continue;
		}
		for (const carrier of KRATOS_CARRIERS) {
			const carrierDir = carrier !== name ? findPackageDir(root, carrier) : undefined;
			if (carrierDir && findPackageDir(carrierDir, name)) {
				resolved.push(`${carrier} > ${id}`);
				break;
			}
		}
	}
	return [...new Set([...resolved, ...extra])];
}

/** Packages the admin and views bundles must hold one copy of. */
const SHARED_IDS = ['react', 'react-dom', 'react-hook-form'];

/**
 * `resolve.dedupe` and `resolve.alias` for the shared packages. One the app installs is
 * deduped (resolved from the app root). One it does not (pnpm installs kratosjs-react's
 * `react-hook-form` peer only next to kratosjs-react) is aliased to the copy the KratosJs
 * package resolves: deduping it from the root fails the production build (Gamnoid, 5.0.0 E0).
 *
 * @param {string} root App root.
 * @returns {{ dedupe: string[], alias: { find: RegExp, replacement: string }[] }}
 */
function sharedResolve(root) {
	const dedupe = [];
	const alias = [];
	for (const id of SHARED_IDS) {
		if (findPackageDir(root, id)) {
			dedupe.push(id);
			continue;
		}
		for (const carrier of KRATOS_CARRIERS) {
			const carrierDir = findPackageDir(root, carrier);
			const dir = carrierDir && findPackageDir(carrierDir, id);
			if (dir) {
				// The ids are plain package names: nothing to escape. Subpaths (`react-dom/client`) follow.
				alias.push({ find: new RegExp(`^${id}(?=/|$)`), replacement: dir });
				break;
			}
		}
	}
	return { dedupe, alias };
}

/**
 * Vite `ssr` config shared by the admin and views configs.
 *
 * Vite externalizes dependencies from SSR by default, leaving Node to load the view
 * runtime and plugin client manifests straight from node_modules. Both are published as
 * bundler-targeted ESM (extensionless relative imports, `import`-only export conditions)
 * which Node cannot resolve — so they must be bundled, never externalized.
 *
 * This applies to the ADMIN config too, not just the views config: in development a
 * single Vite dev server (created from the app's `vite.config`) renders views via
 * `ssrLoadModule`, so the rule has to be present there or dev SSR breaks. Note the
 * failure only reproduces with a registry-installed plugin — Vite does not externalize
 * `file:`-linked packages.
 *
 * @param {object} options Options passed to kratosAdminVite/kratosViewsVite.
 * @param {import('vite').UserConfig} vite Caller's extra Vite config (wins on conflict).
 * @returns {import('vite').SSROptions}
 */
function ssrConfig(options, vite) {
	return {
		noExternal: [
			/^@maxal_studio\/kratosjs-react/,
			...discoverClientPackages(process.cwd(), [
				...(options.client?.clientEntries ?? []),
				...(options.client?.viewsEntries ?? []),
			]),
		],
		...(vite.ssr ?? {}),
	};
}

/**
 * Default chunking: React (and friends) go to a cacheable `react-vendor` chunk, since
 * they rarely change. Everything else is left to Rollup on purpose: forcing all of
 * node_modules (or the whole kratosjs-react package) into one modulepreloaded chunk
 * would pull the lazily-imported rich editor (tiptap), chart widget (chart.js) and
 * on-demand Lucide icons back into the initial download.
 *
 * @param {string} id Absolute module id being bundled
 * @returns {string | undefined} Chunk name, or undefined to use Rollup's default
 */
function splitVendorChunks(id) {
	const p = id.replace(/\\/g, '/');
	if (/\/node_modules\/(react|react-dom|scheduler|react-hook-form)\//.test(p)) {
		return 'react-vendor';
	}
	return undefined;
}

/**
 * Vite config factory for KratosJs admin clients.
 *
 * Apps own their admin entry (index.html + src/admin/main.tsx) and use this
 * factory in their vite.config:
 *
 * ```js
 * // vite.config.mts — no `vite` import, so the app needs no vite of its own
 * import { kratosAdminVite } from '@maxal_studio/kratosjs/vite';
 *
 * export default kratosAdminVite();
 * ```
 *
 * In development the KratosJs server serves the entry with HMR (through KratosJs's vite).
 * For production run `kratosjs build-admin` (or `npx kratosjs-build-admin`, or `vite build`
 * when the app has its own vite), which outputs to `dist/admin-client`; the server
 * then serves the static bundle when NODE_ENV=production. The folder is the admin
 * client's own: Vite empties it on every build, so it must not be the folder where
 * `tsc` writes server code (`src/admin/*.ts` → `dist/admin/`).
 *
 * @param {object} [options]
 * @param {string} [options.outDir] Build output directory (default: 'dist/admin-client')
 * @param {string} [options.base] Public base path. Default `'./'` (relative) — the admin
 *   UI path is driven entirely from the backend `panel.panelPath()`: the KratosJs server
 *   sets the dev base and rewrites the built index.html's asset URLs to match, so you
 *   normally do NOT set this. A relative base keeps JS chunks and CSS assets
 *   panel-path-independent. Only override for advanced/standalone-hosting scenarios.
 * @param {string} [options.root] App root, where `optimizeDeps.include` ids are resolved
 *   from (default: `vite.root`, else `process.cwd()`)
 * @param {import('vite').UserConfig} [options.vite] Extra Vite config merged on top;
 *   `optimizeDeps.include` is added to the defaults
 * @returns {import('vite').UserConfig}
 */
export function kratosAdminVite(options = {}) {
	const { outDir = 'dist/admin-client', base = './', vite = {} } = options;
	const root = options.root ?? vite.root ?? process.cwd();

	/** @type {import('vite').UserConfig} */
	const config = {
		// Relative base by default so the server can drive the runtime base from panelPath.
		// Explicit option wins; a `vite.base` override still takes final precedence below.
		base: vite.base ?? base,
		plugins: [
			react({
				include: /\.(tsx?|jsx)$/,
				jsxRuntime: 'automatic',
			}),
			// Exposes `virtual:kratos-client` so main.tsx can auto-import plugin manifests.
			kratosClientPlugin(options.client ?? {}),
			...(vite.plugins ?? []),
		],
		resolve: {
			...sharedResolve(root),
			...(vite.resolve ?? {}),
		},
		// Needed here (not just in kratosViewsVite) because the development server that
		// renders views is created from the app's admin vite.config — see ssrConfig().
		ssr: ssrConfig(options, vite),
		server: {
			allowedHosts: true,
			fs: {
				strict: false,
			},
			...(vite.server ?? {}),
		},
		optimizeDeps: {
			...(vite.optimizeDeps ?? {}),
			// Pre-bundle the (pure, server-free) validation engine so the dev server can serve
			// its named exports as ESM. The app's own ids are added, never replace these.
			include: optimizeDepsInclude(
				root,
				[
					'react',
					'react-dom',
					'react-hook-form',
					'@maxal_studio/kratosjs/dist/validation',
					'@maxal_studio/kratosjs/dist/i18n',
				],
				vite.optimizeDeps?.include,
			),
		},
		build: {
			outDir,
			emptyOutDir: true,
			// The admin panel is a single-page app that bundles the whole
			// kratosjs-react UI, so the main chunk is legitimately large. Raise
			// the warning threshold to match (apps can override via options.vite.build).
			chunkSizeWarningLimit: 2000,
			...(vite.build ?? {}),
			commonjsOptions: {
				// The kratosjs core is CommonJS. In a linked/workspace install it
				// resolves OUTSIDE node_modules, so the default CJS transform
				// (node_modules only) would skip it and Rollup couldn't see named
				// exports like `ValidationEngine` / `createI18n`. Widen it to the pure
				// validation + i18n modules — the core code the browser bundle pulls in.
				include: [/node_modules/, /[\\/]dist[\\/]validation[\\/]/, /[\\/]dist[\\/]i18n[\\/]/],
				...(vite.build?.commonjsOptions ?? {}),
			},
			rollupOptions: {
				...(vite.build?.rollupOptions ?? {}),
				output: {
					// Split third-party deps into cacheable vendor chunks. An app
					// override (options.vite.build.rollupOptions.output) wins.
					manualChunks: splitVendorChunks,
					...(vite.build?.rollupOptions?.output ?? {}),
				},
			},
		},
	};

	return config;
}

/**
 * Vite config factory for KratosJs Views (SSR public-site layer).
 *
 * Returns a config FUNCTION (not an object) because Views is built twice from one
 * config file — a client build (browser bundle + HTML shell + manifest) and an SSR
 * build (`entry-server.js`). Vite passes `isSsrBuild`, and this picks the matching
 * output:
 *
 * ```js
 * // vite.views.config.mts
 * import { defineConfig } from 'vite';
 * import { kratosViewsVite } from '@maxal_studio/kratosjs/vite';
 * export default defineConfig(kratosViewsVite());
 *
 * // package.json
 * "build:views": "vite build -c vite.views.config.mts && vite build -c vite.views.config.mts --ssr"
 * ```
 *
 * @param {object} [options]
 * @param {string} [options.template] HTML shell entry (default 'views.html')
 * @param {string} [options.ssrEntry] SSR entry module (default 'src/views/entry-server.tsx')
 * @param {string} [options.clientOutDir] Client build output (default 'dist/views/client')
 * @param {string} [options.serverOutDir] SSR build output (default 'dist/views/server')
 * @param {string} [options.base] Public base for built assets (default '/views/')
 * @param {object} [options.client] Options forwarded to {@link kratosClientPlugin}
 * @param {string} [options.root] App root, where `optimizeDeps.include` ids are resolved from
 * @param {import('vite').UserConfig} [options.vite] Extra Vite config merged on top;
 *   `optimizeDeps.include` is added to the defaults
 * @returns {import('vite').UserConfigFn}
 */
export function kratosViewsVite(options = {}) {
	const {
		template = 'views.html',
		ssrEntry = 'src/views/entry-server.tsx',
		clientOutDir = 'dist/views/client',
		serverOutDir = 'dist/views/server',
		base = '/views/',
		vite = {},
	} = options;

	return (env = {}) => {
		// `env.isSsrBuild` is the primary signal, but `vite build --ssr` (boolean flag,
		// no entry) does not always populate it in the config function — fall back to the
		// CLI argv so a single config file drives both the client and SSR builds.
		const isSsrBuild = !!env.isSsrBuild || process.argv.includes('--ssr');

		/** @type {import('vite').UserConfig} */
		const config = {
			base,
			plugins: [
				react({ include: /\.(tsx?|jsx)$/, jsxRuntime: 'automatic' }),
				kratosClientPlugin(options.client ?? {}),
				...(vite.plugins ?? []),
			],
			resolve: {
				...sharedResolve(options.root ?? vite.root ?? process.cwd()),
				...(vite.resolve ?? {}),
			},
			server: {
				allowedHosts: true,
				fs: { strict: false },
				...(vite.server ?? {}),
			},
			ssr: ssrConfig(options, vite),
			optimizeDeps: {
				...(vite.optimizeDeps ?? {}),
				include: optimizeDepsInclude(
					options.root ?? vite.root ?? process.cwd(),
					['react', 'react-dom', 'react-hook-form'],
					vite.optimizeDeps?.include,
				),
			},
			build: isSsrBuild
				? {
						outDir: serverOutDir,
						ssr: ssrEntry,
						emptyOutDir: true,
						...(vite.build ?? {}),
					}
				: {
						outDir: clientOutDir,
						emptyOutDir: true,
						manifest: true,
						chunkSizeWarningLimit: 2000,
						...(vite.build ?? {}),
						rollupOptions: {
							input: template,
							...(vite.build?.rollupOptions ?? {}),
						},
					},
		};

		return config;
	};
}
