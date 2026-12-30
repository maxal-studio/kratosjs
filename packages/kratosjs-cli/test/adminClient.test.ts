import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { scaffoldAdminClient } from '../../../src/scaffold/adminClient';
import { transformAdminIndexHtml } from '../../../src/http/adminSpa';

// The core runtime scaffold (src/scaffold/adminClient.ts, run by panel.start() in
// development) must write exactly what `kratosjs init` / `kratosjs new` write, and the
// server must fill the placeholders those templates use.

const TEMPLATE_DIR = path.join(__dirname, '..', 'templates', 'admin-client');
let tmp: string;

afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function templateFiles(dir = TEMPLATE_DIR): string[] {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
		const full = path.join(dir, entry.name);
		return entry.isDirectory() ? templateFiles(full) : [path.relative(TEMPLATE_DIR, full)];
	});
}

describe('runtime admin client scaffold', () => {
	it('writes the same files as the CLI admin-client template', () => {
		tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-admin-scaffold-'));
		const result = scaffoldAdminClient(tmp);
		const expected = templateFiles().sort();
		expect([...result.created].sort()).toEqual(expected);
		for (const file of expected) {
			expect([file, fs.readFileSync(path.join(tmp, file), 'utf8')]).toEqual([
				file,
				fs.readFileSync(path.join(TEMPLATE_DIR, file), 'utf8'),
			]);
		}
		expect(fs.readFileSync(path.join(tmp, 'src', 'admin', 'main.tsx'), 'utf8')).toContain('virtual:kratos-client');
	});

	it('the app template ships the same admin entry files', () => {
		for (const file of templateFiles()) {
			expect([file, fs.readFileSync(path.join(__dirname, '..', 'templates', 'app', file), 'utf8')]).toEqual([
				file,
				fs.readFileSync(path.join(TEMPLATE_DIR, file), 'utf8'),
			]);
		}
	});
});

describe('admin index.html placeholders', () => {
	const panel = {
		getTitle: () => 'Shop admin',
		getFavicon: () => '/assets/icon.png',
		getBasePath: () => '/kratosjs/api',
		getPanelPath: () => '/admin',
		getClientI18nConfig: () => ({ locales: ['en'] }),
	} as any;

	const shell = (prefix: string) =>
		`<head><!-- ${prefix}_PANEL_FAVICON --><!-- ${prefix}_PANEL_TITLE --><!-- ${prefix}_PANEL_SETTINGS --></head>`;

	for (const prefix of ['KRATOS', 'VALAJS']) {
		it(`fills the ${prefix}_* placeholders`, () => {
			const html = transformAdminIndexHtml(panel, shell(prefix));
			expect(html).not.toContain('<!--');
			expect(html).toContain('<title>Shop admin</title>');
			expect(html).toContain('<link rel="icon" type="image/png" href="/assets/icon.png" />');
			// Settings travel as JSON data, not an inline script (a strict CSP allows no inline scripts)
			expect(html).toContain(
				'<script type="application/json" id="kratos-settings">' +
					'{"apiBasePath":"/kratosjs/api","panelPath":"/admin","title":"Shop admin","i18n":{"locales":["en"]}}</script>',
			);
			expect(html).not.toContain('window.__');
			expect(html).not.toContain('__VALAJS_');
		});
	}
});
