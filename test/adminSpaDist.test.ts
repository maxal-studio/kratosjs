import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { Panel } from '../src/Panel';
import { AdminSpaService } from '../src/http/adminSpa';
// @ts-expect-error — plain .mjs entry, typed by vite/index.d.mts for apps
import { kratosAdminVite } from '../vite/index.mjs';

// KJS-05: the admin client builds into its own folder, so `vite build` (which empties
// its outDir) never deletes the server files `tsc` writes for src/admin/*.ts.

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function appWith(...distFolders: string[]): string {
	const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-spa-dist-'));
	dirs.push(appRoot);
	for (const folder of distFolders) {
		fs.mkdirSync(path.join(appRoot, 'dist', folder), { recursive: true });
		fs.writeFileSync(path.join(appRoot, 'dist', folder, 'index.html'), `<html>${folder}</html>`);
	}
	return appRoot;
}

describe('admin client output folder', () => {
	it('kratosAdminVite() builds into dist/admin-client', () => {
		expect(kratosAdminVite().build.outDir).toBe('dist/admin-client');
		expect(kratosAdminVite({ outDir: 'build/ui' }).build.outDir).toBe('build/ui');
	});

	it('serves dist/admin-client, ahead of a stale dist/admin', () => {
		const appRoot = appWith('admin-client', 'admin');
		const spa = new AdminSpaService(Panel.make('admin'), { appRoot, mode: 'production' });
		expect(spa.adminDistDir).toBe(path.join(appRoot, 'dist', 'admin-client'));
	});

	it('still serves an older build in dist/admin', () => {
		const appRoot = appWith('admin');
		const spa = new AdminSpaService(Panel.make('admin'), { appRoot, mode: 'production' });
		expect(spa.adminDistDir).toBe(path.join(appRoot, 'dist', 'admin'));
	});

	it('names both folders when no build exists', () => {
		const appRoot = appWith();
		expect(() => new AdminSpaService(Panel.make('admin'), { appRoot, mode: 'production' })).toThrow(
			/dist[\\/]admin-client/,
		);
	});
});
