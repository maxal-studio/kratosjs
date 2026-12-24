import fs from 'fs';
import path from 'path';
import pc from 'picocolors';
import { detectDriver } from '../drivers';
import { ID_KINDS, idTokens, type IdKind } from '../ids';
import { renderTemplateTree, templatePath, toKebabCase, toPascalCase } from '../render';

export interface MakeResourceOptions {
	/** Primary key: 'increment' or 'uuid' (default: the one src/entities/User.ts uses). */
	id?: string;
}

/** Naive English plural, enough for labels and slugs ("Category" -> "Categories"). */
function pluralize(word: string): string {
	if (/[^aeiou]y$/i.test(word)) return `${word.slice(0, -1)}ies`;
	if (/(s|x|z|ch|sh)$/i.test(word)) return `${word}es`;
	return `${word}s`;
}

function fail(message: string): never {
	console.error(pc.red(`✖ ${message}`));
	process.exit(1);
}

/**
 * `kratosjs make resource <Name>`: write src/entities/<Name>.ts and
 * src/resources/<Name>Resource.ts in the app's conventions (driver and primary key),
 * then print where to register them. Never overwrites a file.
 */
export async function runMakeResource(rawName: string, options: MakeResourceOptions = {}): Promise<void> {
	const cwd = process.cwd();
	const pkgPath = path.join(cwd, 'package.json');
	if (!fs.existsSync(pkgPath)) {
		fail('No package.json here: run `kratosjs make resource` in the root of a KratosJs app.');
	}
	const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { dependencies?: Record<string, string> };
	const driver = detectDriver(pkg.dependencies ?? {});
	if (!driver) {
		fail('No MikroORM driver (e.g. @mikro-orm/mysql) in package.json dependencies: is this a KratosJs app?');
	}

	const Name = toPascalCase(rawName);
	if (!/^[A-Z][A-Za-z0-9]*$/.test(Name)) {
		fail(`"${rawName}" is not a valid entity name.`);
	}

	const userEntity = path.join(cwd, 'src', 'entities', 'User.ts');
	const appId: IdKind =
		fs.existsSync(userEntity) && fs.readFileSync(userEntity, 'utf-8').includes("type: 'uuid'")
			? 'uuid'
			: 'increment';
	const id = (options.id ?? appId).toLowerCase() as IdKind;
	if (!ID_KINDS.includes(id)) {
		fail(`Unknown --id "${options.id}". Valid options: ${ID_KINDS.join('|')}`);
	}
	if (id === 'uuid' && driver.kind === 'mongo') {
		fail('--id uuid is for SQL databases; MongoDB entities use ObjectId keys.');
	}

	const files = [`src/entities/${Name}.ts`, `src/resources/${Name}Resource.ts`];
	const existing = files.filter(file => fs.existsSync(path.join(cwd, file)));
	if (existing.length > 0) {
		fail(`${existing.join(' and ')} already ${existing.length > 1 ? 'exist' : 'exists'}.`);
	}

	const label = Name.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
	const result = renderTemplateTree(templatePath('resource'), cwd, {
		Name,
		label,
		pluralLabel: pluralize(label),
		slug: pluralize(toKebabCase(Name)),
		...idTokens(driver, id),
	});

	console.log(pc.green('Created:'));
	for (const file of result.created) {
		console.log(`  ${pc.green('+')} ${file}`);
	}

	const steps = [
		`src/panel.ts: import { ${Name}Resource } from './resources/${Name}Resource'; and add ${Name}Resource to .resources([...])`,
		...(driver.kind === 'sql'
			? [
					`src/entities/index.ts: import { ${Name} } from './${Name}'; and add ${Name} to entities (for the MikroORM CLI)`,
					'npm run migration:create, then add the new migration to src/migrations/index.ts',
				]
			: []),
	];
	console.log('');
	console.log('Next:');
	steps.forEach((step, i) => console.log(`  ${i + 1}. ${step}`));
	if (driver.kind === 'mongo') {
		console.log(pc.dim('  The collection is created on the next boot (updateSchema).'));
	} else {
		console.log(pc.dim('  In development the table is also created on the next boot (updateSchema).'));
	}
}

/**
 * `kratosjs make job <name>`: write src/jobs/<name>.ts (a job with typed data) and print how to
 * list and dispatch it. Never overwrites a file.
 */
export async function runMakeJob(rawName: string): Promise<void> {
	const cwd = process.cwd();
	if (!fs.existsSync(path.join(cwd, 'package.json'))) {
		fail('No package.json here: run `kratosjs make job` in the root of a KratosJs app.');
	}
	const Name = toPascalCase(rawName);
	if (!/^[A-Z][A-Za-z0-9]*$/.test(Name)) fail(`"${rawName}" is not a valid job name.`);
	const name = toKebabCase(Name);
	const camel = Name.charAt(0).toLowerCase() + Name.slice(1);
	const file = `src/jobs/${camel}.ts`;
	const target = path.join(cwd, file);
	if (fs.existsSync(target)) fail(`${file} exists already: nothing was written.`);
	fs.mkdirSync(path.dirname(target), { recursive: true });
	fs.writeFileSync(
		target,
		[
			"import { defineJob } from '@maxal_studio/kratosjs';",
			'',
			`export interface ${Name}Data {`,
			'\t// The data the job needs (JSON: ids rather than whole records)',
			'\tid: number;',
			'}',
			'',
			'/**',
			' * Runs at least once: a worker that stops mid-job means it runs again, so make it safe',
			' * to repeat (check whether the work is done before doing it).',
			' */',
			`export const ${camel} = defineJob<${Name}Data>({`,
			`\tname: '${name}',`,
			'\tattempts: 3,',
			'\thandle: async (data, ctx) => {',
			`\t\tctx.log.info(\`${name} for \${data.id}\`);`,
			'\t},',
			'});',
			'',
		].join('\n'),
	);
	console.log(pc.green(`✔ Created ${file}`));
	console.log('');
	console.log('Next:');
	console.log(`  1. List it in src/jobs/index.ts:  export const jobs = [..., ${camel}];`);
	console.log(`  2. Dispatch it:                    await ${camel}.dispatch({ id: 1 });`);
}
