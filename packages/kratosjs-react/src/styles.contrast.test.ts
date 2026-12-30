import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { actionTextClass } from './utils/actionColor';

/**
 * WCAG AA contrast of the panel's colour tokens, in light and dark mode: text on buttons
 * 4.5:1 (1.4.3), focus rings and input borders 3:1 against the surface (1.4.11).
 */
const css = readFileSync(join(__dirname, 'styles.css'), 'utf8');

function block(selector: ':root' | '.dark'): Record<string, string> {
	const start = css.indexOf(`${selector} {`);
	const body = css.slice(start, css.indexOf('\n}', start));
	const tokens: Record<string, string> = {};
	for (const [, name, value] of body.matchAll(/--kratos-([\w-]+):\s*([^;]+);/g)) tokens[name] = value.trim();
	return tokens;
}
const light = block(':root');
const themes = { light, dark: { ...light, ...block('.dark') } };

function resolve(tokens: Record<string, string>, name: string): string {
	let value = tokens[name];
	for (let i = 0; i < 5 && value?.startsWith('var('); i++) value = tokens[value.slice(13, -1)];
	const mix = /^color-mix\(in srgb, var\(--kratos-([\w-]+)\) (\d+)%, (black|white)\)$/.exec(value ?? '');
	if (mix) {
		const [base, share, end] = [resolve(tokens, mix[1]), Number(mix[2]) / 100, mix[3] === 'white' ? 255 : 0];
		const parts = [1, 3, 5].map(i => Math.round(parseInt(base.slice(i, i + 2), 16) * share + end * (1 - share)));
		return `#${parts.map(part => part.toString(16).padStart(2, '0')).join('')}`;
	}
	if (!value || !/^#[0-9a-f]{6}$/i.test(value))
		throw new Error(`--kratos-${name} is not a plain hex colour: ${value}`);
	return value;
}
function luminance(hex: string): number {
	const [r, g, b] = [1, 3, 5].map(i => {
		const c = parseInt(hex.slice(i, i + 2), 16) / 255;
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
}

describe.each(Object.entries(themes))('%s theme', (_name, tokens) => {
	const c = (fg: string, bg: string) => contrast(resolve(tokens, fg), resolve(tokens, bg));

	it.each([
		['accent-fg', 'accent'],
		['accent-fg', 'accent-hover'],
		['danger-fg', 'danger'],
		['danger-fg', 'danger-hover'],
	])('%s on %s is 4.5:1 or more (button text)', (fg, bg) => {
		expect(c(fg, bg)).toBeGreaterThanOrEqual(4.5);
	});

	// Row menus, bulk bars and record pages: the word given to `Action.color()`, on what is behind it
	it.each(
		['danger', 'warning', 'success', 'primary', 'info', 'gray', 'secondary', undefined].flatMap(word =>
			['surface', 'surface-raised', 'hover'].map(bg => [word, bg] as const),
		),
	)('an action of color %s on %s is 4.5:1 or more', (word, bg) => {
		const [, token] = /^text-([\w-]+)$/.exec(actionTextClass(word))!;
		expect(c(token, bg)).toBeGreaterThanOrEqual(4.5);
	});

	it.each([
		['ring', 'surface'],
		['ring', 'bg'],
		['input-border', 'surface'],
		['danger', 'surface'],
	])('%s against %s is 3:1 or more (focus ring, field edge)', (fg, bg) => {
		expect(c(fg, bg)).toBeGreaterThanOrEqual(3);
	});
});
