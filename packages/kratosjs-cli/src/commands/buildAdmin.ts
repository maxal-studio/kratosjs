import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import pc from 'picocolors';

export interface BuildAdminOptions {
	/** Output folder, relative to the app (default: the vite config's, `dist/admin-client`). */
	outDir?: string;
	/** Vite config file, relative to the app; `false` (`--no-config`) builds with the defaults. */
	config?: string | false;
}

interface CoreBuilder {
	buildAdminClient(options: {
		root: string;
		outDir?: string;
		configFile?: string | false;
	}): Promise<{ outDir: string }>;
}

function fail(message: string): never {
	console.error(pc.red(`✖ ${message}`));
	process.exit(1);
}

/**
 * `kratosjs build-admin`: build the admin client for production with the app's KratosJs, whose
 * own vite and @vitejs/plugin-react do the build (Gamnoid #34), so the app needs neither.
 * Plugin clients are composed into `virtual:kratos-client` as in development.
 */
export async function runBuildAdmin(options: BuildAdminOptions = {}): Promise<void> {
	const cwd = process.cwd();
	let corePackageJson: string;
	try {
		corePackageJson = createRequire(path.join(cwd, 'package.json')).resolve('@maxal_studio/kratosjs/package.json');
	} catch {
		fail('@maxal_studio/kratosjs is not installed here: run `kratosjs build-admin` in the root of a KratosJs app.');
	}
	const builder = path.join(path.dirname(corePackageJson), 'vite', 'buildAdmin.mjs');
	if (!fs.existsSync(builder)) {
		fail(
			'This app\'s @maxal_studio/kratosjs has no admin builder (added in 5.0). Upgrade it, or run "vite build".',
		);
	}

	// An absolute path, not a URL: this package compiles to CommonJS, where import() becomes
	// require() of an ES module. The CLI already needs that at startup (commander 15 and
	// @inquirer/prompts are ESM-only; commander requires Node >= 22.12, where it is on by
	// default). The builder's static graph must stay free of top-level await (vite itself is
	// imported lazily inside buildAdminClient).
	const { buildAdminClient } = (await import(builder)) as CoreBuilder;
	const { outDir } = await buildAdminClient({
		root: cwd,
		...(options.outDir ? { outDir: options.outDir } : {}),
		...(options.config !== undefined ? { configFile: options.config } : {}),
	});
	console.log(pc.green(`Admin client built in ${outDir}`));
}
