import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, describe, expect, it } from 'vitest';
import {
	acceptedPrecompressed,
	adminFileCacheControl,
	isHashedBuildAsset,
	isUniqueUploadName,
	mountCacheControl,
	resolveStaticFile,
} from '../src/http/staticFiles';

/**
 * F4: static files (the admin bundle, upload folders, the views client's assets) were sent
 * without caching headers, so browsers revalidated every hashed asset on every load, and
 * never as the `.br`/`.gz` files a build can emit. The adapters' behaviour is checked by the
 * HTTP contract suite; these are the rules they share.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-static-'));
fs.writeFileSync(path.join(dir, 'app.js'), 'plain');
fs.writeFileSync(path.join(dir, 'app.js.gz'), 'gz');
fs.writeFileSync(path.join(os.tmpdir(), 'outside.txt'), 'secret');

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('static file rules (F4)', () => {
	it('negotiates br before gzip and honours q=0', () => {
		expect(acceptedPrecompressed('gzip, deflate, br')).toEqual(['br', 'gzip']);
		expect(acceptedPrecompressed('br;q=0, gzip;q=0.5')).toEqual(['gzip']);
		expect(acceptedPrecompressed('*')).toEqual(['br', 'gzip']);
		expect(acceptedPrecompressed('identity')).toEqual([]);
		expect(acceptedPrecompressed(undefined)).toEqual([]);
	});

	it('recognises hashed build assets and MediaAdapter upload names', () => {
		expect(isHashedBuildAsset('assets/index-B1c2D3e4.js')).toBe(true);
		expect(isHashedBuildAsset('assets/fonts/inter-a1B2c3D4_e.woff2')).toBe(true);
		expect(isHashedBuildAsset('assets/app.js')).toBe(false);
		expect(isHashedBuildAsset('favicon-12345678.ico')).toBe(false); // not under assets/
		expect(isUniqueUploadName(`2026/photo-${'ab'.repeat(16)}.png`)).toBe(true);
		expect(isUniqueUploadName('report-2024.pdf')).toBe(false);
	});

	it('caches hashed admin assets for good and never the HTML', () => {
		expect(adminFileCacheControl('assets/index-B1c2D3e4.js')).toBe('public, max-age=31536000, immutable');
		expect(adminFileCacheControl('index.html')).toBe('no-cache');
		expect(adminFileCacheControl('favicon.ico')).toBeUndefined();
		expect(mountCacheControl({ immutable: true }, 'x.js')).toContain('immutable');
		expect(mountCacheControl({}, `photo-${'ab'.repeat(16)}.png`)).toBeUndefined();
	});

	it('picks the precompressed sibling, never a file outside the folder', () => {
		const gz = resolveStaticFile(dir, 'app.js', { acceptEncoding: 'gzip, br', precompressed: true })!;
		expect(gz.filePath).toBe(path.join(dir, 'app.js.gz'));
		expect(gz.headers).toMatchObject({
			'Content-Encoding': 'gzip',
			'Content-Type': 'text/javascript; charset=utf-8',
			Vary: 'Accept-Encoding',
		});
		const upload = resolveStaticFile(dir, 'app.js', {
			acceptEncoding: 'gzip',
			precompressed: true,
			untrusted: true,
		})!;
		expect(upload.filePath).toBe(path.join(dir, 'app.js'));
		expect(upload.headers['X-Content-Type-Options']).toBe('nosniff');
		expect(resolveStaticFile(dir, '../outside.txt')).toBeUndefined();
		expect(resolveStaticFile(dir, 'missing.js')).toBeUndefined();
	});
});
