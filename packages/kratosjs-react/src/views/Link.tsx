import React, { type AnchorHTMLAttributes, type MouseEvent } from 'react';
import { router } from './router';
import { navigateTo } from '../utils/browserNavigation';

export interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> {
	href: string;
	method?: 'get' | 'post' | 'put' | 'patch' | 'delete';
	data?: Record<string, unknown>;
	only?: string[];
	except?: string[];
	preserveScroll?: boolean;
	replace?: boolean;
}

/** True for a plain left-click without modifier keys (let the browser handle the rest). */
function isPlainClick(event: MouseEvent): boolean {
	return !(
		event.defaultPrevented ||
		event.button !== 0 ||
		event.metaKey ||
		event.ctrlKey ||
		event.shiftKey ||
		event.altKey
	);
}

/** False for links to another origin and for #anchors on the page already shown. */
function isRouterLink(href: string): boolean {
	if (typeof window === 'undefined') return true;
	const target = new URL(href, window.location.href);
	if (target.origin !== window.location.origin) return false;
	const samePage = target.pathname === window.location.pathname && target.search === window.location.search;
	return !(samePage && (target.hash || href.startsWith('#')));
}

/**
 * Client-side navigation link. Renders an `<a>` but intercepts plain clicks to do
 * (no full reload). Modifier-clicks fall through to
 * the browser (open in new tab, etc.).
 */
export function Link({
	href,
	method = 'get',
	data,
	only,
	except,
	preserveScroll,
	replace,
	onClick,
	children,
	...rest
}: LinkProps) {
	const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
		onClick?.(event as any);
		if (!isPlainClick(event)) return;
		// GET links the browser handles better: another site, or an #anchor on this page
		if (method === 'get' && !isRouterLink(href)) return;
		event.preventDefault();
		const options = { only, except, preserveScroll, replace };
		if (method === 'get') {
			// The click was taken over: if the visit fails (network error, bad answer),
			// let the browser load the page instead of leaving the click doing nothing.
			router.get(href, options).catch(() => navigateTo(href));
		} else {
			router.request(method.toUpperCase(), href, { ...options, data }).catch(error => {
				console.error(`[kratosjs] ${method.toUpperCase()} ${href} failed:`, error);
			});
		}
	};

	return (
		<a href={href} onClick={handleClick} {...rest}>
			{children}
		</a>
	);
}
