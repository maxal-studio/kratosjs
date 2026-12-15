import { navigateTo } from '../utils/browserNavigation';

/**
 * The `?redirect=` target the server's `viewAuth` puts on the login URL, if it is a
 * same-origin path: starts with a single `/` (not `//` or `/\`), no scheme, no
 * backslashes or control characters (browsers strip tabs/newlines, turning `/\t/x`
 * into `//x`). Anything else returns null and the panel opens as usual.
 */
export function safeRedirectPath(search: string): string | null {
	const target = new URLSearchParams(search).get('redirect');
	if (!target || !target.startsWith('/') || target.startsWith('//')) return null;
	// eslint-disable-next-line no-control-regex -- rejecting control characters is the point
	if (/[\\\u0000-\u001f\u007f]/.test(target)) return null;
	try {
		const url = new URL(target, window.location.origin);
		if (url.origin !== window.location.origin) return null;
		// Dot segments collapse (`/.//evil.com` -> `//evil.com`): check the result too
		if (url.pathname.startsWith('//') || url.pathname.startsWith('/\\')) return null;
		return url.pathname + url.search + url.hash;
	} catch {
		return null;
	}
}

/** On the login route, the safe redirect target (or null). */
export function pendingLoginRedirect(): string | null {
	if (!/\/login\/?$/.test(window.location.pathname)) return null;
	return safeRedirectPath(window.location.search);
}

/** Leave the panel for the pending redirect target, if any. Returns whether it did. */
export function followLoginRedirect(): boolean {
	const target = pendingLoginRedirect();
	if (!target) return false;
	navigateTo(target);
	return true;
}
