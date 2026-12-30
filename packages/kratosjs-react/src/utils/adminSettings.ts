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
	/** The panel's name, if it has one */
	title?: string;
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
 * The admin settings from the JSON element, else the defaults (`'/api'`, `'/'`, `{}`).
 * The 4.x `window.__KRATOS_*__` / `__VALAJS_*__` globals are not read: the server no longer
 * sets them (it ships with this client), and a global is something injected HTML can
 * clobber (`<a id="__KRATOS_API_BASE_PATH__">`).
 */
export function readAdminSettings(): AdminSettings {
	const fromElement = readElement();
	const text = (value: unknown, fallback: string) => (typeof value === 'string' && value !== '' ? value : fallback);
	const i18n = fromElement.i18n;
	return {
		apiBasePath: text(fromElement.apiBasePath, '/api'),
		panelPath: text(fromElement.panelPath, '/'),
		...(typeof fromElement.title === 'string' && fromElement.title ? { title: fromElement.title } : {}),
		i18n: i18n && typeof i18n === 'object' ? i18n : {},
	};
}
