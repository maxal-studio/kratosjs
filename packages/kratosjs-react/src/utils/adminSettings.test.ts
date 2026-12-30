import { afterEach, describe, expect, it } from 'vitest';
import { readAdminSettings } from './adminSettings';
import { getPanelBasePath } from './panelPath';

// The server writes the admin settings as JSON data (#kratos-settings), not an inline
// script: the shell's CSP allows no inline scripts (Gamnoid #39).

function setSettings(json: string | undefined): void {
	document.getElementById('kratos-settings')?.remove();
	if (json === undefined) return;
	const element = document.createElement('script');
	element.type = 'application/json';
	element.id = 'kratos-settings';
	element.textContent = json;
	document.head.appendChild(element);
}

afterEach(() => {
	setSettings(undefined);
	delete (window as unknown as Record<string, unknown>).__KRATOS_PANEL_PATH__;
	delete (window as unknown as Record<string, unknown>).__KRATOS_API_BASE_PATH__;
});

describe('readAdminSettings', () => {
	it('reads the JSON settings element', () => {
		setSettings('{"apiBasePath":"/kratosjs/api","panelPath":"/admin","i18n":{"locales":["en"]}}');
		expect(readAdminSettings()).toEqual({
			apiBasePath: '/kratosjs/api',
			panelPath: '/admin',
			i18n: { locales: ['en'] },
		});
		expect(getPanelBasePath()).toBe('/admin');
	});

	it("has the panel's name only when the server sends one", () => {
		setSettings('{"title":"Shop"}');
		expect(readAdminSettings().title).toBe('Shop');
		setSettings('{"title":7}');
		expect(readAdminSettings()).not.toHaveProperty('title');
	});

	it('round-trips values the server escaped for the HTML', () => {
		setSettings('{"apiBasePath":"/api","panelPath":"/","i18n":{"x":"\\u003c/script\\u003e \\u0026"}}');
		expect(readAdminSettings().i18n).toEqual({ x: '</script> &' });
	});

	it('ignores window globals (DOM clobbering), using the defaults without the element', () => {
		// The 4.x globals are not read: an injected <a id="__KRATOS_PANEL_PATH__"> or an
		// older shell's script could set them. Server and client ship together.
		(window as unknown as Record<string, unknown>).__KRATOS_PANEL_PATH__ = '/legacy';
		(window as unknown as Record<string, unknown>).__KRATOS_API_BASE_PATH__ = '//evil.example';
		expect(readAdminSettings()).toEqual({ apiBasePath: '/api', panelPath: '/', i18n: {} });
		setSettings('not json');
		expect(readAdminSettings()).toEqual({ apiBasePath: '/api', panelPath: '/', i18n: {} });
		setSettings('{"apiBasePath":"","panelPath":42}');
		expect(readAdminSettings()).toEqual({ apiBasePath: '/api', panelPath: '/', i18n: {} });
	});
});
