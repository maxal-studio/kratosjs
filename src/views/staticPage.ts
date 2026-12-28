/** Views without client JavaScript (`reply.view(name, props, { hydrate: false })`). */
import type { KratosRequest } from '../http/types';

const COMMENT = '<!--[\\s\\S]*?-->';
const ATTRIBUTES = `((?:"[^"]*"|'[^']*'|[^'">])*)`;
const SCRIPT = new RegExp(`${COMMENT}|<script\\b${ATTRIBUTES}>[\\s\\S]*?</script\\s*>`, 'gi');
const LINK = new RegExp(`${COMMENT}|<link\\b${ATTRIBUTES}>`, 'gi');

const MODULE_SCRIPT = /(?:^|\s)(?:type\s*=\s*(?:"module"|'module'|module(?=[\s/]|$))|nomodule(?=[\s=/]|$))/i;
const REL = /(?:^|\s)rel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;

/**
 * The HTML shell without its client: every module script (the app's entry; in development
 * Vite's client and the React refresh preamble) and `modulepreload` link. Other scripts of
 * the app's own `views.html` stay, and so do comments (the placeholders).
 */
export function withoutClientScripts(shell: string): string {
	return shell
		.replace(SCRIPT, (tag, attributes?: string) => (attributes && MODULE_SCRIPT.test(attributes) ? '' : tag))
		.replace(LINK, (tag, attributes?: string) => {
			const rel = attributes?.match(REL);
			const tokens = (rel?.[1] ?? rel?.[2] ?? rel?.[3] ?? '').toLowerCase().split(/\s+/);
			return tokens.includes('modulepreload') ? '' : tag;
		});
}

/** Requests whose error page is being rendered (see {@link markAnsweringError}). */
const answeringError = new WeakSet<KratosRequest>();

/**
 * The route failed and its error page is being rendered. A client-router write whose error
 * page is static then gets the JSON error with its status, instead of a 409 that sends the
 * browser on as if the write had worked. @internal
 */
export function markAnsweringError(req: KratosRequest): void {
	answeringError.add(req);
}

/** @internal */
export function isAnsweringError(req: KratosRequest): boolean {
	return answeringError.has(req);
}
