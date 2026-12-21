import type { LogLevel, Plugin, UserConfig, UserConfigFn } from 'vite';

export interface KratosClientPluginOptions {
	/** Explicit plugin client specifiers for `virtual:kratos-client` (merged with auto-discovery). */
	clientEntries?: string[];
	/** Explicit plugin views specifiers for `virtual:kratos-views` (merged with auto-discovery). */
	viewsEntries?: string[];
	/**
	 * Scan the app's dependencies for the `kratosjs.client` and `kratosjs.views`
	 * package.json fields (default true).
	 */
	autoDiscover?: boolean;
}

export interface KratosAdminViteOptions {
	/**
	 * Build output directory (default: 'dist/admin-client'). The server serves
	 * `dist/admin-client`, else `dist/admin` (builds before 4.0). Vite empties it on
	 * every build: never point it at a folder `tsc` writes to.
	 */
	outDir?: string;
	/**
	 * Public base path. Default `'./'` (relative). You normally do NOT set this — the
	 * admin UI path is driven from the backend `panel.panelPath()`, and the KratosJs
	 * server sets the dev base and rewrites the built asset URLs to match. Override only
	 * for advanced/standalone-hosting scenarios.
	 */
	base?: string;
	/** Options forwarded to the `virtual:kratos-client` plugin. */
	client?: KratosClientPluginOptions;
	/**
	 * App root, where the `optimizeDeps.include` ids are resolved from (default: `vite.root`,
	 * else `process.cwd()`). An id the app cannot resolve is named through the KratosJs package
	 * that depends on it (`@maxal_studio/kratosjs-react > react-hook-form`).
	 */
	root?: string;
	/** Extra Vite config merged on top of the defaults; `optimizeDeps.include` is added to KratosJs's. */
	vite?: UserConfig;
}

export interface BuildAdminClientOptions {
	/** App root, holding index.html (default `process.cwd()`) */
	root?: string;
	/** Output folder, relative to the root (default: the config's, `dist/admin-client`) */
	outDir?: string;
	/**
	 * Vite config file, relative to the root; `false` builds with the `kratosAdminVite()`
	 * defaults. Default: the root's `vite.config.*`, if any (it must not import `vite`).
	 */
	configFile?: string | false;
	/** Vite mode (default 'production') */
	mode?: string;
	/** Vite log level */
	logLevel?: LogLevel;
}

export interface KratosViewsViteOptions {
	/** HTML shell entry (default 'views.html') */
	template?: string;
	/** SSR entry module (default 'src/views/entry-server.tsx') */
	ssrEntry?: string;
	/** Client build output directory (default 'dist/views/client') */
	clientOutDir?: string;
	/** SSR build output directory (default 'dist/views/server') */
	serverOutDir?: string;
	/** Public base for built view assets (default '/views/') */
	base?: string;
	/** Options forwarded to the `virtual:kratos-client` / `virtual:kratos-views` plugin. */
	client?: KratosClientPluginOptions;
	/** App root, where the `optimizeDeps.include` ids are resolved from (default `process.cwd()`) */
	root?: string;
	/** Extra Vite config merged on top of the defaults; `optimizeDeps.include` is added to KratosJs's. */
	vite?: UserConfig;
}

/**
 * Vite config factory for KratosJs admin clients.
 * See package docs for usage.
 */
export declare function kratosAdminVite(options?: KratosAdminViteOptions): UserConfig;

/**
 * Vite config factory for the KratosJs Views SSR layer. Returns a config function
 * (client build + SSR build selected by `isSsrBuild`).
 */
export declare function kratosViewsVite(options?: KratosViewsViteOptions): UserConfigFn;

/**
 * Vite plugin exposing `virtual:kratos-client` (`pluginClients`: every plugin's
 * `kratosjs.client` manifest, for the admin entry) and `virtual:kratos-views`
 * (`pluginViews`: only `kratosjs.views` manifests, for the views entries).
 */
export declare function kratosClientPlugin(options?: KratosClientPluginOptions): Plugin;

/**
 * Build the admin client for production with KratosJs's own vite and `@vitejs/plugin-react`
 * (the app needs neither), composing installed plugin clients into `virtual:kratos-client`.
 * What `kratosjs build-admin` and `npx kratosjs-build-admin` run.
 */
export declare function buildAdminClient(options?: BuildAdminClientOptions): Promise<{ outDir: string }>;
