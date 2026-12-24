import fs from 'fs';
import path from 'path';
import { randomBytes } from 'crypto';
import { execSync } from 'child_process';
import { input, select } from '@inquirer/prompts';
import pc from 'picocolors';
import { DRIVERS, DRIVER_KEYS, MIKRO_ORM_VERSION, type DriverKey, type DriverDescriptor } from '../drivers';
import { ADAPTERS, ADAPTER_KEYS, type AdapterKey, type AdapterDescriptor } from '../adapters';
import { ID_KINDS, idTokens, type IdKind } from '../ids';
import { renderTemplateTree, replaceTokens, templatePath, toKebabCase, type TokenMap } from '../render';
import { kratosCoreDep, kratosReactDep } from '../versions';

export interface NewCommandOptions {
	driver?: string;
	http?: string;
	install?: boolean;
	local?: boolean;
	/** Scaffold into a non-empty folder, keeping the files already there. */
	merge?: boolean;
	/** Scaffold into a non-empty folder, overwriting the files the scaffold writes. */
	force?: boolean;
	/** Server-rendered views (default true; `--no-views` for an API + admin app). */
	views?: boolean;
	/** Primary key of the generated User entity: 'increment' (default) or 'uuid'. */
	id?: string;
}

/** Resolve the monorepo root (only meaningful with --local). */
function monorepoRoot(): string {
	// dist/commands/new.js -> dist -> kratosjs-cli -> packages -> repo root
	return path.resolve(__dirname, '..', '..', '..', '..');
}

function buildDependencies(
	driver: DriverDescriptor,
	adapter: AdapterDescriptor,
	local: boolean,
): Record<string, string> {
	return {
		'@maxal_studio/kratosjs': kratosCoreDep(local),
		// The chosen HTTP adapter (the framework arrives transitively; apps using the
		// raw escape hatch should add express/fastify themselves)
		[adapter.packageName]: adapter.dep(local),
		'@mikro-orm/core': MIKRO_ORM_VERSION,
		...driver.dependencies,
		dotenv: '^17.4.2',
	};
}

function buildDevDependencies(driver: DriverDescriptor, local: boolean): Record<string, string> {
	return {
		'@eslint/js': '^9.39.4',
		'@maxal_studio/kratosjs-react': kratosReactDep(local),
		...(driver.kind === 'sql' ? { '@mikro-orm/cli': MIKRO_ORM_VERSION } : {}),
		'@types/node': '^25.9.3',
		eslint: '^9.39.4',
		globals: '^17.6.0',
		react: '^19.2.7',
		'react-dom': '^19.2.7',
		'react-hook-form': '^7.79.0',
		tsx: '^4.22.4',
		typescript: '^5.9.3',
		'typescript-eslint': '^8.61.0',
		vite: '^7.3.8',
		vitest: '^4.1.8',
	};
}

function buildScripts(driver: DriverDescriptor, views: boolean): Record<string, string> {
	return {
		dev: 'tsx watch src/index.ts',
		build: views
			? 'npm run build:server && npm run build:admin && npm run build:views'
			: 'npm run build:server && npm run build:admin',
		'build:server': 'tsc',
		// KratosJs's own vite builds the admin client (Gamnoid #34)
		'build:admin': 'kratosjs-build-admin',
		...(views
			? {
					'build:views':
						'vite build -c vite.views.config.mts && vite build -c vite.views.config.mts --ssr src/views/entry-server.tsx',
				}
			: {}),
		start: 'NODE_ENV=production node dist/index.js',
		...(driver.kind === 'sql'
			? { worker: 'tsx src/worker.ts', 'start:worker': 'NODE_ENV=production node dist/worker.js' }
			: {}),
		test: 'vitest run',
		lint: 'eslint .',
		...(driver.kind === 'sql'
			? {
					'migration:create': 'mikro-orm migration:create',
					'migration:up': 'mikro-orm migration:up',
					'migration:down': 'mikro-orm migration:down',
				}
			: {}),
	};
}

/** JSON.stringify an object and re-indent so it nests under a one-tab key. */
function jsonBlock(obj: Record<string, string>): string {
	return JSON.stringify(obj, null, '\t')
		.split('\n')
		.map((line, i) => (i === 0 ? line : '\t' + line))
		.join('\n');
}

/** The ORM imports and the `.orm(...)` chain of src/panel.ts. */
function ormTokens(driver: DriverDescriptor): Pick<TokenMap, 'ormImports' | 'ormSetup' | 'migrationWarning'> {
	if (driver.kind === 'sql') {
		return {
			ormImports: "import ormConfig from './mikro-orm.config';\nimport { migrations } from './migrations';",
			ormSetup: [
				'\t\t// Database: src/mikro-orm.config.ts, shared with the MikroORM CLI. The migrations in',
				'\t\t// src/migrations run on every boot. Outside production the schema is also synced',
				'\t\t// from the entities (safe: it only adds tables and columns), so entity edits apply',
				'\t\t// on restart; production changes the schema through migrations only.',
				'\t\t.orm(ormConfig, { migrate: true, updateSchema: !isProduction })',
				'\t\t.registerMigrations(migrations)',
			].join('\n'),
			migrationWarning: [
				'',
				'\tif (isProduction && migrations.length === 0) {',
				'\t\tconsole.warn(',
				"\t\t\t'⚠ No migrations in src/migrations/index.ts: production does not sync the schema, so the tables ' +",
				"\t\t\t\t'will be missing. Create them with `npm run migration:create -- --initial`.',",
				'\t\t);',
				'\t}',
				'',
			].join('\n'),
		};
	}
	return {
		ormImports: `import { MongoDriver } from '@mikro-orm/mongodb';\nimport { Migrator } from '@mikro-orm/migrations-mongodb';`,
		ormSetup: [
			'\t\t.orm(',
			'\t\t\t{',
			'\t\t\t\tdriver: MongoDriver,',
			...driver.connection.map(line => `\t\t\t\t${line}`),
			'\t\t\t\textensions: [Migrator],',
			'\t\t\t},',
			'\t\t\t// MongoDB has no SQL migrations: collections and indexes are synced on boot',
			'\t\t\t{ migrate: true, updateSchema: true },',
			'\t\t)',
		].join('\n'),
		migrationWarning: '',
	};
}

/** Background jobs in src/panel.ts: the database driver on SQL; a pointer to Redis on MongoDB. */
function jobsTokens(driver: DriverDescriptor): Pick<TokenMap, 'jobsImport' | 'jobsChain'> {
	if (driver.kind === 'sql') {
		return {
			jobsImport: "import { jobs, schedules } from './jobs';",
			jobsChain: [
				'\t\t// Background jobs (src/jobs): stored in this database. The web process also runs them',
				'\t\t// unless JOBS_IN_PROCESS=false; then run `npm run worker` (as many as you like).',
				'\t\t// The Jobs pages are closed by default; `access` opens them to every signed-in admin.',
				'\t\t// With the permissions plugin, drop `admin` and grant the kratos-jobs resources instead.',
				'\t\t.jobs({',
				'\t\t\tjobs,',
				'\t\t\tschedules,',
				"\t\t\trunInProcess: process.env.JOBS_IN_PROCESS !== 'false',",
				'\t\t\tadmin: { access: () => true },',
				'\t\t})',
				'',
			].join('\n'),
		};
	}
	return {
		jobsImport: '',
		jobsChain: [
			"\t\t// Background jobs need SQL or Redis: .jobs({ driver: { driver: 'redis', url: process.env.REDIS_URL }, jobs })",
			'\t\t// (npm install @redis/client). See https://docs.kratosjs.com/jobs/overview',
			'',
		].join('\n'),
	};
}

/** The views-dependent pieces of src/panel.ts, src/index.ts, the README and the Dockerfile. */
function viewsTokens(views: boolean, appTitle: string): TokenMap {
	if (!views) {
		return {
			panelPathComment: "\t\t// The admin UI mounts at '/admin'; everything else is free for your own routes.",
			viewsChain: '\t\t// No server-rendered views (kratosjs new --no-views)\n\t\t.views(false)\n',
			viewsRoutes: '',
			startupLog: '',
			landingPageNote: '',
			viewsStructure: '',
			viewsRootStructure: '',
			buildDescription: 'compiles the server (tsc) and the admin client (kratosjs-build-admin)',
			dockerDistComment: 'dist/ holds the server and the admin client (dist/admin-client)',
			viewsViteNote: '',
			viewsPluginNote: '',
		};
	}
	return {
		panelPathComment: [
			"\t\t// The admin UI mounts at '/admin', leaving '/' free for your server-rendered",
			"\t\t// front end (the route at the end). Set it to '/' for an admin-only app.",
		].join('\n'),
		viewsChain: '',
		viewsRoutes: [
			'',
			"\t// Server-rendered front page at '/'. The handler returns `reply.view(component, props)`;",
			'\t// the React component lives in src/views/pages/Home.tsx. Add more public pages with',
			"\t// `panel.route('get', '/path', (req, reply) => reply.view('Name', props))`.",
			"\tpanel.route('get', '/', (_req, reply) =>",
			"\t\treply.view('Home', {",
			`\t\t\ttitle: '${appTitle}',`,
			'\t\t\tadminUrl: panel.getPanelPath(),',
			'\t\t\trenderedAt: new Date().toISOString(),',
			'\t\t}),',
			'\t);',
			'',
		].join('\n'),
		startupLog: '\tconsole.log(`🏠 Landing page: http://localhost:${PORT}/`);\n',
		landingPageNote: ' and the server-rendered landing page at `http://localhost:3000/`',
		viewsStructure: [
			'  views/                   # Server-rendered pages (SSR views)',
			'    Layout.tsx             # Shared layout and <Head> defaults',
			'    pages/Home.tsx         # The landing page at /',
			'',
		].join('\n'),
		viewsRootStructure: [
			'views.html                 # Views HTML shell',
			'vite.views.config.mts      # Views Vite config (kratosViewsVite)',
			'',
		].join('\n'),
		buildDescription: 'compiles the server (tsc), the admin client and the views (client + SSR bundle) with vite',
		dockerDistComment: 'dist/ holds the server, the admin client (dist/admin-client) and the views (dist/views)',
		viewsViteNote: ' and `kratosViewsVite()`',
		viewsPluginNote:
			"\nThe views entries import `virtual:kratos-views` instead: only plugins' Views pages (their\n" +
			'`kratosjs.views` entry), so no admin code reaches the public site.',
	};
}

/** The driver-dependent pieces of the README, the Dockerfile and the tests. */
function driverTokens(driver: DriverDescriptor): TokenMap {
	const sql = driver.kind === 'sql';
	return {
		driverPackage: driver.packageName,
		connection: driver.connection.join('\n\t'),
		structure: [
			'  index.ts                 # Starts the panel and seeds the admin user',
			'  panel.ts                 # Panel definition: HTTP adapter, ORM, media, auth, routes',
			...(sql ? ['  mikro-orm.config.ts      # ORM config, shared with the MikroORM CLI'] : []),
			'  entities/User.ts         # MikroORM entity',
			...(sql ? ['  entities/index.ts        # Entity list for the MikroORM CLI'] : []),
			'  resources/UserResource.ts  # Admin resource (form + table) for users',
			...(sql ? ['  migrations/index.ts      # Migrations run on boot (register new ones here)'] : []),
			'  seedAdminUser.ts         # Seeds the admin user (ADMIN_SEED_EMAIL / ADMIN_SEED_PASSWORD)',
			...(sql
				? [
						'  jobs/index.ts            # Background jobs and schedules (defineJob, schedule)',
						'  worker.ts                # A worker process (npm run worker)',
					]
				: []),
			'  admin/main.tsx           # Admin client entry (plugins are auto-wired via virtual:kratos-client)',
			'',
		].join('\n'),
		databaseSection: sql
			? `## Database and migrations

In development the schema is synced from your entities on boot (\`updateSchema\`, which only
adds tables and columns). Production only runs migrations, so create them as you go:

\`\`\`bash
npm run migration:create -- --initial   # once: the first migration, from the current entities
npm run migration:create                # after each entity change
npm run migration:up                    # apply pending migrations (the app also runs them on boot)
npm run migration:down                  # roll back the last one
\`\`\`

Then import each new migration class in \`src/migrations/index.ts\` and add it to the list
(\`test/migrations.test.ts\` fails when one is missing). New entities go in
\`src/entities/index.ts\` so the MikroORM CLI sees them.

Run \`--initial\` on a database without tables: before the first \`npm run dev\`, or after
dropping the development database (for SQLite, delete the file). Once the app has booted, the
database has KratosJs's own migration recorded and MikroORM refuses \`--initial\`.

The \`kratos_*\` tables (sessions, API tokens, sign-in counters) belong to KratosJs: its own
migration creates them on boot, before yours. Leave them out of \`src/entities/index.ts\`, or
\`migration:create\` writes them into your migration a second time; \`dropTables: false\` in
\`src/mikro-orm.config.ts\` keeps generated migrations from dropping them.

## Background jobs

Jobs and schedules live in \`src/jobs/index.ts\` and are stored in this database. Add one with:

\`\`\`bash
npx @maxal_studio/kratosjs-cli make job SendInvoice
\`\`\`

The web process also runs them. To run them in their own process, set \`JOBS_IN_PROCESS=false\`
and start \`npm run worker\` (\`npm run start:worker\` in production), as many as you need. See
https://docs.kratosjs.com/jobs/overview.`
			: `## Database

MongoDB collections and indexes are synced from your entities on every boot (\`updateSchema\`).`,
		jobsEnv: sql
			? `# The web process also runs the jobs. Set JOBS_IN_PROCESS to "false" to leave them to worker
# processes (npm run worker), which run JOBS_CONCURRENCY jobs at a time each (default 5).
# JOBS_IN_PROCESS="false"
# JOBS_CONCURRENCY="5"`
			: `# Jobs need Redis with MongoDB: npm install @redis/client, then add .jobs() in src/panel.ts.
# REDIS_URL="redis://localhost:6379"`,
		dockerWorkerNote: sql
			? '# A worker for background jobs runs from the same image: docker run ... node dist/worker.js\n'
			: '',
		dockerVolumeNote: driver.key === 'sqlite' ? ' and the SQLite file to /app' : '',
		testEnv:
			driver.key === 'sqlite'
				? "\t\t\t// A fresh in-memory database for each test run\n\t\t\tDATABASE_NAME: ':memory:',"
				: '\t\t\t// The tests use the database configured in .env',
	};
}

function resolveDriver(value: string | undefined): DriverDescriptor | null {
	if (!value) {
		return null;
	}
	const key = value.toLowerCase() as DriverKey;
	return DRIVERS[key] ?? null;
}

function resolveAdapter(value: string | undefined): AdapterDescriptor | null {
	if (!value) {
		return null;
	}
	const key = value.toLowerCase() as AdapterKey;
	return ADAPTERS[key] ?? null;
}

export async function runNew(nameArg: string | undefined, options: NewCommandOptions): Promise<void> {
	const projectName =
		nameArg ??
		(await input({
			message: 'Project name:',
			default: 'my-kratosjs-app',
			validate: value => (value.trim().length > 0 ? true : 'Please enter a project name'),
		}));

	if (options.merge && options.force) {
		console.error(pc.red('✖ Use either --merge (keep existing files) or --force (overwrite them), not both.'));
		process.exit(1);
	}

	// "." (or "./") scaffolds into the current folder, named after it
	const inPlace = projectName.trim() === '.' || projectName.trim() === './';
	const targetDir = inPlace ? process.cwd() : path.resolve(process.cwd(), toKebabCase(projectName));
	const appName = toKebabCase(inPlace ? path.basename(targetDir) : projectName) || 'kratosjs-app';
	const shownDir = inPlace ? '.' : appName;

	const existingFiles = fs.existsSync(targetDir) ? fs.readdirSync(targetDir) : [];
	if (existingFiles.length > 0 && !options.merge && !options.force) {
		console.error(pc.red(`✖ Directory "${shownDir}" is not empty.`));
		console.error(
			[
				'  Re-run with one of:',
				`    --merge   keep the files already there and add the rest of the scaffold`,
				`    --force   overwrite the files the scaffold writes (other files are kept)`,
			].join('\n'),
		);
		process.exit(1);
	}

	let driver = resolveDriver(options.driver);
	if (options.driver && !driver) {
		console.error(pc.red(`✖ Unknown driver "${options.driver}". Valid drivers: ${DRIVER_KEYS.join('|')}`));
		process.exit(1);
	}

	if (!driver) {
		const driverKey = await select<DriverKey>({
			message: 'Which database do you want to use?',
			choices: DRIVER_KEYS.map(key => ({ name: DRIVERS[key].label, value: key })),
		});
		driver = DRIVERS[driverKey];
	}

	let adapter = resolveAdapter(options.http);
	if (options.http && !adapter) {
		console.error(pc.red(`✖ Unknown HTTP adapter "${options.http}". Valid options: ${ADAPTER_KEYS.join('|')}`));
		process.exit(1);
	}

	if (!adapter) {
		const adapterKey = await select<AdapterKey>({
			message: 'Which HTTP framework do you want to use?',
			choices: ADAPTER_KEYS.map(key => ({ name: ADAPTERS[key].label, value: key })),
		});
		adapter = ADAPTERS[adapterKey];
	}

	const idKind = (options.id ?? 'increment').toLowerCase() as IdKind;
	if (!ID_KINDS.includes(idKind)) {
		console.error(pc.red(`✖ Unknown --id "${options.id}". Valid options: ${ID_KINDS.join('|')}`));
		process.exit(1);
	}
	if (idKind === 'uuid' && driver.kind === 'mongo') {
		console.error(pc.red('✖ --id uuid is for SQL databases; MongoDB entities use ObjectId keys.'));
		process.exit(1);
	}

	const local = options.local ?? false;
	const views = options.views ?? true;
	const appTitle = `${appName} admin`;

	const tokens: TokenMap = {
		appName,
		appTitle,
		driverLabel: driver.label,
		envVars: driver.envVars,
		authSecret: '',
		adminSeed: '# ADMIN_SEED_EMAIL="admin@example.com"\n# ADMIN_SEED_PASSWORD=""',
		adapterLabel: adapter.label,
		adapterName: adapter.label.replace(/ \(default\)$/, ''),
		adapterImport: adapter.adapterImport,
		adapterNew: adapter.adapterNew,
		scripts: jsonBlock(buildScripts(driver, views)),
		dependencies: jsonBlock(buildDependencies(driver, adapter, local)),
		devDependencies: jsonBlock(buildDevDependencies(driver, local)),
		...idTokens(driver, idKind),
		...ormTokens(driver),
		...jobsTokens(driver),
		...viewsTokens(views, appTitle),
		...driverTokens(driver),
	};

	const sqlOnly = [
		'src/mikro-orm.config.ts',
		'src/entities/index.ts',
		'src/migrations',
		'test/migrations.test.ts',
		'src/jobs',
		'src/worker.ts',
	];
	const viewsOnly = ['views.html', 'vite.views.config.mts', 'src/views'];
	const leftOut = new Set([...(driver.kind === 'sql' ? [] : sqlOnly), ...(views ? [] : viewsOnly)]);

	console.log('');
	console.log(pc.cyan(`Creating a new KratosJs app in ${pc.bold(targetDir)}`));
	console.log(
		pc.dim(
			`  driver: ${driver.label}   http: ${adapter.label}   id: ${idKind}   views: ${views ? 'yes' : 'no'}` +
				(local ? '   (local file: links)' : ''),
		),
	);
	console.log('');

	fs.mkdirSync(targetDir, { recursive: true });
	const result = renderTemplateTree(
		templatePath('app'),
		targetDir,
		tokens,
		{ created: [], skipped: [] },
		{ overwrite: options.force, skip: relative => leftOut.has(relative) },
	);

	// .env (gitignored) gets a random app secret (AUTH_SECRET) and admin password; an existing .env is
	// never touched
	let adminPassword: string | undefined;
	const envPath = path.join(targetDir, '.env');
	if (!fs.existsSync(envPath)) {
		const envExample = fs.readFileSync(templatePath('app', '.env.example.tmpl'), 'utf-8');
		adminPassword = randomBytes(12).toString('base64url');
		fs.writeFileSync(
			envPath,
			replaceTokens(envExample, {
				...tokens,
				authSecret: randomBytes(32).toString('hex'),
				adminSeed: `ADMIN_SEED_EMAIL="admin@example.com"\nADMIN_SEED_PASSWORD="${adminPassword}"`,
			}),
		);
		result.created.push('.env');
	}

	for (const file of result.created) {
		console.log(`  ${pc.green('+')} ${file}`);
	}
	if (result.skipped.length > 0) {
		console.log(pc.yellow(`  Kept ${result.skipped.length} existing file(s) (--merge):`));
		for (const file of result.skipped) {
			console.log(`  ${pc.dim('=')} ${file}`);
		}
		if (result.skipped.includes('package.json')) {
			console.log(pc.yellow('  ⚠ Your package.json was kept: add these scripts and dependencies yourself:'));
			console.log(pc.dim(`    scripts: ${tokens.scripts.replace(/\s+/g, ' ')}`));
			console.log(pc.dim(`    dependencies: ${tokens.dependencies.replace(/\s+/g, ' ')}`));
			console.log(pc.dim(`    devDependencies: ${tokens.devDependencies.replace(/\s+/g, ' ')}`));
		}
	}

	const install = options.install ?? true;
	let built = false;
	if (install) {
		console.log('');
		console.log(pc.cyan('Installing dependencies...'));
		let installOk = false;
		try {
			execSync('npm install', { cwd: local ? monorepoRoot() : targetDir, stdio: 'inherit' });
			installOk = true;
		} catch {
			console.error(pc.yellow('⚠ npm install failed — you can run it manually later.'));
		}

		if (installOk) {
			console.log('');
			console.log(pc.cyan('Building app...'));
			try {
				execSync('npm run build', { cwd: targetDir, stdio: 'inherit' });
				built = true;
			} catch {
				console.error(pc.yellow('⚠ npm run build failed — you can run it manually later.'));
			}
		}
	}

	printNextSteps(inPlace ? null : appName, install, built, adminPassword);
}

function printNextSteps(appDir: string | null, installed: boolean, built: boolean, adminPassword?: string): void {
	const steps = [
		...(appDir ? [`cd ${appDir}`] : []),
		'edit .env   ' + pc.dim('# database settings (AUTH_SECRET is already set)'),
		...(installed ? [] : ['npm install']),
		...(built ? [] : ['npm run build']),
		'npm run dev',
	];

	console.log('');
	console.log(pc.green('✔ Done! Next steps:'));
	console.log('');
	for (const step of steps) {
		console.log(`  ${pc.bold(step)}`);
	}
	console.log('');
	console.log(
		adminPassword
			? `Sign in with ${pc.bold('admin@example.com')} / ${pc.bold(adminPassword)} once the server is running` +
					pc.dim(' (ADMIN_SEED_PASSWORD in .env)')
			: pc.dim('Sign in with ADMIN_SEED_EMAIL / ADMIN_SEED_PASSWORD from .env once the server is running.'),
	);
	console.log('');
}
