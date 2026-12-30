import { expect, it } from 'vitest';
import { actionTextClass, isDangerColor } from './actionColor';

it.each([
	['danger', 'text-danger-text'],
	['gray', 'text-fg-secondary'],
	// Classes of the app's own
	['text-red-600 dark:text-red-400', 'text-red-600 dark:text-red-400'],
	// No text colour in it: the text keeps its own instead of the browser's black
	[undefined, 'text-fg'],
	['', 'text-fg'],
	['purple', 'text-fg purple'],
	['constructor', 'text-fg constructor'],
	['font-bold text-sm', 'text-fg font-bold text-sm'],
])('color %s', (color, classes) => expect(actionTextClass(color)).toBe(classes));

it('knows a color that says danger', () => {
	expect(['danger', 'text-danger-text', 'text-red-600'].every(isDangerColor)).toBe(true);
	expect(['primary', 'text-green-600', undefined].some(isDangerColor)).toBe(false);
});
