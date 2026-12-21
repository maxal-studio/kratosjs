import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runNew } from '../src/commands/new';
import { runMakeResource } from '../src/commands/make';

// `kratosjs make resource <Name>` writes an entity + resource pair in the app's conventions.

let cwd: string;
let logs: string[];
let errors: string[];

class ExitError extends Error {
	constructor(readonly code: number | undefined) {
		super(`process.exit(${code})`);
	}
}

beforeEach(() => {
	cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-cli-make-'));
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

async function app(options: { driver: string; id?: string }): Promise<void> {
	await runNew('.', { http: 'express', install: false, ...options });
	logs = [];
}

const read = (...parts: string[]) => fs.readFileSync(path.join(cwd, ...parts), 'utf8');

describe('kratosjs make resource', () => {
	it('writes src/entities/<Name>.ts and src/resources/<Name>Resource.ts and says where to register them', async () => {
		await app({ driver: 'sqlite' });
		await runMakeResource('blog post');

		const entity = read('src', 'entities', 'BlogPost.ts');
		expect(entity).toContain("name: 'BlogPost'");
		expect(entity).toContain("id: { type: 'number', primary: true, autoincrement: true }");
		expect(entity).toContain('export const BlogPost = new EntitySchema<IBlogPost>');

		const resource = read('src', 'resources', 'BlogPostResource.ts');
		expect(resource).toContain("import { BlogPost } from '../entities/BlogPost';");
		expect(resource).toContain("static slug = 'blog-posts';");
		expect(resource).toContain('static entity = BlogPost;');
		expect(resource).toContain("static pluralLabel = 'Blog Posts';");

		const out = logs.join('\n');
		expect(out).toContain('src/entities/index.ts');
		expect(out).toContain('src/panel.ts');
		expect(out).toContain('BlogPostResource');
		expect(out).toContain('npm run migration:create');
	});

	it('follows the app: UUID keys and MongoDB ids', async () => {
		await app({ driver: 'postgresql', id: 'uuid' });
		await runMakeResource('Tag');
		expect(read('src', 'entities', 'Tag.ts')).toContain(
			"id: { type: 'uuid', primary: true, defaultRaw: 'gen_random_uuid()', onCreate: () => randomUUID() }",
		);
		fs.rmSync(path.join(cwd), { recursive: true, force: true });
		fs.mkdirSync(cwd);

		await app({ driver: 'mongo' });
		await runMakeResource('Tag');
		expect(read('src', 'entities', 'Tag.ts')).toContain("_id: { type: 'ObjectId', primary: true }");
		expect(logs.join('\n')).not.toContain('migration:create');
	});

	it('refuses --id uuid in a MongoDB app, as `new` does (Gamnoid #23)', async () => {
		await app({ driver: 'mongo' });
		await expect(runMakeResource('Tag', { id: 'uuid' })).rejects.toThrow(ExitError);
		expect(errors.join('\n')).toMatch(/--id uuid is for SQL databases/);
		expect(fs.existsSync(path.join(cwd, 'src', 'entities', 'Tag.ts'))).toBe(false);
	});

	it('generates entities that type-check against MikroORM without an `as any` cast (Gamnoid #22)', async () => {
		const repoModules = path.resolve(__dirname, '..', '..', '..', 'node_modules');
		for (const [driver, id] of [
			['sqlite', 'increment'],
			['postgresql', 'uuid'],
			['mysql', 'uuid'],
			['mongo', 'increment'],
		]) {
			fs.rmSync(cwd, { recursive: true, force: true });
			fs.mkdirSync(cwd);
			await app({ driver, id });
			await runMakeResource('Tag');
			const entities = ['src/entities/User.ts', 'src/entities/Tag.ts'];
			for (const file of entities)
				expect([driver, file, read(file)]).toEqual([driver, file, expect.not.stringContaining('as any')]);
			fs.symlinkSync(repoModules, path.join(cwd, 'node_modules'), 'dir');
			const args = [
				'--noEmit',
				'--strict',
				'--skipLibCheck',
				'--module',
				'NodeNext',
				'--moduleResolution',
				'NodeNext',
			];
			execFileSync(path.join(repoModules, '.bin', 'tsc'), [...args, '--target', 'ES2020', ...entities], { cwd });
		}
	}, 60_000);

	it('never overwrites existing files', async () => {
		await app({ driver: 'sqlite' });
		fs.writeFileSync(path.join(cwd, 'src', 'entities', 'Tag.ts'), 'mine');
		await expect(runMakeResource('Tag')).rejects.toThrow(ExitError);
		expect(errors.join('\n')).toMatch(/already exists/);
		expect(read('src', 'entities', 'Tag.ts')).toBe('mine');
		expect(fs.existsSync(path.join(cwd, 'src', 'resources', 'TagResource.ts'))).toBe(false);
	});

	it('refuses outside an app', async () => {
		await expect(runMakeResource('Tag')).rejects.toThrow(ExitError);
		expect(errors.join('\n')).toMatch(/package\.json/);
	});
});
