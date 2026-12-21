import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runBuildAdmin } from '../src/commands/buildAdmin';
import { runNew } from '../src/commands/new';

// Gamnoid #34: `kratosjs build-admin` builds the admin client with the app's KratosJs (its
// own vite and plugin-react), so the app needs no vite for the admin build.

let cwd: string;
let logs: string[];
let errors: string[];

class ExitError extends Error {
	constructor(readonly code: number | undefined) {
		super(`process.exit(${code})`);
	}
}

beforeEach(() => {
	cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-cli-build-admin-')));
	logs = [];
	errors = [];
	vi.spyOn(process, 'cwd').mockReturnValue(cwd);
	vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
		logs.push(args.join(' '));
	});
	vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
		errors.push(args.join(' '));
	});
	vi.spyOn(process, 'exit').mockImplementation((code?: number | string | null) => {
		throw new ExitError(code as number);
	});
});

afterEach(() => {
	vi.restoreAllMocks();
	fs.rmSync(cwd, { recursive: true, force: true });
});

function write(file: string, content: string): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, content);
}

/** An installed core whose buildAdminClient() records the options it was called with. */
function fakeCore(withBuilder = true): string {
	const core = path.join(cwd, 'node_modules', '@maxal_studio', 'kratosjs');
	write(path.join(cwd, 'package.json'), '{"name":"app","private":true}');
	write(
		path.join(core, 'package.json'),
		JSON.stringify({ name: '@maxal_studio/kratosjs', exports: { './package.json': './package.json' } }),
	);
	if (withBuilder) {
		write(
			path.join(core, 'vite', 'buildAdmin.mjs'),
			"import fs from 'fs';\nimport path from 'path';\n" +
				'export async function buildAdminClient(options) {\n' +
				"\tfs.writeFileSync(path.join(options.root, 'called.json'), JSON.stringify(options));\n" +
				"\treturn { outDir: path.join(options.root, options.outDir ?? 'dist/admin-client') };\n}\n",
		);
	}
	return core;
}

const called = () => JSON.parse(fs.readFileSync(path.join(cwd, 'called.json'), 'utf8'));

describe('kratosjs build-admin', () => {
	it("runs the app's KratosJs builder with the options", async () => {
		fakeCore();
		await runBuildAdmin({ outDir: 'build/ui', config: 'vite.admin.mts' });
		expect(called()).toEqual({ root: cwd, outDir: 'build/ui', configFile: 'vite.admin.mts' });
		expect(logs.join('\n')).toContain(path.join(cwd, 'build', 'ui'));

		await runBuildAdmin({ config: false });
		expect(called()).toEqual({ root: cwd, configFile: false });
	});

	it('refuses without KratosJs, and with a KratosJs older than 5.0', async () => {
		write(path.join(cwd, 'package.json'), '{"name":"app","private":true}');
		await expect(runBuildAdmin({})).rejects.toThrow(ExitError);
		expect(errors.join('\n')).toMatch(/@maxal_studio\/kratosjs/);

		fakeCore(false);
		errors = [];
		await expect(runBuildAdmin({})).rejects.toThrow(ExitError);
		expect(errors.join('\n')).toMatch(/5\.0/);
	});

	it('new apps build the admin client with KratosJs, from a vite.config without a vite import', async () => {
		await runNew('app', { driver: 'sqlite', http: 'express', install: false });
		const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'app', 'package.json'), 'utf8'));
		expect(pkg.scripts['build:admin']).toBe('kratosjs-build-admin');
		const viteConfig = fs.readFileSync(path.join(cwd, 'app', 'vite.config.mts'), 'utf8');
		expect(viteConfig).not.toMatch(/from 'vite'/);
		expect(viteConfig).toContain('export default kratosAdminVite();');
	});
});
