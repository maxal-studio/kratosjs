import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

/**
 * `@redis/client` is an optional peer: apps on the database driver never install it. The core
 * barrel loads without it; only `jobs({ driver: { driver: 'redis' } })` needs it, and says so.
 */
vi.mock('@redis/client', () => {
	const error = new Error("Cannot find package '@redis/client'") as Error & { code: string };
	error.code = 'ERR_MODULE_NOT_FOUND';
	throw error;
});

const ROOT = path.resolve(__dirname, '..', '..');
const DIST_INDEX = path.join(ROOT, 'dist', 'index.js');

describe('@redis/client is optional', () => {
	it('the barrel loads; a panel on the redis driver fails to start naming the package', async () => {
		const kratos = await import('../../src/index');
		const { InMemoryHttpAdapter } = await import('../../src/http/testing');
		const job = kratos.defineJob({ name: 'r', handle: async () => undefined });
		const panel = kratos.Panel.make('admin')
			.httpAdapter(new InMemoryHttpAdapter())
			.adminClient(false)
			.jobs({ driver: { driver: 'redis', url: 'redis://127.0.0.1:1' }, jobs: [job] });
		await expect(panel.start(0)).rejects.toThrow(/npm install @redis\/client/);
	});

	it.skipIf(!fs.existsSync(DIST_INDEX))(
		'dist/index.js loads in Node without @redis/client (run `npx tsc` first)',
		() => {
			const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-no-redis-'));
			try {
				const hooks = path.join(dir, 'no-redis.cjs');
				fs.writeFileSync(
					hooks,
					"require('node:module').registerHooks({ resolve(s, c, next) { if (s === '@redis/client') { const e = new Error('Cannot find package ' + s); e.code = 'ERR_MODULE_NOT_FOUND'; throw e; } return next(s, c); } });\n",
				);
				const script = path.join(dir, 'app.cjs');
				fs.writeFileSync(
					script,
					`const k = require(${JSON.stringify(DIST_INDEX)});\nconsole.log(JSON.stringify({ panel: typeof k.Panel, defineJob: typeof k.defineJob }));\n`,
				);
				const out = execFileSync(process.execPath, ['--require', hooks, script], {
					cwd: dir,
					encoding: 'utf8',
				});
				expect(JSON.parse(out.trim().split('\n').pop()!)).toEqual({ panel: 'function', defineJob: 'function' });
			} finally {
				fs.rmSync(dir, { recursive: true, force: true });
			}
		},
		30_000,
	);
});
