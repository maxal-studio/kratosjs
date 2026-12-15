import React, { createContext, useContext, useEffect, type ReactNode } from 'react';

/**
 * Head management. On the server a collector accumulates the nodes so the SSR
 * renderer can serialize them into `<!--kratos-head-->`; on the client they are
 * applied to `document.head` imperatively (title + meta + link), covering the SEO
 * essentials without pulling in a helmet dependency.
 */
export interface HeadCollector {
	isServer: boolean;
	collect(node: ReactNode): void;
}

export const HeadContext = createContext<HeadCollector | null>(null);

/** Server-side collector: stores head nodes for the SSR renderer to serialize. */
export function createServerHeadCollector(): HeadCollector & { nodes: ReactNode[] } {
	const nodes: ReactNode[] = [];
	return {
		isServer: true,
		nodes,
		collect(node) {
			nodes.push(node);
		},
	};
}

function extractText(children: ReactNode): string {
	if (children == null) return '';
	if (typeof children === 'string' || typeof children === 'number') return String(children);
	if (Array.isArray(children)) return children.map(extractText).join('');
	return '';
}

const ATTR_ALIASES: Record<string, string> = {
	className: 'class',
	httpEquiv: 'http-equiv',
	charSet: 'charset',
};

/** Marks head tags rendered by the server, so the client adopts them instead of adding twin tags. */
export const HEAD_MARKER = 'data-kratos-head';

/** Server: add the marker to every meta / link / base element of a `<Head>` child list. */
export function markHeadNodes(children: ReactNode): ReactNode {
	return React.Children.map(children, child => {
		if (!React.isValidElement(child)) return child;
		if (child.type === 'meta' || child.type === 'link' || child.type === 'base') {
			return React.cloneElement(child as React.ReactElement<Record<string, unknown>>, { [HEAD_MARKER]: '' });
		}
		return child;
	});
}

/** Link relations a page has at most one of (per hreflang): matched without the href. */
const SINGLE_LINK_RELS = new Set([
	'canonical',
	'icon',
	'shortcut icon',
	'manifest',
	'apple-touch-icon',
	'prev',
	'next',
]);

/**
 * The identity of a head tag: two tags with the same key describe the same thing
 * (the page's description, its canonical URL...). `undefined` = no identity, always added.
 */
export function headTagKey(type: string, attrs: Record<string, string | undefined>): string | undefined {
	if (type === 'base') return 'base';
	if (type === 'meta') {
		if (attrs.charset !== undefined) return 'meta:charset';
		for (const name of ['name', 'property', 'http-equiv', 'itemprop']) {
			if (attrs[name]) return `meta:${name}=${attrs[name]!.toLowerCase()}`;
		}
		return undefined;
	}
	if (type === 'link' && attrs.rel) {
		const rel = attrs.rel.toLowerCase();
		const lang = attrs.hreflang ? `:${attrs.hreflang.toLowerCase()}` : '';
		if (SINGLE_LINK_RELS.has(rel)) return `link:${rel}${lang}`;
		return attrs.href ? `link:${rel}${lang}:${attrs.href}` : undefined;
	}
	return undefined;
}

function elementKey(el: Element): string | undefined {
	const attrs: Record<string, string> = {};
	for (const attr of Array.from(el.attributes)) attrs[attr.name] = attr.value;
	return headTagKey(el.tagName.toLowerCase(), attrs);
}

/** Head elements owned by a mounted `<Head>` (not adoptable by another one). */
const claimed = new WeakSet<Element>();

/** The first unclaimed element in document.head with the key, server-rendered ones first. */
function findExisting(type: string, key: string): Element | undefined {
	const candidates = Array.from(document.head.querySelectorAll(type)).filter(
		el => !claimed.has(el) && elementKey(el) === key,
	);
	return candidates.find(el => el.hasAttribute(HEAD_MARKER)) ?? candidates[0];
}

function setAttributes(el: Element, attrs: Record<string, string>): void {
	for (const attr of Array.from(el.attributes)) {
		if (!(attr.name in attrs)) el.removeAttribute(attr.name);
	}
	for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
}

function applyHeadOnClient(children: ReactNode): (() => void) | undefined {
	if (children == null) return undefined;
	const created: Element[] = [];
	/** Template tags (from views.html) this page overrode, with their original attributes. */
	const overridden: Array<{ el: Element; attrs: Record<string, string> }> = [];
	let previousTitle: string | undefined;

	React.Children.forEach(children, child => {
		if (!React.isValidElement(child)) return;
		const type = child.type;
		const props = child.props as Record<string, unknown>;
		if (type === 'title') {
			previousTitle = document.title;
			document.title = extractText(props.children as ReactNode);
			return;
		}
		if (type === 'meta' || type === 'link' || type === 'base') {
			const attrs: Record<string, string> = {};
			for (const [key, value] of Object.entries(props)) {
				if (key === 'children' || value == null) continue;
				attrs[ATTR_ALIASES[key] ?? key] = String(value);
			}
			attrs[HEAD_MARKER] = '';

			const key = headTagKey(type, attrs);
			const existing = key ? findExisting(type, key) : undefined;
			if (existing?.hasAttribute(HEAD_MARKER)) {
				// Rendered by the server for this page: adopt it
				setAttributes(existing, attrs);
				claimed.add(existing);
				created.push(existing);
				return;
			}
			if (existing) {
				// A default from the HTML template: override it, restore it on unmount
				const original: Record<string, string> = {};
				for (const attr of Array.from(existing.attributes)) original[attr.name] = attr.value;
				setAttributes(existing, attrs);
				claimed.add(existing);
				overridden.push({ el: existing, attrs: original });
				return;
			}
			const el = document.createElement(type);
			setAttributes(el, attrs);
			document.head.appendChild(el);
			claimed.add(el);
			created.push(el);
		}
	});

	return () => {
		if (previousTitle !== undefined) document.title = previousTitle;
		for (const el of created) {
			claimed.delete(el);
			el.remove();
		}
		for (const { el, attrs } of overridden) {
			claimed.delete(el);
			setAttributes(el, attrs);
		}
	};
}

/**
 * Declare document head tags (title, meta, link) for the current page. Works in
 * SSR (serialized into the shell) and on the client (applied on mount, reverted on
 * unmount/navigation).
 *
 * ```tsx
 * <Head>
 *   <title>{post.title}</title>
 *   <meta name="description" content={post.excerpt} />
 * </Head>
 * ```
 */
export function Head({ children }: { children: ReactNode }): null {
	const collector = useContext(HeadContext);
	const isServer = collector?.isServer ?? false;

	// Client application (no-op on the server: effects don't run during renderToString,
	// and we pass null so the hook stays unconditional).
	useEffect(() => {
		if (isServer) return undefined;
		return applyHeadOnClient(children);
	}, [children, isServer]);

	if (collector?.isServer) {
		collector.collect(children);
	}
	return null;
}
