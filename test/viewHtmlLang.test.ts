import { describe, expect, it } from 'vitest';
import { buildKratosRequest } from '../src/http/request';
import { ViewService } from '../src/views/ViewService';
import { applyHtmlLang } from '../src/views/htmlLang';
import { VIEW_HEADER } from '../src/views/protocol';
import type { Panel } from '../src/Panel';
import type { ResolvedViewsConfig } from '../src/views/types';

/**
 * KJS-30: a multilingual site needs `<html lang>` (and `dir`) per request, for screen
 * readers and search engines; the shell template fixed it.
 */
function panelStub(locales: string[], locale: string): Panel {
	return {
		resolveLocale: () => locale,
		getLocales: () => locales,
		getServerI18n: () => ({ getDir: (lng: string) => (lng === 'ar' ? 'rtl' : 'ltr') }),
		getAuthService: () => undefined,
		getViewGuards: () => [],
		csrfTokenFor: async () => 'csrf-token',
		getViewShareFns: () => [],
		getPublicMetadata: () => undefined,
		resolvePublicMetadata: async () => ({}),
	} as unknown as Panel;
}

async function viewPage(panel: Panel, config: Partial<ResolvedViewsConfig> = {}) {
	const service = new ViewService(
		panel,
		{ template: 'views.html', assetsBase: '/views/', loginPath: '/login', csrf: false, ...config },
		{ mode: 'development' },
	);
	const req = buildKratosRequest({
		method: 'GET',
		url: '/',
		protocol: 'http',
		headers: { [VIEW_HEADER.toLowerCase()]: 'true' },
		raw: {},
		panel,
	});
	let body = '';
	const reply: any = {
		status: () => reply,
		header: () => reply,
		cookie: () => reply,
		clearCookie: () => reply,
		getHeader: () => undefined,
		json: (value: unknown) => {
			body = JSON.stringify(value);
			return reply;
		},
	};
	await service.handleView(req, reply, 'Home', {});
	return JSON.parse(body);
}

describe('<html lang> per request', () => {
	it('a multilingual panel sends the request locale and its direction', async () => {
		const page = await viewPage(panelStub(['en', 'ar'], 'ar'));
		expect(page.lang).toBe('ar');
		expect(page.dir).toBe('rtl');
	});

	it('a single-locale site keeps the template lang', async () => {
		const page = await viewPage(panelStub(['en'], 'en'));
		expect(page.lang).toBeUndefined();
	});

	it('htmlLang: false turns it off; a function chooses the value', async () => {
		expect((await viewPage(panelStub(['en', 'sq'], 'sq'), { htmlLang: false })).lang).toBeUndefined();
		const chosen = await viewPage(panelStub(['en'], 'en'), { htmlLang: () => 'sq-AL' });
		expect(chosen.lang).toBe('sq-AL');
		expect(chosen.dir).toBe('ltr');
	});

	it('applyHtmlLang replaces or adds the attributes and refuses unsafe values', () => {
		expect(applyHtmlLang('<!doctype html>\n<html lang="en">\n<head>', 'sq', 'ltr')).toBe(
			'<!doctype html>\n<html lang="sq" dir="ltr">\n<head>',
		);
		expect(applyHtmlLang('<html class="x" dir="ltr">', 'ar', 'rtl')).toBe('<html class="x" dir="rtl" lang="ar">');
		expect(applyHtmlLang('<html>', 'de', undefined)).toBe('<html lang="de">');
		expect(applyHtmlLang('<html lang="en">', '"><script>', 'ltr')).toBe('<html lang="en">');
	});
});
