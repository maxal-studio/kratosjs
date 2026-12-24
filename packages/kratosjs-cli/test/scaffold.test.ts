import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runNew, type NewCommandOptions } from '../src/commands/new';
import { runInit } from '../src/commands/init';

// What `kratosjs new` writes into an app, file by file (the 4.0 scaffold fixes).

let cwd: string;
let logs: string[];
let errors: string[];

class ExitError extends Error {
	constructor(readonly code: number | undefined) {
		super(`process.exit(${code})`);
	}
}

beforeEach(() => {
	cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-cli-'));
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

function read(...parts: string[]): string {
	return fs.readFileSync(path.join(cwd, 'app', ...parts), 'utf8');
}

function exists(...parts: string[]): boolean {
	return fs.existsSync(path.join(cwd, 'app', ...parts));
}

function pkg(): {
	scripts: Record<string, string>;
	dependencies: Record<string, string>;
	devDependencies: Record<string, string>;
} {
	return JSON.parse(read('package.json'));
}

/** Every generated file, as `relative path -> content` (binary files skipped). */
function allFiles(dir = path.join(cwd, 'app')): Record<string, string> {
	const out: Record<string, string> = {};
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) Object.assign(out, allFiles(full));
		else if (!entry.name.endsWith('.png'))
			out[path.relative(path.join(cwd, 'app'), full)] = fs.readFileSync(full, 'utf8');
	}
	return out;
}

async function scaffold(options: Partial<NewCommandOptions> = {}): Promise<void> {
	await runNew('app', { driver: 'sqlite', http: 'express', install: false, ...options });
}

describe('secrets and the seeded admin', () => {
	it('ships no secret fallback: .env.example is empty, the panel fails fast in production', async () => {
		await scaffold();
		for (const [file, content] of Object.entries(allFiles())) {
			expect([file, content.includes('your-secret-key')]).toEqual([file, false]);
			// 5.0: sessions, not JWTs
			expect([file, /JWT_SECRET|jwt:|EmailAuthProvider/.test(content)]).toEqual([file, false]);
		}
		expect(read('.env.example')).toMatch(
			/at least 32 random characters \(e\.g\. `openssl rand -hex 32`\)\nAUTH_SECRET=""/,
		);

		const panel = read('src', 'panel.ts');
		expect(panel).toContain('process.env.AUTH_SECRET');
		expect(panel).toMatch(/if \(isProduction\) \{\s*throw new Error\(/);
		expect(panel).toContain('secret: authSecret()');
	});

	it('configures 5.0 auth: entityUsers over the User entity, the default session guard', async () => {
		await scaffold();
		const panel = read('src', 'panel.ts');
		expect(panel).toContain("import { Panel, LocalMediaAdapter, entityUsers } from '@maxal_studio/kratosjs';");
		expect(panel).toMatch(/users: \{\s*default: entityUsers\(\{\s*entity: User,/);
		expect(panel).toContain('canSignIn: user => user.active');
		expect(read('vitest.config.ts')).toContain("AUTH_SECRET: 'test-only-secret-of-at-least-32-characters'");
	});

	it('writes a .env with a random 64-hex AUTH_SECRET (never overwriting one)', async () => {
		await scaffold();
		const secret = read('.env').match(/^AUTH_SECRET="([^"]*)"$/m)?.[1];
		expect(secret).toMatch(/^[0-9a-f]{64}$/);
		expect(read('.gitignore').split('\n')).toContain('.env');

		fs.writeFileSync(path.join(cwd, 'app', '.env'), 'AUTH_SECRET="mine"\n');
		await runNew('app', { driver: 'sqlite', http: 'express', install: false, force: true });
		expect(read('.env')).toBe('AUTH_SECRET="mine"\n');
		expect(logs.join('\n')).toContain('AUTH_SECRET is already set');
	});

	it('seeds from ADMIN_SEED_EMAIL / ADMIN_SEED_PASSWORD, never a built-in password', async () => {
		await scaffold();
		const seed = read('src', 'seedAdminUser.ts');
		expect(seed).toContain('process.env.ADMIN_SEED_EMAIL');
		expect(seed).toContain('process.env.ADMIN_SEED_PASSWORD');
		expect(seed).toMatch(/process\.env\.NODE_ENV === 'production'/);
		// A deploy that forgets NODE_ENV=production must not get a known password
		expect(seed).not.toMatch(/['"]password['"]/);
		expect(read('src', 'index.ts')).not.toContain('seed.password');
		expect(read('.env.example')).toContain('ADMIN_SEED_EMAIL');
		// .env gets a random admin password, different per app
		const password = read('.env').match(/^ADMIN_SEED_PASSWORD="([^"]*)"$/m)?.[1];
		expect(password).toMatch(/^[A-Za-z0-9_-]{16,}$/);
		expect(read('.env').match(/^ADMIN_SEED_EMAIL="([^"]*)"$/m)?.[1]).toBe('admin@example.com');
	});
});

describe('migrations for app entities', () => {
	for (const driver of ['sqlite', 'mysql', 'postgresql', 'mariadb']) {
		it(`${driver}: a shared mikro-orm config, a registered migration list, and the CLI scripts`, async () => {
			await scaffold({ driver });
			const config = read('src', 'mikro-orm.config.ts');
			expect(config).toContain("pathTs: 'src/migrations'");
			expect(config).toContain("path: 'dist/migrations'");
			expect(config).toContain('entities');
			expect(config).toContain("import 'dotenv/config'");

			expect(read('src', 'migrations', 'index.ts')).toMatch(/export const migrations/);
			const panel = read('src', 'panel.ts');
			expect(panel).toContain("import ormConfig from './mikro-orm.config'");
			expect(panel).toContain('.registerMigrations(migrations)');
			expect(panel).toMatch(/migrate: true,[\s\S]*updateSchema: !isProduction/);

			const { scripts, dependencies, devDependencies } = pkg();
			expect(scripts['migration:create']).toBe('mikro-orm migration:create');
			expect(scripts['migration:up']).toBe('mikro-orm migration:up');
			expect(scripts['migration:down']).toBe('mikro-orm migration:down');
			expect(devDependencies['@mikro-orm/cli']).toBe('^7.2.14');
			expect(dependencies['@mikro-orm/migrations']).toBe('^7.2.14');
			expect(read('README.md')).toContain('npm run migration:create -- --initial');
			// The kratos_* auth tables come from KratosJs's own migration: never in the app's list
			expect(config).not.toMatch(/\.\.\.authEntities\(|import[^;]*authEntities/);
			expect(config).toContain('dropTables: false');
			expect(read('src', 'entities', 'index.ts')).not.toContain('authEntities');
			expect(read('README.md')).toContain('kratos_*');
			expect(read('README.md')).toContain('kratosjs-cli make job');
			expect(read('README.md')).toContain('npm run worker');
			expect(read('.env.example')).toContain('# JOBS_IN_PROCESS="false"');
			expect(read('.env.example')).toContain('# JOBS_CONCURRENCY="5"');
			expect(read('Dockerfile')).toContain('node dist/worker.js');
		});
	}

	it('mongo: keeps updateSchema and has no SQL migration setup', async () => {
		await scaffold({ driver: 'mongo' });
		expect(exists('src', 'mikro-orm.config.ts')).toBe(false);
		expect(read('README.md')).not.toContain('npm run worker'); // the scaffold has none on MongoDB
		expect(read('.env.example')).toContain('# REDIS_URL=');
		expect(read('.env.example')).not.toContain('JOBS_IN_PROCESS');
		expect(read('Dockerfile')).not.toContain('worker.js');
		expect(exists('src', 'migrations', 'index.ts')).toBe(false);
		expect(read('src', 'panel.ts')).toContain('updateSchema: true');
		const { scripts, devDependencies } = pkg();
		expect(scripts['migration:create']).toBeUndefined();
		expect(devDependencies['@mikro-orm/cli']).toBeUndefined();
	});
});

describe('Docker', () => {
	it('emits a two-stage Dockerfile and a .dockerignore', async () => {
		await scaffold();
		const dockerfile = read('Dockerfile');
		expect(dockerfile).toMatch(/FROM node:\S+ AS build/);
		expect(dockerfile).toContain('RUN npm run build');
		expect(dockerfile).toContain('ENV NODE_ENV=production');
		expect(dockerfile).toContain('USER node');
		expect(dockerfile).toContain('COPY --from=build --chown=node:node /app/dist ./dist');
		expect(dockerfile).toContain('CMD ["node", "dist/index.js"]');
		const ignore = read('.dockerignore').split('\n');
		for (const entry of ['node_modules', 'dist', '.env', 'uploads', 'uploads-private']) {
			expect(ignore).toContain(entry);
		}
	});
});

describe('uploads', () => {
	it('serves uploads from a relative URL and ignores the private folder', async () => {
		await scaffold();
		const panel = read('src', 'panel.ts');
		expect(panel).toContain("publicUrl: '/uploads'");
		expect(panel).not.toContain('http://localhost');
		expect(read('.gitignore').split('\n')).toEqual(expect.arrayContaining(['uploads', 'uploads-private']));
	});
});

describe('tsconfig', () => {
	it('resolves package subpath exports (node16+ module resolution)', async () => {
		await scaffold();
		const { compilerOptions } = JSON.parse(read('tsconfig.json'));
		expect(compilerOptions.module).toBe('nodenext');
		expect(compilerOptions.moduleResolution).toBe('nodenext');
	});
});

describe('production HTTP guidance', () => {
	it('comments a panel.http() block right after .httpAdapter()', async () => {
		await scaffold({ http: 'koa' });
		const panel = read('src', 'panel.ts');
		const block = panel.slice(panel.indexOf('.httpAdapter(new KoaAdapter())'));
		expect(block).toMatch(/^\.httpAdapter\(new KoaAdapter\(\)\)\n\t+\/\/ .*\n(\t+\/\/.*\n)*\t+\/\/ \.http\(\{/);
		expect(panel).toMatch(/\/\/ \t?trustProxy: 1,.*proxy/);
		expect(panel).toMatch(/\/\/ \t?cors: \{ origin: \[.*\], credentials: true \},.*origin/);
		expect(panel).toMatch(/\/\/ \t?bodyLimit: '1mb',.*default/);
	});
});

describe('tests and lint', () => {
	it('emits a vitest config, an API test, a flat eslint config and their scripts', async () => {
		await scaffold();
		expect(read('vitest.config.ts')).toContain("from 'vitest/config'");
		const test = read('test', 'api.test.ts');
		expect(test).toContain('createPanel().adminClient(false).views(false)');
		expect(test).toContain('panel.start(0)');
		expect(test).toContain("import { createTestClient } from '@maxal_studio/kratosjs/testing';");
		expect(test).toContain('client.login({ email, password })');
		expect(test).toContain('/users/list');
		expect(test).not.toContain('Bearer');
		expect(test).toContain('panel.stop()');
		expect(read('eslint.config.mjs')).toContain("from 'typescript-eslint'");

		const { scripts, devDependencies } = pkg();
		expect(scripts.test).toBe('vitest run');
		expect(scripts.lint).toBe('eslint .');
		for (const dep of ['vitest', 'eslint', '@eslint/js', 'typescript-eslint', 'globals']) {
			expect([dep, devDependencies[dep]]).toEqual([dep, expect.any(String)]);
		}
	});

	it('sqlite tests run against an in-memory database', async () => {
		await scaffold();
		expect(read('vitest.config.ts')).toContain("DATABASE_NAME: ':memory:'");
	});
});

describe('README and init', () => {
	it('README names the right flag, the /admin URL, the views build and auto-wired plugins', async () => {
		await scaffold();
		const readme = read('README.md');
		expect(readme).not.toMatch(/skipped `--install`/);
		expect(readme).toContain('http://localhost:3000/admin');
		expect(readme).not.toContain('register plugin client manifests here');
		expect(readme).toMatch(/views/i);
		expect(readme).toContain('virtual:kratos-client');
	});

	it('init recommends the build:views script', async () => {
		await runInit();
		const out = logs.join('\n');
		expect(out).toContain('"build": "npm run build:server && npm run build:admin && npm run build:views"');
		expect(out).toContain('"build:views"');
		expect(fs.existsSync(path.join(cwd, 'src', 'vite-env.d.ts'))).toBe(true);
	});
});

describe('--no-views and --id uuid', () => {
	it('--no-views scaffolds an API + admin app without the views client', async () => {
		await scaffold({ views: false });
		expect(exists('views.html')).toBe(false);
		expect(exists('vite.views.config.mts')).toBe(false);
		expect(exists('src', 'views')).toBe(false);
		const { scripts } = pkg();
		expect(scripts['build:views']).toBeUndefined();
		expect(scripts.build).toBe('npm run build:server && npm run build:admin');
		const panel = read('src', 'panel.ts');
		expect(panel).toContain('.views(false)');
		expect(panel).not.toContain('reply.view');
		expect(read('Dockerfile')).not.toContain('views');
	});

	it('views are on by default', async () => {
		await scaffold();
		expect(exists('views.html')).toBe(true);
		expect(exists('src', 'views', 'pages', 'Home.tsx')).toBe(true);
		expect(pkg().scripts.build).toBe('npm run build:server && npm run build:admin && npm run build:views');
		expect(read('src', 'panel.ts')).toContain("reply.view('Home'");
	});

	it('--id uuid gives the User entity a UUID primary key', async () => {
		await scaffold({ driver: 'mysql', id: 'uuid' });
		const user = read('src', 'entities', 'User.ts');
		expect(user).toContain(
			"id: { type: 'uuid', primary: true, defaultRaw: '(UUID())', ignoreSchemaChanges: ['default'], onCreate: () => randomUUID() }",
		);
		expect(user).toContain("import { randomUUID } from 'crypto';");
		expect(user).toMatch(/interface IUser \{\n\tid: string;/);
	});

	it('--id uuid also gives the key a database default, per driver, for native inserts (Gamnoid #23)', async () => {
		// MySQL/MariaDB: without ignoreSchemaChanges every schema diff re-emits the default
		// (MySQL 9.6 + MikroORM 7.2: `alter table … modify id varchar(36) … default (UUID())`)
		const expected: Record<string, string> = {
			postgresql:
				"id: { type: 'uuid', primary: true, defaultRaw: 'gen_random_uuid()', onCreate: () => randomUUID() }",
			mysql: "id: { type: 'uuid', primary: true, defaultRaw: '(UUID())', ignoreSchemaChanges: ['default'], onCreate: () => randomUUID() }",
			mariadb:
				"id: { type: 'uuid', primary: true, defaultRaw: '(UUID())', ignoreSchemaChanges: ['default'], onCreate: () => randomUUID() }",
			sqlite: "id: { type: 'uuid', primary: true, onCreate: () => randomUUID() }",
		};
		for (const [driver, idProp] of Object.entries(expected)) {
			fs.rmSync(path.join(cwd, 'app'), { recursive: true, force: true });
			await scaffold({ driver, id: 'uuid' });
			expect([driver, read('src', 'entities', 'User.ts')]).toEqual([driver, expect.stringContaining(idProp)]);
		}
	});

	it('--id defaults to an auto-increment number', async () => {
		await scaffold();
		const user = read('src', 'entities', 'User.ts');
		expect(user).toContain("id: { type: 'number', primary: true, autoincrement: true }");
		expect(user).not.toContain('randomUUID');
	});

	it('rejects --id uuid with mongo and unknown --id values', async () => {
		await expect(scaffold({ driver: 'mongo', id: 'uuid' })).rejects.toThrow(ExitError);
		expect(errors.join('\n')).toMatch(/--id uuid/);
		await expect(scaffold({ id: 'nope' })).rejects.toThrow(ExitError);
		expect(errors.join('\n')).toMatch(/Unknown --id "nope"/);
	});
});

describe('dependency floors', () => {
	it('requires MikroORM >= 7.2.14 and vite >= 7.3.8', async () => {
		await scaffold({ driver: 'postgresql' });
		const { dependencies, devDependencies } = pkg();
		const mikro = { ...dependencies, ...devDependencies };
		const mikroDeps = Object.keys(mikro).filter(name => name.startsWith('@mikro-orm/'));
		expect(mikroDeps.length).toBeGreaterThanOrEqual(4);
		for (const name of mikroDeps) {
			expect([name, mikro[name]]).toEqual([name, '^7.2.14']);
		}
		expect(devDependencies.vite).toBe('^7.3.8');
	});
});

describe('admin HTML placeholders', () => {
	it('templates use the KRATOS_* placeholders', async () => {
		await scaffold();
		const html = read('index.html');
		for (const name of ['KRATOS_PANEL_FAVICON', 'KRATOS_PANEL_TITLE', 'KRATOS_PANEL_SETTINGS']) {
			expect(html).toContain(`<!-- ${name} -->`);
		}
		expect(html).not.toContain('VALAJS');
	});
});

describe('kratosjs plugin', () => {
	it('scaffolds an MIT plugin with a LICENSE file, like the official plugins', async () => {
		const { runPlugin } = await import('../src/commands/plugin');
		await runPlugin('acme-tools', { client: false });
		const dir = path.join(cwd, 'kratosjs-plugin-acme-tools');
		const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
		expect(pkg.license).toBe('MIT');
		expect(fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8')).toMatch(/^MIT License/);
	});
});
