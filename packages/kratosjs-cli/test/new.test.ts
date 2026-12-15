import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runNew } from '../src/commands/new';
import { ADAPTERS, ADAPTER_KEYS } from '../src/adapters';
import { toKebabCase } from '../src/render';

// KJS-06 (one test per --http adapter) and KJS-15 (non-empty folders).

let cwd: string;
let errors: string[];

class ExitError extends Error {
	constructor(readonly code: number | undefined) {
		super(`process.exit(${code})`);
	}
}

beforeEach(() => {
	cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-cli-'));
	errors = [];
	vi.spyOn(process, 'cwd').mockReturnValue(cwd);
	vi.spyOn(console, 'log').mockImplementation(() => {});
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

function read(...parts: string[]): string {
	return fs.readFileSync(path.join(cwd, ...parts), 'utf8');
}

describe('kratosjs new --http', () => {
	for (const key of ADAPTER_KEYS) {
		it(`--http ${key} depends on and wires ${ADAPTERS[key].packageName} only`, async () => {
			await runNew('app', { driver: 'sqlite', http: key, install: false });

			const pkg = JSON.parse(read('app', 'package.json'));
			expect(pkg.dependencies[ADAPTERS[key].packageName]).toBeDefined();
			for (const other of ADAPTER_KEYS.filter(k => k !== key)) {
				expect(pkg.dependencies[ADAPTERS[other].packageName]).toBeUndefined();
			}

			const index = read('app', 'src', 'panel.ts');
			expect(index).toContain(ADAPTERS[key].adapterImport);
			expect(index).toContain(`.httpAdapter(${ADAPTERS[key].adapterNew})`);
			for (const other of ADAPTER_KEYS.filter(k => k !== key)) {
				expect(index).not.toContain(ADAPTERS[other].packageName);
			}
		});
	}

	it('wires health checks and a graceful shutdown', async () => {
		await runNew('app', { driver: 'sqlite', http: 'express', install: false });
		expect(read('app', 'src', 'panel.ts')).toContain('.health()');
		const index = read('app', 'src', 'index.ts');
		expect(index).toContain('panel.enableShutdownHooks()');
		expect(index.indexOf('enableShutdownHooks')).toBeLessThan(index.indexOf('panel.start('));
	});

	it('rejects an unknown adapter', async () => {
		await expect(runNew('app', { driver: 'sqlite', http: 'nope', install: false })).rejects.toThrow(ExitError);
		expect(errors.join('\n')).toMatch(/Unknown HTTP adapter "nope"/);
	});
});

describe('kratosjs new into a folder that has files', () => {
	function existing() {
		fs.mkdirSync(path.join(cwd, 'app'));
		fs.writeFileSync(path.join(cwd, 'app', 'CLAUDE.md'), 'notes');
		fs.writeFileSync(path.join(cwd, 'app', 'README.md'), 'my readme');
	}

	it('refuses by default and names --merge and --force', async () => {
		existing();
		await expect(runNew('app', { driver: 'sqlite', http: 'fastify', install: false })).rejects.toThrow(ExitError);
		expect(errors.join('\n')).toMatch(/--merge/);
		expect(errors.join('\n')).toMatch(/--force/);
		expect(fs.existsSync(path.join(cwd, 'app', 'package.json'))).toBe(false);
	});

	it('--merge keeps existing files and adds the rest', async () => {
		existing();
		await runNew('app', { driver: 'sqlite', http: 'fastify', install: false, merge: true });
		expect(read('app', 'CLAUDE.md')).toBe('notes');
		expect(read('app', 'README.md')).toBe('my readme');
		expect(read('app', 'src', 'panel.ts')).toContain('FastifyAdapter');
	});

	it('--force overwrites the files the scaffold writes, and keeps the others', async () => {
		existing();
		await runNew('app', { driver: 'sqlite', http: 'koa', install: false, force: true });
		expect(read('app', 'CLAUDE.md')).toBe('notes');
		expect(read('app', 'README.md')).not.toBe('my readme');
	});

	it('refuses --merge together with --force', async () => {
		await expect(
			runNew('app', { driver: 'sqlite', http: 'koa', install: false, merge: true, force: true }),
		).rejects.toThrow(ExitError);
	});

	it('"." scaffolds into the current folder, named after it', async () => {
		fs.writeFileSync(path.join(cwd, 'CLAUDE.md'), 'notes');
		await runNew('.', { driver: 'sqlite', http: 'hapi', install: false, merge: true });
		const pkg = JSON.parse(read('package.json'));
		expect(pkg.name).toBe(toKebabCase(path.basename(cwd)));
		expect(read('src', 'panel.ts')).toContain('HapiAdapter');
		expect(read('CLAUDE.md')).toBe('notes');
	});
});
