// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error — plain .mjs build script, no types
import { rewriteDist } from '../../scripts/esm-extensions.mjs';

// KJS-17: dist must use full relative specifiers so plain Node can load it.
describe('esm-extensions build step', () => {
	let dir: string;
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	function write(rel: string, content: string) {
		const file = path.join(dir, rel);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, content);
	}

	it('adds .js to files and /index.js to folders, in .js and .d.ts', async () => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-esm-'));
		write('views/hydrate.js', 'export const hydrate = 1;\n');
		write('utils/index.js', 'export const util = 2;\n');
		write(
			'views/index.js',
			"export { hydrate } from './hydrate';\nexport * from '../utils';\nimport('./hydrate');\nimport React from 'react';\n",
		);
		write('views/index.d.ts', "export { hydrate } from './hydrate';\n");

		rewriteDist(dir);

		const js = fs.readFileSync(path.join(dir, 'views/index.js'), 'utf8');
		expect(js).toContain("from './hydrate.js'");
		expect(js).toContain("export * from '../utils/index.js'");
		expect(js).toContain("import('./hydrate.js')");
		expect(js).toContain("from 'react'");
		expect(fs.readFileSync(path.join(dir, 'views/index.d.ts'), 'utf8')).toContain("from './hydrate.js'");

		// The rewritten module loads in Node
		const mod = await import(path.join(dir, 'views/index.js'));
		expect(mod.hydrate).toBe(1);
		expect(mod.util).toBe(2);
	});

	it('is idempotent and leaves full specifiers alone', () => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-esm-'));
		write('a.js', 'export const a = 1;\n');
		write('b.js', "export { a } from './a.js';\n");
		expect(rewriteDist(dir)).toBe(0);
	});
});
