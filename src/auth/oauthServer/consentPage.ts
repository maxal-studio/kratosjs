/** The OAuth server's own pages: plain HTML, no scripts, readable without the views system. */
import { randomBytes } from 'node:crypto';
import type { KratosReply } from '../../http/types.js';
import { resolveServerLocale, t } from '../../i18n/serverT.js';

/** What the consent page shows, and the props of a `consentView`. */
export interface OAuthConsentProps {
	/**
	 * `'consent'`: ask for the scopes, with the buttons `allow` and `deny`. `'signin'`: the sign-in
	 * is too long ago to approve with, with the buttons `signin` and `deny`.
	 */
	step: 'consent' | 'signin';
	client: { id: string; name: string };
	user: { id: string | number; name?: string; email?: string };
	scopes: Array<{ name: string; description: string }>;
	/** Post the form here, urlencoded, with every field of `fields` and a `decision` button. */
	action: string;
	fields: Record<string, string>;
}

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const e = (value: unknown): string => String(value).replace(/[&<>"']/g, character => ENTITIES[character]);

const STYLE = `
:root { color-scheme: light dark; --bg: #f4f4f5; --card: #fff; --text: #18181b; --muted: #52525b; --line: #e4e4e7; --main: #18181b; --on-main: #fff; }
@media (prefers-color-scheme: dark) { :root { --bg: #09090b; --card: #18181b; --text: #fafafa; --muted: #a1a1aa; --line: #3f3f46; --main: #fafafa; --on-main: #18181b; } }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 16px; background: var(--bg); color: var(--text); font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
main { width: 100%; max-width: 420px; padding: 32px 24px; background: var(--card); border: 1px solid var(--line); border-radius: 12px; overflow-wrap: anywhere; }
h1 { margin: 0 0 8px; font-size: 20px; line-height: 1.3; }
p { margin: 0 0 16px; color: var(--muted); }
ul { margin: 0 0 24px; padding: 0; list-style: none; border-top: 1px solid var(--line); }
li { padding: 12px 0; border-bottom: 1px solid var(--line); }
form { display: grid; gap: 8px; margin: 0; }
button { min-height: 44px; padding: 8px 16px; border: 1px solid var(--line); border-radius: 8px; background: transparent; color: inherit; font: inherit; font-weight: 600; cursor: pointer; }
button.main { border-color: var(--main); background: var(--main); color: var(--on-main); }
button:focus-visible { outline: 3px solid #3b82f6; outline-offset: 2px; }
small { display: block; margin-top: 16px; color: var(--muted); font-size: 14px; }
`;

function page(title: string, body: string, nonce: string): string {
	return `<!doctype html>
<html lang="${e(resolveServerLocale())}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${e(title)}</title>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`;
}

/** The headers of every page here, whatever the panel's settings are. */
function send(reply: KratosReply, title: string, body: string, formAction: string): void {
	const nonce = randomBytes(16).toString('base64');
	reply.header(
		'Content-Security-Policy',
		`default-src 'none'; style-src 'nonce-${nonce}'; form-action ${formAction}; base-uri 'none'; frame-ancestors 'none'`,
	);
	setPageHeaders(reply);
	reply.html(page(title, body, nonce));
}

/** @internal */
export function setPageHeaders(reply: KratosReply): void {
	reply.header('X-Frame-Options', 'DENY');
	reply.header('Referrer-Policy', 'same-origin');
	reply.header('X-Content-Type-Options', 'nosniff');
	reply.header('Cache-Control', 'no-store');
}

/** @internal */
export function sendConsentPage(reply: KratosReply, props: OAuthConsentProps, formActionSource: string): void {
	const client = { client: props.client.name };
	const who = props.user.email ?? props.user.name ?? String(props.user.id);
	const fields = Object.entries(props.fields)
		.map(([name, value]) => `<input type="hidden" name="${e(name)}" value="${e(value)}">`)
		.join('\n');
	const button = (decision: string, label: string, main = false) =>
		`<button${main ? ' class="main"' : ''} name="decision" value="${decision}">${e(label)}</button>`;
	const signIn = props.step === 'signin';
	const title = t(signIn ? 'core:oauth.signin_title' : 'core:oauth.consent_title', client);
	const body = [
		`<h1>${e(title)}</h1>`,
		`<p>${e(t(signIn ? 'core:oauth.signin_text' : 'core:oauth.consent_user', { ...client, user: who }))}</p>`,
		...(signIn ? [] : [`<ul>\n${props.scopes.map(scope => `<li>${e(scope.description)}</li>`).join('\n')}\n</ul>`]),
		`<form method="post" action="${e(props.action)}">`,
		fields,
		signIn
			? button('signin', t('core:oauth.signin_button'), true)
			: button('allow', t('core:oauth.allow_button'), true),
		button('deny', t('core:oauth.deny_button')),
		'</form>',
		...(signIn ? [] : [`<small>${e(t('core:oauth.consent_warning', client))}</small>`]),
	].join('\n');
	send(reply, title, body, `'self' ${formActionSource}`);
}

/** A page for a request that can't be answered to the client. @internal */
export function sendErrorPage(reply: KratosReply, status: number, description: string): void {
	const title = t('core:oauth.error_title');
	reply.status(status);
	send(reply, title, `<h1>${e(title)}</h1>\n<p>${e(description)}</p>`, "'none'");
}
