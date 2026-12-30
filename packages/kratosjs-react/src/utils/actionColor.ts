/** The words `Action.color()` takes, as text colours readable (4.5:1) in both themes. */
const TEXT_COLORS = new Map([
	['danger', 'text-danger-text'],
	['warning', 'text-warning-text'],
	['success', 'text-success-text'],
	['primary', 'text-accent-text'],
	['info', 'text-accent-text'],
	['gray', 'text-fg-secondary'],
	['secondary', 'text-fg-secondary'],
]);
const SETS_TEXT_COLOR =
	/(^|\s)text-(?!(?:xs|sm|base|lg|\d?xl|left|center|right|justify|start|end|wrap|nowrap|balance|pretty|ellipsis|clip)(\s|$))/;

/**
 * The classes of an action's text for its `color()`: one of the words, or CSS classes of the
 * app's own. Without a colour, or with a word that is none, the text keeps its own (`base`).
 */
export function actionTextClass(color: string | undefined, base = 'text-fg'): string {
	const word = color?.trim();
	if (!word) return base;
	return TEXT_COLORS.get(word) ?? (SETS_TEXT_COLOR.test(word) ? word : `${base} ${word}`);
}

/** Whether an action's colour (a word, or classes) says it destroys something. */
export const isDangerColor = (color: unknown) => typeof color === 'string' && /danger|\bred\b/.test(color);
