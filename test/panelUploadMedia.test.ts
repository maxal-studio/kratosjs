import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { BadRequestError, ForbiddenError, LocalMediaAdapter, Panel, verifyUploadReceipt } from '../src';
import { buildKratosRequest } from '../src/http/request';

/**
 * KJS-25: one programmatic upload API (panel.uploadMedia / req.uploadMedia) that
 * runs the same pipeline as the admin upload routes.
 */
describe('panel.uploadMedia', () => {
	let tmp: string;
	let panel: Panel;

	beforeEach(() => {
		tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-upload-'));
		panel = Panel.make('admin').mediaAdapters([
			new LocalMediaAdapter({ name: 'photos', uploadPath: path.join(tmp, 'photos'), publicUrl: '/photos' }),
		]);
	});

	afterEach(() => {
		fs.rmSync(tmp, { recursive: true, force: true });
	});

	it('stores the file and returns key, url, bucket and a receipt for the user', async () => {
		const user = { id: 'u1', email: 'a@b.c' };
		const result = await panel.uploadMedia(Buffer.from('jpeg'), {
			bucket: 'photos',
			path: 'receipts',
			filename: 'receipt.jpg',
			contentType: 'image/jpeg',
			user,
		});

		expect(result.bucket).toBe('photos');
		expect(result.key).toMatch(/^receipts\/receipt-[0-9a-f]{32}\.jpg$/);
		expect(result.url).toBe(`/photos/${result.key}`);
		expect(fs.readFileSync(path.join(tmp, 'photos', result.key), 'utf8')).toBe('jpeg');
		expect(
			verifyUploadReceipt(panel.getMediaSigner(), result.receipt, {
				userId: 'u1',
				bucket: 'photos',
				key: result.key,
			}),
		).toBe(true);
	});

	it('runs the lifecycle hooks, letting beforeMediaUpload transform the bytes', async () => {
		const after = vi.fn();
		panel.registerMediaHooks({
			beforeMediaUpload: [
				ctx => {
					ctx.file = Buffer.from('compressed');
					ctx.filename = 'small.webp';
				},
			],
			afterMediaUpload: [after],
		});
		const result = await panel.uploadMedia(Buffer.from('big'), { filename: 'a.png' });
		expect(result.key).toMatch(/^small-[0-9a-f]{32}\.webp$/);
		expect(fs.readFileSync(path.join(tmp, 'photos', result.key), 'utf8')).toBe('compressed');
		expect(after.mock.calls[0][0].result).toMatchObject({ key: result.key, bucket: 'photos' });
	});

	it('skips the upload access-check hook unless checkAccess is set', async () => {
		const check = vi.fn(() => false);
		panel.registerMediaUploadAccessCheckHook(check);

		await expect(panel.uploadMedia(Buffer.from('x'))).resolves.toMatchObject({ bucket: 'photos' });
		expect(check).not.toHaveBeenCalled();

		await expect(panel.uploadMedia(Buffer.from('x'), { checkAccess: true })).rejects.toBeInstanceOf(ForbiddenError);
		expect(check).toHaveBeenCalledOnce();
	});

	it('refuses a path outside the bucket and reports the failure to onMediaError', async () => {
		const onError = vi.fn();
		panel.registerMediaHooks({ onMediaError: [onError] });
		await expect(panel.uploadMedia(Buffer.from('x'), { path: '../../etc' })).rejects.toBeInstanceOf(
			BadRequestError,
		);
		expect(onError).toHaveBeenCalledOnce();
		expect(onError.mock.calls[0][0].error).toBeInstanceOf(BadRequestError);
	});

	it('rejects an unknown bucket and a missing file', async () => {
		await expect(panel.uploadMedia(Buffer.from('x'), { bucket: 'nope' })).rejects.toBeInstanceOf(BadRequestError);
		await expect(panel.uploadMedia(undefined as any)).rejects.toBeInstanceOf(BadRequestError);
	});

	it('req.uploadMedia uploads for the signed-in user and runs the access check', async () => {
		const seen: any[] = [];
		panel.registerMediaUploadAccessCheckHook(ctx => {
			seen.push(ctx.user?.id);
			return true;
		});
		const req = buildKratosRequest({ method: 'POST', url: '/x', protocol: 'http', headers: {}, panel } as any);
		req.authUser = { id: 'u7', email: 'u7@x.y' };

		const result = await req.uploadMedia(Buffer.from('x'), { filename: 'a.txt' });
		expect(seen).toEqual(['u7']);
		expect(
			verifyUploadReceipt(panel.getMediaSigner(), result.receipt, {
				userId: 'u7',
				bucket: 'photos',
				key: result.key,
			}),
		).toBe(true);
	});
});
