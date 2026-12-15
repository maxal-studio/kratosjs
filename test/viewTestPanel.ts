import fs from 'fs';
import os from 'os';
import path from 'path';
import { Panel } from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';
import { ViewService, type ViewRenderFn } from '../src/views/ViewService';
import type { ViewPage } from '../src/views/protocol';

/**
 * A panel whose views render without Vite: the SSR bundle is replaced by a fake dev
 * server whose `render()` prints the page, so both the HTML (first load) and the JSON
 * (client router) answers can be tested end to end on the framework-free adapter.
 */

const TEMPLATE = '<html><head><!--kratos-head--></head><body><!--kratos-app--><!--kratos-page--></body></html>';

export const fakeRender: ViewRenderFn = (page: ViewPage) => ({
	html: `<main data-component="${page.component}">${JSON.stringify(page.props.message ?? '')}</main>`,
	headTags: '',
});

/** Start a panel whose views render through {@link fakeRender}. */
export async function startViewPanel(configure: (panel: Panel) => void): Promise<{
	panel: Panel;
	adapter: InMemoryHttpAdapter;
	baseUrl: string;
}> {
	const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-views-'));
	fs.writeFileSync(path.join(appRoot, 'views.html'), TEMPLATE);
	const adapter = new InMemoryHttpAdapter();
	const panel = Panel.make('site').httpAdapter(adapter).adminClient(false);
	configure(panel);
	// The real views machinery stays off (it would scaffold the client into the cwd and
	// start Vite); the fake service below is installed after start()
	(panel as unknown as { shouldActivateViews: () => boolean }).shouldActivateViews = () => false;
	await panel.start(0);
	const service = new ViewService(panel, panel.getResolvedViewsConfig(), { appRoot, mode: 'development' });
	service.bindDevServer({
		transformIndexHtml: async (_url: string, html: string) => html,
		ssrLoadModule: async () => ({ render: fakeRender }),
	} as never);
	(panel as unknown as { _viewService: ViewService })._viewService = service;
	return { panel, adapter, baseUrl: `http://127.0.0.1:${adapter.getPort()}` };
}

export const asView = { 'X-Kratos-View': 'true', Accept: 'application/json' };
export const asBrowser = { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' };
