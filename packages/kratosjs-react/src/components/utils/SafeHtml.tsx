import React from 'react';
import DOMPurify, { type DOMPurify as DOMPurifyInstance } from 'dompurify';

/**
 * The one place the admin client turns a string into live markup.
 *
 * Record data is attacker-controlled (any user who can edit a record can store
 * `<img src=x onerror=…>`), so titles and labels are always rendered as text and only
 * genuine HTML content (rich text, `renderHtml` fields, `stripHtml(false)` columns) goes
 * through here, sanitised with DOMPurify.
 */

let purifier: DOMPurifyInstance | null = null;

function getPurifier(): DOMPurifyInstance | null {
	if (purifier) return purifier;
	if (typeof window === 'undefined') return null;
	// A private instance, so the hooks below don't leak into plugins that use DOMPurify.
	const instance = DOMPurify(window);
	if (!instance.isSupported) return null;
	instance.addHook('afterSanitizeAttributes', node => {
		const el = node as Element;
		// Links that open a new tab must not hand the opener to the target page.
		if (el.tagName === 'A' && el.getAttribute('target')) {
			el.setAttribute('rel', 'noopener noreferrer');
		}
		// Rich-text embeds (video providers) are iframes: allow them only over https.
		if (el.tagName === 'IFRAME' && !/^https:\/\//i.test(el.getAttribute('src') ?? '')) {
			el.remove();
		}
	});
	purifier = instance;
	return instance;
}

/** Sanitise an HTML string for insertion into the DOM. Returns null where no DOM exists. */
export function sanitizeHtml(html: string): string | null {
	const p = getPurifier();
	if (!p) return null;
	return p.sanitize(html, {
		ADD_TAGS: ['iframe'],
		ADD_ATTR: ['target', 'allow', 'allowfullscreen', 'frameborder'],
	});
}

export interface SafeHtmlProps extends Omit<React.HTMLAttributes<HTMLElement>, 'children' | 'dangerouslySetInnerHTML'> {
	/** Untrusted HTML; sanitised before rendering. */
	html: string | null | undefined;
	/** Wrapper element (default `div`). */
	as?: 'div' | 'span';
}

/** Renders sanitised HTML. Without a DOM (SSR) it renders the raw string as text. */
export function SafeHtml({ html, as: Tag = 'div', ...rest }: SafeHtmlProps) {
	const source = html == null ? '' : String(html);
	const clean = React.useMemo(() => sanitizeHtml(source), [source]);
	if (clean === null) return <Tag {...rest}>{source}</Tag>;
	return <Tag {...rest} dangerouslySetInnerHTML={{ __html: clean }} />;
}
