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

	it('round-trips values the server escaped for the HTML', () => {
		setSettings('{"apiBasePath":"/api","panelPath":"/","i18n":{"x":"\\u003c/script\\u003e \\u0026"}}');
		expect(readAdminSettings().i18n).toEqual({ x: '</script> &' });
	});

	it('falls back to the window globals of an older shell, then to defaults', () => {
		(window as unknown as Record<string, unknown>).__KRATOS_PANEL_PATH__ = '/legacy';
		expect(readAdminSettings().panelPath).toBe('/legacy');
		delete (window as unknown as Record<string, unknown>).__KRATOS_PANEL_PATH__;
		setSettings('not json');
		expect(readAdminSettings()).toEqual({ apiBasePath: '/api', panelPath: '/', i18n: {} });
	});
});
