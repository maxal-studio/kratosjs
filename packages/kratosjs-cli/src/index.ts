#!/usr/bin/env node
import { Command } from 'commander';
import pc from 'picocolors';
import { runNew } from './commands/new';
import { runPlugin } from './commands/plugin';
import { runInit } from './commands/init';
import { runMakeJob, runMakeResource } from './commands/make';
import { runBuildAdmin } from './commands/buildAdmin';
import { DRIVER_KEYS } from './drivers';
import { ADAPTER_KEYS } from './adapters';
import { ID_KINDS } from './ids';

const program = new Command();

// eslint-disable-next-line @typescript-eslint/no-require-imports -- package.json sits outside rootDir
program.name('kratosjs').description('Scaffold KratosJs apps and plugins').version(require('../package.json').version);

program
	.command('new')
	.argument('[name]', 'project name, or "." for the current folder')
	.description('Create a new KratosJs app')
	.option('--driver <driver>', `database driver (${DRIVER_KEYS.join('|')})`)
	.option('--http <adapter>', `HTTP framework (${ADAPTER_KEYS.join('|')})`)
	.option('--id <kind>', `primary key of the User entity (${ID_KINDS.join('|')}; default increment)`)
	.option('--no-views', 'API + admin only: no server-rendered views (no views client or build)')
	.option('--no-install', 'skip installing dependencies')
	.option('--local', 'use file: links to the monorepo packages (for local testing)')
	.option('--merge', 'scaffold into a non-empty folder, keeping the files already there')
	.option('--force', 'scaffold into a non-empty folder, overwriting the files the scaffold writes')
	.action(async (name, options) => {
		await runNew(name, options);
	});

program
	.command('plugin')
	.argument('[name]', 'plugin name')
	.description('Scaffold a standalone KratosJs plugin package')
	.option('--no-client', 'scaffold a server-only plugin (skip the React client entry)')
	.action(async (name, options) => {
		await runPlugin(name, options);
	});

program
	.command('init')
	.description('Scaffold the admin client entry into an existing app')
	.action(async () => {
		await runInit();
	});

program
	.command('build-admin')
	.description("Build the admin client for production with KratosJs's own vite (no vite needed in the app)")
	.option(
		'--out-dir <dir>',
		'output folder (default: dist/admin-client); serve another with panel.adminClient({ distDir })',
	)
	.option('--config <file>', "vite config file (default: the app's vite.config.*, if any)")
	.option('--no-config', "ignore the app's vite config and build with the kratosAdminVite() defaults")
	.action(async options => {
		// commander: `config` is the --config file, false for --no-config, true when neither is given
		await runBuildAdmin({ outDir: options.outDir, config: options.config === true ? undefined : options.config });
	});

const make = program.command('make').description('Generate code in an existing app');

make.command('resource')
	.argument('<name>', 'entity name, e.g. Post or "blog post"')
	.description('Create an entity and its admin resource (src/entities/<Name>.ts, src/resources/<Name>Resource.ts)')
	.option('--id <kind>', `primary key (${ID_KINDS.join('|')}; default: the same as src/entities/User.ts)`)
	.action(async (name, options) => {
		await runMakeResource(name, options);
	});

make.command('job')
	.argument('<name>', 'job name, e.g. SendInvoice or "send invoice"')
	.description('Create a background job (src/jobs/<name>.ts)')
	.action(async name => {
		await runMakeJob(name);
	});

program.parseAsync(process.argv).catch((error: unknown) => {
	if (error instanceof Error && error.name === 'ExitPromptError') {
		console.log(pc.dim('\nAborted.'));
		process.exit(130);
	}
	console.error(pc.red(error instanceof Error ? error.message : String(error)));
	process.exit(1);
});
