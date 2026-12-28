import type { EnvironmentModuleNode, ViteDevServer } from 'vite';

/** `import css from './a.css?inline'` and the like give the code a value, not the page a style. */
const NOT_A_STYLE = /[?&](?:inline|url|raw)\b/;

/**
 * The URLs of the stylesheets `entries` load, in import order (development only). Vite adds
 * CSS with a script, so a page without client JavaScript needs `<link>`s. Follows static
 * imports only: an entry also imports every page lazily (`import.meta.glob`), whose CSS does
 * not belong to the page shown.
 */
export async function collectSsrCss(vite: ViteDevServer, entries: string[]): Promise<string[]> {
	const { isCSSRequest } = await import('vite');
	const environment = vite.environments.ssr;
	const base = vite.config.base.replace(/\/$/, '');
	const css = new Set<string>();
	const seen = new Set<EnvironmentModuleNode>();

	const walk = async (node: EnvironmentModuleNode | undefined): Promise<void> => {
		if (!node || seen.has(node)) return;
		seen.add(node);
		if (isCSSRequest(node.url)) {
			if (!NOT_A_STYLE.test(node.url)) css.add(`${base}${node.url}`);
			return;
		}
		if (!node.transformResult) {
			// A virtual module is requested by its id (`\0…`)
			await environment.transformRequest(node.id?.startsWith('\0') ? node.id : node.url).catch(() => null);
		}
		const result = node.transformResult;
		if (!result) return;
		const statically = new Set(result.deps);
		const lazily = new Set(result.dynamicDeps);
		for (const imported of node.importedModules) {
			if (statically.has(imported.url) || !lazily.has(imported.url)) await walk(imported);
		}
	};

	for (const entry of entries) {
		await environment.transformRequest(entry);
		await walk(await environment.moduleGraph.getModuleByUrl(entry));
	}
	return [...css];
}
