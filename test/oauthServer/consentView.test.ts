import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, expect, it } from 'vitest';
import type { OAuthConsentProps, Panel } from '../../src';
import { ViewService, type ViewRenderFn } from '../../src/views/ViewService';
import { answerOf, authorizeQuery, html, pkce, startOAuthPanel, type OAuthPanel } from './helpers';

const SHELL =
	'<html><head><!--kratos-head--><script type="module" src="/views/assets/entry.js"></script></head>' +
	'<body><div id="root"><!--kratos-app--></div><!--kratos-page--></body></html>';

function useViews(panel: Panel, appRoot: string, render: ViewRenderFn): void {
	const internals = panel as unknown as { _viewService: ViewService };
	const service = new ViewService(panel, panel.getResolvedViewsConfig(), { appRoot, mode: 'development' });
	service.bindDevServer({
		transformIndexHtml: async (_url: string, page: string) => page,
		ssrLoadModule: async () => ({ render }),
		collectCss: async () => [],
	} as never);
	internals._viewService = service;
}

let panel: OAuthPanel | undefined;
afterEach(async () => {
	await panel?.stop();
	panel = undefined;
});

it('renders your own view as a page without scripts, with the same protection', async () => {
	const pages: Array<OAuthConsentProps & Record<string, unknown>> = [];
	const render: ViewRenderFn = page => {
		pages.push(page.props as (typeof pages)[number]);
		return { html: `<main>${page.component}</main>`, headTags: '' };
	};
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-oauth-'));
	fs.writeFileSync(path.join(root, 'views.html'), SHELL);
	panel = await startOAuthPanel({
		oauth: { consentView: 'OAuthConsent' },
		configure: p => {
			(p as unknown as { shouldActivateViews: () => boolean }).shouldActivateViews = () => false;
			p.views({ version: 'v1' });
		},
	});
	useViews(panel.panel, root, render);
	const browser = await panel.browser();
	const page = await browser.get<string>(authorizeQuery(pkce().challenge), html);
	expect(page.status).toBe(200);
	expect(page.body).toContain('<main>OAuthConsent</main>');
	expect(page.body).not.toContain('<script');
	const csp = page.headers.get('content-security-policy')!;
	expect(csp).toContain("frame-ancestors 'none'");
	expect(csp).toContain("form-action 'self' http://127.0.0.1:49152");
	expect(csp.match(/form-action/g)).toHaveLength(1);
	expect(page.headers.get('cache-control')).toBe('no-store');

	const props = pages[0];
	expect(props).toMatchObject({
		step: 'consent',
		client: { id: 'launcher' },
		user: { id: '1', email: 'alice@example.com' },
		scopes: [{ name: 'library:read', description: 'See your library' }, { name: 'library:write' }],
	});
	const response = await browser.post(
		props.action,
		{ ...props.fields, decision: 'allow' },
		{ ...html, form: true, csrf: false },
	);
	expect(answerOf(response).get('code')).toBeTruthy();
});
