import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Panel } from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';

// A production start without the views build says so at start(), not per request.

function appWithViewsSource(): string {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-views-start-'));
	fs.writeFileSync(path.join(root, 'views.html'), '<!--kratos-app-->');
	fs.mkdirSync(path.join(root, 'src', 'views'), { recursive: true });
	fs.writeFileSync(path.join(root, 'src', 'views', 'entry-server.tsx'), 'export {}');
	return root;
}

describe('views build check at start() in production', () => {
	const env = process.env.NODE_ENV;
	let adapter: InMemoryHttpAdapter;

	beforeEach(() => {
		process.env.NODE_ENV = 'production';
		adapter = new InMemoryHttpAdapter();
	});

	afterEach(async () => {
		process.env.NODE_ENV = env;
		vi.restoreAllMocks();
		await adapter.close().catch(() => {});
	});

	it('warns when the app has views but no build', async () => {
		vi.spyOn(process, 'cwd').mockReturnValue(appWithViewsSource());
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const panel = Panel.make('site').httpAdapter(adapter).adminClient(false).auth(false);
		await panel.start(0);
		const messages = warn.mock.calls.map(call => String(call[0]));
		expect(messages.some(m => m.includes('no views build') && m.includes('build:views'))).toBe(true);
		expect(() => panel.getViewService()).toThrow(/build:views/);
	});

	it('stays quiet for an app without views', async () => {
		vi.spyOn(process, 'cwd').mockReturnValue(fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-api-')));
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		await Panel.make('api').httpAdapter(adapter).adminClient(false).auth(false).start(0);
		expect(warn.mock.calls.some(call => String(call[0]).includes('views build'))).toBe(false);
	});

	it('fails start() before the adapter is set up when panel.views() is called', async () => {
		vi.spyOn(process, 'cwd').mockReturnValue(appWithViewsSource());
		const init = vi.spyOn(adapter, 'init');
		const panel = Panel.make('site').httpAdapter(adapter).adminClient(false).auth(false).views();
		await expect(panel.start(0)).rejects.toThrow(/build:views/);
		expect(init).not.toHaveBeenCalled();
	});
});
