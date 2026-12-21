import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Gamnoid #26: the core barrel loaded the S3 adapter, which imported `@aws-sdk/client-s3` and
// `@aws-sdk/s3-request-presigner` at load time. Both are optional peers (pnpm does not install
// them), so `import { Panel } from '@maxal_studio/kratosjs'` failed in apps without S3. Here
// both packages are unresolvable, as in such an app: the barrel must load, and only using the
// S3 adapter fails, with a message naming both packages.

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const DIST_INDEX = path.join(ROOT, 'dist', 'index.js');
const FAILURE = /@aws-sdk\/client-s3.*@aws-sdk\/s3-request-presigner/;

function missing(name: string): never {
	const error = new Error(`Cannot find package '${name}'`) as Error & { code: string };
	error.code = 'ERR_MODULE_NOT_FOUND';
	throw error;
}

vi.mock('@aws-sdk/client-s3', () => missing('@aws-sdk/client-s3'));
vi.mock('@aws-sdk/s3-request-presigner', () => missing('@aws-sdk/s3-request-presigner'));

const temp: string[] = [];
afterEach(() => {
	for (const dir of temp.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('optional peers (Gamnoid #26)', () => {
	it('loads the core barrel without the AWS SDK; the S3 adapter rejects on use, naming both packages', async () => {
		const kratos = await import('../src/index');
		expect(typeof kratos.Panel).toBe('function');

		const adapter = new kratos.S3MediaAdapter({
			name: 's3',
			bucket: 'bucket',
			region: 'eu-west-1',
			uploadPath: 'uploads',
		});
		await expect(adapter.upload(Buffer.from('x'), { filename: 'a.png' })).rejects.toThrow(FAILURE);
		await expect(adapter.getUrl('uploads/a.png')).rejects.toThrow(FAILURE);
		await expect(adapter.getClient()).rejects.toThrow(FAILURE);
	});

	// The published build, in plain Node (CommonJS, as apps load it), with a resolve hook that
	// makes `@aws-sdk/*` unresolvable for both require() and import().
	it.skipIf(!fs.existsSync(DIST_INDEX))(
		'dist/index.js loads in Node without the AWS SDK; the adapter rejects on use (run `npx tsc` first)',
		() => {
			const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-optional-peers-'));
			temp.push(dir);
			const hooks = path.join(dir, 'no-aws-sdk.cjs');
			fs.writeFileSync(
				hooks,
				"require('node:module').registerHooks({\n" +
					'\tresolve(specifier, context, next) {\n' +
					"\t\tif (specifier.startsWith('@aws-sdk/')) {\n" +
					'\t\t\tconst error = new Error(`Cannot find package ${specifier}`);\n' +
					"\t\t\terror.code = 'ERR_MODULE_NOT_FOUND';\n" +
					'\t\t\tthrow error;\n' +
					'\t\t}\n' +
					'\t\treturn next(specifier, context);\n' +
					'\t},\n' +
					'});\n',
			);
			const script = path.join(dir, 'app.cjs');
			fs.writeFileSync(
				script,
				`const kratos = require(${JSON.stringify(DIST_INDEX)});\n` +
					"const adapter = new kratos.S3MediaAdapter({ name: 's3', bucket: 'b', region: 'eu-west-1', uploadPath: 'uploads' });\n" +
					"adapter.upload(Buffer.from('x'), { filename: 'a.png' }).then(\n" +
					"\t() => console.log(JSON.stringify({ panel: typeof kratos.Panel, upload: 'resolved' })),\n" +
					'\terror => console.log(JSON.stringify({ panel: typeof kratos.Panel, upload: error.message })),\n' +
					');\n',
			);
			const out = execFileSync(process.execPath, ['--require', hooks, script], { cwd: dir, encoding: 'utf8' });
			const result = JSON.parse(out.trim().split('\n').pop()!);
			expect(result.panel).toBe('function');
			expect(result.upload).toMatch(FAILURE);
		},
		30_000,
	);

	it('the published types name no @aws-sdk module (apps without the SDK type-check with skipLibCheck: false)', () => {
		// Every @aws-sdk import in src is type-only, and in one file
		const importers: string[] = [];
		const walk = (dir: string): void => {
			for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
				const full = path.join(dir, entry.name);
				if (entry.isDirectory()) walk(full);
				else if (/\.tsx?$/.test(entry.name)) {
					const text = fs.readFileSync(full, 'utf8');
					for (const line of text.split('\n')) {
						if (/^\s*(import|export)\b.*['"]@aws-sdk\//.test(line))
							importers.push(`${path.relative(SRC, full)}: ${line.trim()}`);
					}
				}
			}
		};
		walk(SRC);
		expect(importers.length).toBeGreaterThan(0);
		expect(importers.filter(line => !/^\S+: import type /.test(line))).toEqual([]);

		// ...and the declarations emitted for it reference none
		const file = path.join(SRC, 'adapters', 'media', 'S3MediaAdapter.ts');
		const emitted: string[] = [];
		const program = ts.createProgram([file], {
			declaration: true,
			emitDeclarationOnly: true,
			module: ts.ModuleKind.NodeNext,
			moduleResolution: ts.ModuleResolutionKind.NodeNext,
			target: ts.ScriptTarget.ES2020,
			strict: true,
			skipLibCheck: true,
			noEmitOnError: false,
		});
		const result = program.emit(undefined, (fileName, contents) => {
			if (fileName.endsWith('S3MediaAdapter.d.ts')) emitted.push(contents);
		});
		expect(result.emitSkipped).toBe(false);
		expect(emitted).toHaveLength(1);
		expect(emitted[0]).not.toMatch(/(from\s*|import\(\s*)['"]@aws-sdk\//);
		expect(emitted[0]).toContain('getClient<TClient = S3ClientLike>(): Promise<TClient>;');
	}, 60_000);
});
