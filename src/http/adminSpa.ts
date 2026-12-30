import fs from 'fs';
import path from 'path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Panel } from '../Panel';
import { hasAdminClientEntry, resolveAppViteConfig, scaffoldAdminClient } from '../scaffold/adminClient';
import { getLogger } from './logger';
import { runtimeMode } from './mode';
import { NO_CACHE_CONTROL } from './staticFiles';

/**
 * Connect-style middleware (what `vite.createServer({server:{middlewareMode:true}})`
 * exposes). Express consumes it directly with `app.use`; Fastify via `@fastify/middie`.
 */

/** Where the production admin bundle is looked for, in order (under the app's dist/). */
const ADMIN_DIST_FOLDERS = ['admin-client', 'admin'];

export type ConnectMiddleware = (req: IncomingMessage, res: ServerResponse, next: (err?: any) => void) => void;

export interface AdminSpaDevServer {
	/** Vite's connect middlewares — mount before the SPA catch-all */
	middlewares: ConnectMiddleware;
	/** Read the app index.html, run vite + panel HTML transforms for the given URL */
	renderIndexHtml(url: string): Promise<string>;
	/** Load an ESM module through Vite's SSR pipeline (used by the Views SSR renderer). */
	ssrLoadModule(url: string): Promise<Record<string, any>>;
	/** Run Vite's index.html transform (HMR client + react-refresh preamble) on arbitrary HTML. */
	transformIndexHtml(url: string, html: string): Promise<string>;
	/**
	 * The URLs of the stylesheets that `entries` (and their static imports) load. Vite adds CSS
	 * with a script, so a page without client JavaScript needs them as `<link>`s.
	 */
	collectCss?(entries: string[]): Promise<string[]>;
	/** Rewrite an error's stack to map back to original source (SSR dev ergonomics). */
	ssrFixStacktrace(err: Error): void;
	close(): Promise<void>;
}

/**
 * Framework-agnostic admin SPA serving.
 *
 * Owns everything about the admin client that is panel logic rather than HTTP
 * framework logic: index.html transformation (escaped title and favicon, the settings
 * JSON in `<script type="application/json" id="kratos-settings">`), the headers the
 * shell is sent with ({@link indexHeaders}), the production static bundle, and the Vite
 * dev server (middleware mode — this is what replaces vite-express). Adapters consume
 * it in `serveAdminSpa()`.
 */
export class AdminSpaService {
	readonly mode: 'development' | 'production';

	/** PROD: directory of hashed assets (serve statically with index disabled) */
	readonly adminDistDir?: string;

	/** Admin UI mount path (normalized). '/' means whole-domain catch-all. */
	readonly panelPath: string;

	/**
	 * Whether the admin SPA fallback is active. When false (admin client disabled but
	 * the Views system needs the shared dev server), the Vite middlewares are still
	 * mounted but no catch-all HTML fallback is served.
	 */
	readonly spaEnabled: boolean;

	private readonly panel: Panel;
	private readonly appRoot: string;
	private readonly documentHeaders: Record<string, string>;
	private cachedIndexHtml?: string;
	private devServer?: AdminSpaDevServer;

	constructor(
		panel: Panel,
		options: {
			appRoot?: string;
			mode?: 'development' | 'production';
			panelPath?: string;
			spaEnabled?: boolean;
			/**
			 * Folder of the production bundle (`panel.adminClient({ distDir })`), absolute or
			 * relative to `appRoot`. Default: `dist/admin-client`, else `dist/admin`.
			 */
			distDir?: string;
			/**
			 * The document security headers of the shell (the panel's document CSP). Default:
			 * the panel's (`panel.http({ securityHeaders })`).
			 */
			documentHeaders?: Record<string, string>;
		} = {},
	) {
		this.panel = panel;
		this.documentHeaders = options.documentHeaders ?? panel.getSecurityHeaderSet?.()?.admin ?? {};
		this.appRoot = options.appRoot ?? process.cwd();
		this.panelPath = normalizePanelPath(options.panelPath ?? panel.getPanelPath());
		this.mode = options.mode ?? runtimeMode();
		this.spaEnabled = options.spaEnabled ?? true;

		if (this.mode === 'production' && this.spaEnabled) {
			// kratosAdminVite() builds into dist/admin-client; dist/admin holds builds made
			// before 4.0 (and apps with that outDir).
			const candidates = options.distDir
				? [path.resolve(this.appRoot, options.distDir)]
				: ADMIN_DIST_FOLDERS.map(folder => path.join(this.appRoot, 'dist', folder));
			const adminDist = candidates.find(dir => fs.existsSync(path.join(dir, 'index.html')));
			if (!adminDist) {
				throw new Error(
					`[kratosjs] NODE_ENV=production but no admin build found at ${candidates.join(' or ')}.\n` +
						'Run "npx kratosjs build-admin" (or "npm run build:admin") in your app to create the production admin bundle.',
				);
			}
			this.adminDistDir = adminDist;
		}
	}

	/**
	 * Transform the admin index.html: inject panel title, favicon, and settings.
	 * Used in development (per-request, after vite's own transform) and production
	 * (once at boot on the built index.html).
	 */
	transformIndexHtml(html: string): string {
		return transformAdminIndexHtml(this.panel, html);
	}

	/**
	 * The headers to send with the shell (`getIndexHtml()` / `renderIndexHtml()`), over the
	 * adapter's security headers: the HTML content type, `Cache-Control: no-cache` (the
	 * shell names the current hashed assets) and the document `Content-Security-Policy`.
	 * Every adapter sets all of them on the SPA fallback answer.
	 */
	indexHeaders(): Record<string, string> {
		return {
			'Content-Type': 'text/html; charset=utf-8',
			'Cache-Control': NO_CACHE_CONTROL,
			...this.documentHeaders,
		};
	}

	/**
	 * PROD: the fully transformed index.html for the SPA catch-all.
	 * Read and transformed once, then cached.
	 */
	getIndexHtml(): string {
		if (this.mode !== 'production' || !this.adminDistDir) {
			throw new Error('[kratosjs] getIndexHtml() is only available in production mode');
		}
		if (this.cachedIndexHtml === undefined) {
			const raw = fs.readFileSync(path.join(this.adminDistDir, 'index.html'), 'utf-8');
			// The client is built with a relative base ('./'), so rewrite its asset URLs
			// to absolute under the panel path — this is what lets the panel path be
			// configured on the backend alone (no Vite `base` in the app's config).
			this.cachedIndexHtml = this.transformIndexHtml(this.rewriteAssetBaseToPanelPath(raw));
		}
		return this.cachedIndexHtml;
	}

	/**
	 * Rewrite a relative-base build's asset URLs (`src="./assets/x.js"`) to absolute under
	 * the panel path (`/admin/assets/x.js`, or `/assets/x.js` at root). Only build asset
	 * URLs use `./` in the raw HTML; the title/favicon/settings are injected afterwards via
	 * placeholders. An already-absolute (`/assets/`) build has no `./` to match and is left
	 * intact.
	 */
	private rewriteAssetBaseToPanelPath(html: string): string {
		const absBase = this.panelPath === '/' ? '/' : `${this.panelPath}/`;
		return html.replace(/(\s(?:src|href)=")\.\//g, `$1${absBase}`);
	}

	/**
	 * DEV: create the Vite dev server in middleware mode (HMR included).
	 * Auto-scaffolds the standard admin client files when missing, exactly like v1.
	 * Vite is imported lazily so production runtime never loads it.
	 */
	async createDevServer(): Promise<AdminSpaDevServer> {
		if (this.mode !== 'development') {
			throw new Error('[kratosjs] createDevServer() is only available in development mode');
		}
		if (this.devServer) {
			return this.devServer;
		}

		if (!hasAdminClientEntry(this.appRoot)) {
			const result = scaffoldAdminClient(this.appRoot);
			if (result.created.length > 0) {
				getLogger().info('Auto-scaffolded admin client files:');
				for (const file of result.created) {
					getLogger().info(`  + ${file}`);
				}
			}
		}

		const viteConfigFile = resolveAppViteConfig(this.appRoot);
		const { createServer } = await import('vite');

		const vite = await createServer({
			configFile: viteConfigFile,
			// Force the dev base from the panel path (inline config overrides the config
			// file), so Vite serves modules + injects the client under the panel path and
			// the app's vite.config needs no `base`.
			base: this.viteBase(),
			appType: 'custom',
			server: { middlewareMode: true },
		});

		this.devServer = {
			middlewares: vite.middlewares as unknown as ConnectMiddleware,
			renderIndexHtml: async (url: string): Promise<string> => {
				const raw = fs.readFileSync(path.join(this.appRoot, 'index.html'), 'utf-8');
				const viteHtml = await vite.transformIndexHtml(url, raw);
				return this.transformIndexHtml(viteHtml);
			},
			ssrLoadModule: (url: string) => vite.ssrLoadModule(url),
			transformIndexHtml: (url: string, html: string) => vite.transformIndexHtml(url, html),
			collectCss: async (entries: string[]) => {
				const { collectSsrCss } = await import('./devCss.js');
				return collectSsrCss(vite, entries);
			},
			ssrFixStacktrace: (err: Error) => vite.ssrFixStacktrace(err),
			close: async (): Promise<void> => {
				await vite.close();
			},
		};

		return this.devServer;
	}

	/**
	 * The SPA catch-all applies only to GET/HEAD requests whose path is under the
	 * panel path — everything else falls through (404 / the app's own routes).
	 */
	shouldFallback(method: string, pathname: string): boolean {
		if (!this.spaEnabled) {
			return false;
		}
		const upper = method.toUpperCase();
		return (upper === 'GET' || upper === 'HEAD') && this.isUnderPanelPath(pathname);
	}

	/** The Vite `base` for this panel path — '/' at root, else '/admin/' (trailing slash). */
	viteBase(): string {
		return this.panelPath === '/' ? '/' : `${this.panelPath}/`;
	}

	/** True when `pathname` is at or under the panel path (always true when root). */
	isUnderPanelPath(pathname: string): boolean {
		if (this.panelPath === '/') {
			return true;
		}
		return pathname === this.panelPath || pathname.startsWith(`${this.panelPath}/`);
	}

	/**
	 * Strip the panel path prefix so `/admin/assets/app.js` maps to `assets/app.js`
	 * inside `adminDistDir`. Returns the path (leading slash removed) unchanged when root.
	 */
	assetRelativePath(pathname: string): string {
		const stripped = this.panelPath === '/' ? pathname : pathname.slice(this.panelPath.length);
		return stripped.replace(/^\/+/, '');
	}

	/** Close the dev server if one was created. */
	async close(): Promise<void> {
		if (this.devServer) {
			await this.devServer.close();
			this.devServer = undefined;
		}
	}
}

/**
 * Replace an admin index.html placeholder: `<!-- KRATOS_<name> -->`, or the pre-4.0
 * `<!-- VALAJS_<name> -->` spelling still found in older apps' index.html.
 */
function replacePlaceholder(html: string, name: string, value: string): string {
	for (const prefix of ['KRATOS', 'VALAJS']) {
		const placeholder = `<!-- ${prefix}_${name} -->`;
		if (html.includes(placeholder)) {
			// A function: `$'`, `$&` in a title or a catalog value are text, not replacement patterns
			return html.replace(placeholder, () => value);
		}
	}
	return html;
}

/** Escape text for HTML content and double-quoted attribute values. */
export function escapeHtml(value: string): string {
	return value.replace(/[&<>"']/g, char => HTML_ESCAPES[char]);
}

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/**
 * JSON that is safe inside a `<script>` element: `<`, `>`, `&` and the line separators
 * are written as `\uXXXX`, so no value (a translation, a path) can close the element.
 */
export function scriptSafeJson(value: unknown): string {
	return JSON.stringify(value).replace(
		/[<>&\u2028\u2029]/g,
		char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
	);
}

/** The id of the admin shell's settings element, read by the React client at boot. */
export const ADMIN_SETTINGS_ELEMENT_ID = 'kratos-settings';

/** What the admin client reads from the shell (`#kratos-settings`). */
export interface AdminClientSettings {
	/** The panel API base path, e.g. '/kratosjs/api'. */
	apiBasePath: string;
	/** The admin UI mount path, e.g. '/' or '/admin'. */
	panelPath: string;
	/** The panel's name (`panel.title()`), if it has one. */
	title?: string;
	/** The client i18n config: locales and every catalog. */
	i18n: unknown;
}

/**
 * Inject panel title, favicon, and client settings into the admin index.html
 * (placeholders `<!-- KRATOS_PANEL_TITLE -->`, `<!-- KRATOS_PANEL_FAVICON -->` and
 * `<!-- KRATOS_PANEL_SETTINGS -->`; the old `VALAJS_*` names are still accepted).
 * The settings ({@link AdminClientSettings}) are JSON in
 * `<script type="application/json" id="kratos-settings">`, which the React admin client
 * reads at boot: the shell runs no inline script, so the document CSP's
 * `script-src 'self'` holds (Gamnoid #39). Title and favicon are HTML-escaped. Every
 * adapter must serve HTML that went through this transform.
 */
export function transformAdminIndexHtml(panel: Panel, html: string): string {
	const panelTitle = panel.getTitle();
	html = replacePlaceholder(
		html,
		'PANEL_TITLE',
		`<title>${escapeHtml(panelTitle || 'KratosJs Admin Panel')}</title>`,
	);

	const panelFavicon = panel.getFavicon();
	if (panelFavicon) {
		const faviconExt = panelFavicon.split('.').pop()?.toLowerCase();
		let faviconType = 'image/svg+xml'; // default
		if (faviconExt === 'ico') {
			faviconType = 'image/x-icon';
		} else if (faviconExt === 'png') {
			faviconType = 'image/png';
		} else if (faviconExt === 'jpg' || faviconExt === 'jpeg') {
			faviconType = 'image/jpeg';
		}
		html = replacePlaceholder(
			html,
			'PANEL_FAVICON',
			`<link rel="icon" type="${faviconType}" href="${escapeHtml(panelFavicon)}" />`,
		);
	} else {
		html = replacePlaceholder(html, 'PANEL_FAVICON', '');
	}

	const settings: AdminClientSettings = {
		apiBasePath: panel.getBasePath(),
		panelPath: panel.getPanelPath(),
		...(panelTitle ? { title: panelTitle } : {}),
		i18n: panel.getClientI18nConfig(),
	};
	html = replacePlaceholder(
		html,
		'PANEL_SETTINGS',
		`<script type="application/json" id="${ADMIN_SETTINGS_ELEMENT_ID}">${scriptSafeJson(settings)}</script>`,
	);

	return html;
}

/**
 * Normalize an admin UI mount path: empty / undefined / '/' → '/' (root, no basename);
 * otherwise exactly one leading slash and no trailing slash (e.g. 'admin' and '/admin/'
 * both become '/admin').
 */
export function normalizePanelPath(input: string | undefined | null): string {
	const trimmed = (input ?? '').trim();
	if (!trimmed || trimmed === '/') {
		return '/';
	}
	return `/${trimmed.replace(/^\/+/, '').replace(/\/+$/, '')}`;
}
