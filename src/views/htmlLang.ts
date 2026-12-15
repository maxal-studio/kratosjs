/** A BCP 47 language tag: letters, digits and hyphens (`en`, `sq-AL`, `zh-Hant-TW`). */
const LANG_TAG = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/;

/** Whether a value is safe to use as `<html lang>`. */
export function isLanguageTag(value: unknown): value is string {
	return typeof value === 'string' && value.length <= 35 && LANG_TAG.test(value);
}

/**
 * Set `lang` (and `dir`) on the shell template's `<html>` tag, replacing the values it
 * has. An invalid language tag leaves the template unchanged.
 */
export function applyHtmlLang(template: string, lang: string, dir: 'ltr' | 'rtl' | undefined): string {
	if (!isLanguageTag(lang)) return template;
	return template.replace(/<html\b([^>]*)>/i, (_match, attributes: string) => {
		let attrs = setAttribute(attributes, 'lang', lang);
		if (dir === 'ltr' || dir === 'rtl') attrs = setAttribute(attrs, 'dir', dir);
		return `<html${attrs}>`;
	});
}

function setAttribute(attributes: string, name: string, value: string): string {
	const pattern = new RegExp(`(\\s${name}\\s*=\\s*)("[^"]*"|'[^']*'|[^\\s>]+)`, 'i');
	if (pattern.test(attributes)) return attributes.replace(pattern, (_m, prefix: string) => `${prefix}"${value}"`);
	return `${attributes} ${name}="${value}"`;
}
