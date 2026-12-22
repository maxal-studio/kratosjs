import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain ESM module without its own declaration file next to it
import { buildAdminClient, kratosAdminVite } from '../vite/index.mjs';

/**
 * Gamnoid (5.0.0, E0): under pnpm an app that does not depend on `react-hook-form` itself has
 * it only next to kratosjs-react (`.pnpm/<kratosjs-react>/node_modules/react-hook-form`, a peer
 * pnpm installs there). `resolve.dedupe` resolved it from the app root, so the production build
 * failed: "failed to resolve import react-hook-form from …/kratosjs-react/…". A shared id the
 * app cannot resolve is now aliased to the copy kratosjs-react resolves, so there is still one.
 */
function write(file: string, content: string) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, content);
}

function pkg(dir: string, name: string, main: string, extra: Record<string, unknown> = {}) {
	write(
		path.join(dir, 'package.json'),
		JSON.stringify({ name, version: '1.0.0', type: 'module', main: 'index.js', ...extra }),
	);
	write(path.join(dir, 'index.js'), main);
}

/** An app laid out as pnpm installs it: kratosjs-react's peer lives only in its .pnpm folder. */
function pnpmApp(): string {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-pnpm-')));
	const store = path.join(root, 'node_modules', '.pnpm', '@maxal_studio+kratosjs-react@5.0.0', 'node_modules');
	pkg(
		path.join(store, '@maxal_studio', 'kratosjs-react'),
		'@maxal_studio/kratosjs-react',
		"import { useForm } from 'react-hook-form';\nexport const form = useForm();\n",
		{ peerDependencies: { 'react-hook-form': '^7.0.0' } },
	);
	pkg(path.join(store, 'react-hook-form'), 'react-hook-form', "export const useForm = () => 'rhf-from-the-store';\n");
	fs.mkdirSync(path.join(root, 'node_modules', '@maxal_studio'), { recursive: true });
	fs.symlinkSync(
		path.join(store, '@maxal_studio', 'kratosjs-react'),
		path.join(root, 'node_modules', '@maxal_studio', 'kratosjs-react'),
		'dir',
	);
	write(
		path.join(root, 'package.json'),
		JSON.stringify({ name: 'app', type: 'module', dependencies: { '@maxal_studio/kratosjs-react': '5.0.0' } }),
	);
	write(
		path.join(root, 'index.html'),
		'<!doctype html><html><body><script type="module" src="/main.js"></script></body></html>',
	);
	write(path.join(root, 'main.js'), "import { form } from '@maxal_studio/kratosjs-react';\nconsole.log(form);\n");
	return root;
}

describe('kratosjs-build-admin under pnpm', () => {
	it('builds when react-hook-form is installed only next to kratosjs-react', async () => {
		const root = pnpmApp();
		const { outDir } = await buildAdminClient({ root, logLevel: 'silent' });
		const assets = fs.readdirSync(path.join(outDir, 'assets')).filter(file => file.endsWith('.js'));
		const code = assets.map(file => fs.readFileSync(path.join(outDir, 'assets', file), 'utf8')).join('\n');
		expect(code).toContain('rhf-from-the-store');
	}, 60_000);

	it('keeps deduping from the app root what the app installs itself', () => {
		const root = pnpmApp();
		pkg(path.join(root, 'node_modules', 'react'), 'react', 'export default {};\n');
		const resolve = kratosAdminVite({ root }).resolve;
		expect(resolve.dedupe).toEqual(['react']);
		expect(resolve.alias).toEqual([
			{
				find: /^react-hook-form(?=\/|$)/,
				replacement: fs.realpathSync(
					path.join(
						root,
						'node_modules',
						'.pnpm',
						'@maxal_studio+kratosjs-react@5.0.0',
						'node_modules',
						'react-hook-form',
					),
				),
			},
		]);
	});
});
