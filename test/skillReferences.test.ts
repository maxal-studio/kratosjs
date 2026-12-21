import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// Gamnoid #22: the skill's EntitySchema example ended `properties: { ... } as any`, which hid
// real mistakes (a misspelt option, a wrong `kind`). MikroORM 7 types `EntitySchema<Row>`
// without it. AI users copy the skill's code, so a cast in it must say why it is needed.

const ROOT = path.resolve(__dirname, '..');
const SKILL = path.join(ROOT, 'packages', 'kratosjs-skill', 'skill', 'kratosjs');

function markdownFiles(dir: string): string[] {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) return markdownFiles(full);
		return entry.name.endsWith('.md') ? [full] : [];
	});
}

/** The fenced code blocks of a markdown file, with their info string and first line number. */
function codeBlocks(file: string): { lang: string; line: number; lines: string[] }[] {
	const blocks: { lang: string; line: number; lines: string[] }[] = [];
	let open: { lang: string; line: number; lines: string[] } | undefined;
	fs.readFileSync(file, 'utf8')
		.split('\n')
		.forEach((text, index) => {
			const fence = /^\s*```(\S*)/.exec(text);
			if (fence && !open) open = { lang: fence[1], line: index + 2, lines: [] };
			else if (fence && open) {
				blocks.push(open);
				open = undefined;
			} else open?.lines.push(text);
		});
	return blocks;
}

const temp: string[] = [];
afterEach(() => {
	for (const dir of temp.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('skill references (Gamnoid #22)', () => {
	it('use `as any` in code only with a `// why:` comment on that line or the line above', () => {
		const unexplained: string[] = [];
		for (const file of markdownFiles(SKILL)) {
			for (const block of codeBlocks(file)) {
				block.lines.forEach((text, i) => {
					if (
						/\bas any\b/.test(text) &&
						!/\/\/ why:/.test(text) &&
						!/\/\/ why:/.test(block.lines[i - 1] ?? '')
					) {
						unexplained.push(`${path.relative(SKILL, file)}:${block.line + i}: ${text.trim()}`);
					}
				});
			}
		}
		expect(unexplained).toEqual([]);
	});

	it("entities.md's entity files type-check against MikroORM, self-reference included", () => {
		// Every ```ts block that starts with `// src/entities/<Name>.ts` is one file of an app
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-skill-entities-'));
		temp.push(dir);
		fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
		const files: string[] = [];
		for (const block of codeBlocks(path.join(SKILL, 'references', 'entities.md'))) {
			const name = /^\/\/ (src\/entities\/\w+\.ts)$/.exec(block.lines[0]?.trim() ?? '')?.[1];
			if (block.lang !== 'ts' || !name) continue;
			const file = path.join(dir, name);
			fs.mkdirSync(path.dirname(file), { recursive: true });
			fs.writeFileSync(file, block.lines.join('\n'));
			files.push(file);
		}
		expect(files.map(file => path.basename(file)).sort()).toEqual(['Brand.ts', 'Category.ts', 'Product.ts']);

		const tsc = path.join(ROOT, 'node_modules', '.bin', 'tsc');
		const args = ['--noEmit', '--strict', '--module', 'NodeNext', '--moduleResolution', 'NodeNext'];
		execFileSync(tsc, [...args, '--skipLibCheck', '--target', 'ES2020', ...files], { cwd: dir });
	}, 60_000);
});
