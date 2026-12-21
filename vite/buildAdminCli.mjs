#!/usr/bin/env node
import { buildAdminClient } from './buildAdmin.mjs';

// `npx kratosjs-build-admin [--out-dir <dir>] [--config <file> | --no-config]`: build the admin
// client with KratosJs's own vite (Gamnoid #34). `kratosjs build-admin` (the CLI) runs the same.

const USAGE = 'Usage: kratosjs-build-admin [--out-dir <dir>] [--config <file> | --no-config]';

function parse(args) {
	const options = {};
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		const value = () => {
			const next = args[++i];
			if (next === undefined) throw new Error(`${arg} needs a value. ${USAGE}`);
			return next;
		};
		if (arg === '--out-dir') options.outDir = value();
		else if (arg === '--config') options.configFile = value();
		else if (arg === '--no-config') options.configFile = false;
		else if (arg === '--help' || arg === '-h') return null;
		else throw new Error(`Unknown option ${arg}. ${USAGE}`);
	}
	return options;
}

try {
	const options = parse(process.argv.slice(2));
	if (options === null) {
		console.log(USAGE);
	} else {
		const { outDir } = await buildAdminClient(options);
		console.log(`Admin client built in ${outDir}`);
	}
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exit(1);
}
