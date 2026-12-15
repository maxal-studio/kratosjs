/**
 * Node's ESM loader needs full relative specifiers ('./hydrate.js'), but the sources
 * use bundler-style ones ('./hydrate'). After `tsc`, rewrite every relative specifier
 * in dist/**\/*.js and *.d.ts to the file it resolves to: './x' → './x.js', a folder
 * './x' → './x/index.js'. Specifiers that already resolve are left alone.
 *
 * Usage: node scripts/esm-extensions.mjs [distDir]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SPECIFIER = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\bexport\s*\*\s*from\s*)(['"])(\.{1,2}\/[^'"]*|\.{1,2})\2/g;

/** The specifier rewritten to an existing .js file, or unchanged. */
export function resolveSpecifier(fromFile, specifier) {
	if (/\.(m?js|cjs|json|css)$/.test(specifier)) return specifier;
	const base = path.resolve(path.dirname(fromFile), specifier);
	if (fs.existsSync(`${base}.js`)) return `${specifier}.js`;
	if (fs.existsSync(path.join(base, 'index.js'))) return `${specifier.replace(/\/$/, '')}/index.js`;
	return specifier;
}

/** Rewrite one file's source; `jsFile` is the .js path its specifiers resolve against. */
export function rewriteSource(source, jsFile) {
	return source.replace(SPECIFIER, (match, prefix, quote, specifier) => {
		const resolved = resolveSpecifier(jsFile, specifier);
		return resolved === specifier ? match : `${prefix}${quote}${resolved}${quote}`;
	});
}

function* walk(dir) {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) yield* walk(full);
		else yield full;
	}
}

/** Rewrite every .js / .d.ts file under `distDir`; returns the number of files changed. */
export function rewriteDist(distDir) {
	let changed = 0;
	for (const file of walk(distDir)) {
		if (!file.endsWith('.js') && !file.endsWith('.d.ts')) continue;
		const source = fs.readFileSync(file, 'utf8');
		// A .d.ts resolves like its .js sibling (both live in the same folder)
		const output = rewriteSource(source, file.endsWith('.d.ts') ? file.replace(/\.d\.ts$/, '.js') : file);
		if (output !== source) {
			fs.writeFileSync(file, output);
			changed++;
		}
	}
	return changed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
	const distDir = path.resolve(process.argv[2] ?? 'dist');
	const changed = rewriteDist(distDir);
	console.log(`[esm-extensions] rewrote relative specifiers in ${changed} files`);
}
