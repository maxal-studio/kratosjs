/**
 * Text every store accepts: half a surrogate pair (an emoji cut by a length limit) breaks Redis's
 * JSON decoder, and PostgreSQL refuses NUL. Both become U+FFFD.
 */
export function storableText(text: string): string {
	// eslint-disable-next-line no-control-regex
	return text.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]|\u0000/g, m => (m.length === 2 ? m : '\uFFFD'));
}
