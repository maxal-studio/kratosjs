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
