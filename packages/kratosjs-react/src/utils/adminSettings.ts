import type { ClientI18nConfig } from '../i18n/buildClientI18n';

/**
 * The settings the KratosJs server writes into the admin HTML, as JSON data:
 * `<script type="application/json" id="kratos-settings">`. Data, not an inline script, so
 * the shell's Content-Security-Policy can forbid inline scripts.
 */
export interface AdminSettings {
	/** The panel API base path (e.g. `/kratosjs/api`) */
	apiBasePath: string;
	/** Where the admin UI is mounted (`/` at the domain root) */
	panelPath: string;
	/** The server-side i18n config: locales and every app/plugin catalog */
	i18n: ClientI18nConfig;
}

/** The id of the settings element (mirrors core's `ADMIN_SETTINGS_ELEMENT_ID`). */
export const ADMIN_SETTINGS_ELEMENT_ID = 'kratos-settings';

let cachedText: string | undefined;
let cachedSettings: Partial<AdminSettings> = {};

function readElement(): Partial<AdminSettings> {
	if (typeof document === 'undefined') return {};
	const text = document.getElementById(ADMIN_SETTINGS_ELEMENT_ID)?.textContent ?? undefined;
	if (text === cachedText) return cachedSettings;
	cachedText = text;
	try {
		const parsed: unknown = text ? JSON.parse(text) : {};
		cachedSettings = parsed && typeof parsed === 'object' ? (parsed as Partial<AdminSettings>) : {};
	} catch {
		cachedSettings = {};
	}
	return cachedSettings;
}

/**
 * The admin settings: the JSON element, else the `window.__KRATOS_*__` globals an older
 * server (or a custom shell) set, else the defaults.
 */
export function readAdminSettings(): AdminSettings {
	const fromElement = readElement();
	const legacy = (typeof window === 'undefined' ? {} : window) as unknown as Record<string, unknown>;
	const pick = <T>(value: unknown, ...fallbacks: unknown[]): T | undefined =>
		[value, ...fallbacks].find(candidate => candidate !== undefined && candidate !== null && candidate !== '') as
			| T
			| undefined;
	return {
		apiBasePath:
			pick<string>(fromElement.apiBasePath, legacy.__KRATOS_API_BASE_PATH__, legacy.__VALAJS_API_BASE_PATH__) ??
			'/api',
		panelPath:
			pick<string>(fromElement.panelPath, legacy.__KRATOS_PANEL_PATH__, legacy.__VALAJS_PANEL_PATH__) ?? '/',
		i18n: pick<ClientI18nConfig>(fromElement.i18n, legacy.__KRATOS_I18N__, legacy.__VALAJS_I18N__) ?? {},
	};
}
