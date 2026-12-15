import fs from 'fs';
import path from 'path';

export type TokenMap = Record<string, string>;

export interface RenderResult {
	created: string[];
	skipped: string[];
}

/** Convert an arbitrary string into PascalCase, e.g. "star rating" -> "StarRating". */
export function toPascalCase(input: string): string {
	return input
		.replace(/[^a-zA-Z0-9]+/g, ' ')
		.trim()
		.split(/\s+/)
		.map(word => word.charAt(0).toUpperCase() + word.slice(1))
		.join('');
}

/** Convert an arbitrary string into kebab-case, e.g. "StarRating" -> "star-rating". */
export function toKebabCase(input: string): string {
	return input
		.replace(/([a-z0-9])([A-Z])/g, '$1-$2')
		.replace(/[^a-zA-Z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.toLowerCase();
}

/** Convert an arbitrary string into camelCase, e.g. "Star Rating" -> "starRating". */
export function toCamelCase(input: string): string {
	const pascal = toPascalCase(input);
	return pascal.charAt(0).toLowerCase() + pascal.slice(1);
}

/** Replace every {{token}} occurrence in a string using the provided map. */
export function replaceTokens(content: string, tokens: TokenMap): string {
	return content.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key: string) => {
		return key in tokens ? tokens[key] : match;
	});
}

export interface RenderOptions {
	/** Overwrite files that already exist (default: keep them and report them as skipped). */
	overwrite?: boolean;
	/** Leave out a file or folder, by its rendered path relative to the target root (`/` separators). */
	skip?: (relativePath: string) => boolean;
}

/**
 * The name a template entry renders to: `.tmpl` stripped, tokens replaced, and a leading
 * `_` turned into a dot (`_gitignore` -> `.gitignore`), because npm leaves `.gitignore`
 * files out of published packages.
 */
function renderName(name: string, tokens: TokenMap): string {
	const rendered = replaceTokens(name.replace(/\.tmpl$/, ''), tokens);
	return rendered.startsWith('_') ? `.${rendered.slice(1)}` : rendered;
}

/**
 * Recursively render a template directory into the target directory.
 *
 * - `.tmpl` files have their tokens replaced and the `.tmpl` suffix stripped.
 * - Other files are copied verbatim.
 * - Existing files are skipped (idempotent), unless `overwrite` is set.
 * - File/directory names also get token replacement (so `{{name}}.ts` works).
 * - Reported paths are relative to `targetDir`.
 */
export function renderTemplateTree(
	templateDir: string,
	targetDir: string,
	tokens: TokenMap,
	result: RenderResult = { created: [], skipped: [] },
	options: RenderOptions = {},
): RenderResult {
	renderInto(templateDir, targetDir, targetDir, tokens, result, options);
	return result;
}

function renderInto(
	templateDir: string,
	targetDir: string,
	rootDir: string,
	tokens: TokenMap,
	result: RenderResult,
	options: RenderOptions,
): void {
	const entries = fs.readdirSync(templateDir, { withFileTypes: true });

	for (const entry of entries) {
		const sourcePath = path.join(templateDir, entry.name);
		const targetPath = path.join(targetDir, renderName(entry.name, tokens));
		const relative = path.relative(rootDir, targetPath).split(path.sep).join('/');

		if (options.skip?.(relative)) {
			continue;
		}

		if (entry.isDirectory()) {
			renderInto(sourcePath, targetPath, rootDir, tokens, result, options);
			continue;
		}

		if (fs.existsSync(targetPath) && !options.overwrite) {
			result.skipped.push(relative);
			continue;
		}

		fs.mkdirSync(path.dirname(targetPath), { recursive: true });

		if (entry.name.endsWith('.tmpl')) {
			const raw = fs.readFileSync(sourcePath, 'utf-8');
			fs.writeFileSync(targetPath, replaceTokens(raw, tokens), 'utf-8');
		} else {
			fs.copyFileSync(sourcePath, targetPath);
		}

		result.created.push(relative);
	}
}

/** Resolve a path inside the shipped templates directory. */
export function templatePath(...segments: string[]): string {
	return path.join(__dirname, '..', 'templates', ...segments);
}
