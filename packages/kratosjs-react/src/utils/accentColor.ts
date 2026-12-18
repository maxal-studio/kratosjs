const DARK_TEXT = '#0b0b0d';
const LIGHT_TEXT = '#ffffff';

function luminance(hex: string): number {
	const [r, g, b] = [0, 2, 4].map(i => {
		const c = parseInt(hex.slice(i, i + 2), 16) / 255;
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * The text colour (white or near-black) with the higher WCAG contrast on a hex `accentColor`
 * (`#rgb` or `#rrggbb`), or null for a colour it can't read (named, `oklch()`, ...): the
 * theme's `--kratos-accent-fg` applies then.
 */
export function readableTextOn(color: string): string | null {
	const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
	if (!match) return null;
	const hex =
		match[1].length === 3
			? match[1]
					.split('')
					.map(c => c + c)
					.join('')
			: match[1];
	const l = luminance(hex);
	const withLight = 1.05 / (l + 0.05);
	const withDark = (l + 0.05) / (luminance(DARK_TEXT.slice(1)) + 0.05);
	return withLight >= withDark ? LIGHT_TEXT : DARK_TEXT;
}
