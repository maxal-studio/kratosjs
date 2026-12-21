import pc from 'picocolors';
import { renderTemplateTree, templatePath } from '../render';

/**
 * Scaffold the standard KratosJs admin client entry (index.html, vite config,
 * src/admin/main.tsx, src/vite-env.d.ts) into an existing app. Idempotent: never overwrites.
 * The views client (views.html, vite.views.config.mts, src/views/) is scaffolded by
 * panel.start() in development.
 */
export async function runInit(): Promise<void> {
	const cwd = process.cwd();
	const result = renderTemplateTree(templatePath('admin-client'), cwd, {});

	if (result.created.length > 0) {
		console.log(pc.green('Created admin client files:'));
		for (const file of result.created) {
			console.log(`  ${pc.green('+')} ${file}`);
		}
	}

	if (result.skipped.length > 0) {
		console.log(pc.dim('Already present (skipped):'));
		for (const file of result.skipped) {
			console.log(`  ${pc.dim('-')} ${file}`);
		}
	}

	if (result.created.length === 0 && result.skipped.length === 0) {
		console.log(pc.dim('No files to scaffold.'));
	}

	console.log('');
	console.log('Ensure these dev dependencies are installed in your app:');
	console.log(pc.dim('  @maxal_studio/kratosjs-react react react-dom react-hook-form'));
	console.log(pc.dim("  (and vite for the views build; the admin client builds with KratosJs's own vite)"));
	console.log('');
	console.log('Recommended package.json scripts:');
	console.log(pc.dim('  "dev": "tsx watch src/index.ts"'));
	console.log(pc.dim('  "build": "npm run build:server && npm run build:admin && npm run build:views"'));
	console.log(pc.dim('  "build:server": "tsc"'));
	console.log(pc.dim('  "build:admin": "kratosjs-build-admin"'));
	console.log(
		pc.dim(
			'  "build:views": "vite build -c vite.views.config.mts && vite build -c vite.views.config.mts --ssr src/views/entry-server.tsx"',
		),
	);
	console.log(pc.dim('  "start": "NODE_ENV=production node dist/index.js"'));
	console.log(pc.dim('Without server-rendered views (panel.views(false)), leave out build:views.'));
}
