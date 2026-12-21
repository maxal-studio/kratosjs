import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Wave 6: no published package said which Node it needs. Every package declares
 * `engines.node >=22.17.0`, the floor of MikroORM 7 (`@mikro-orm/core` engines), which core and
 * every app it scaffolds depend on.
 */
const root = path.resolve(__dirname, '..');
const PACKAGES = [
	'package.json',
	'packages/kratosjs-react/package.json',
	'packages/kratosjs-express/package.json',
	'packages/kratosjs-fastify/package.json',
	'packages/kratosjs-hapi/package.json',
	'packages/kratosjs-koa/package.json',
	'packages/kratosjs-nestjs/package.json',
	'packages/kratosjs-cli/package.json',
	'packages/kratosjs-skill/package.json',
];
const read = (file: string) => JSON.parse(readFileSync(path.join(root, file), 'utf8'));
const version = (range: string) => (/(\d+)\.(\d+)\.(\d+)/.exec(range) ?? []).slice(1).map(Number);

describe('engines.node (wave 6)', () => {
	it.each(PACKAGES)('%s needs Node >=22.17.0', file => {
		const pkg = read(file);
		expect(pkg.private).not.toBe(true);
		expect(pkg.engines?.node).toBe('>=22.17.0');
	});

	it("is not below MikroORM's own floor", () => {
		const require = createRequire(path.join(root, 'package.json'));
		const mikro = JSON.parse(readFileSync(require.resolve('@mikro-orm/core/package.json'), 'utf8'));
		const [major, minor, patch] = version(mikro.engines.node);
		const [ourMajor, ourMinor, ourPatch] = version(read('package.json').engines.node);
		expect(ourMajor * 1e6 + ourMinor * 1e3 + ourPatch).toBeGreaterThanOrEqual(major * 1e6 + minor * 1e3 + patch);
	});
});
