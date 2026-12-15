import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
	LocalMediaAdapter,
	MediaSigner,
	issueUploadReceipt,
	verifyUploadReceipt,
	isSafeMediaKey,
	untrustedFileHeaders,
	BadRequestError,
} from '../src';
import { MediaController } from '../src/panel/controllers/MediaController';

/**
 * KJS-21 (path containment) and KJS-26 (unguessable names, private local files).
 */
describe('LocalMediaAdapter security', () => {
	let tmp: string;
	let root: string;
	let adapter: LocalMediaAdapter;

	beforeEach(() => {
		tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-media-'));
		root = path.join(tmp, 'uploads');
		fs.mkdirSync(root);
		adapter = new LocalMediaAdapter({ name: 'local', uploadPath: root, publicUrl: '/uploads' });
	});

	afterEach(() => {
		fs.rmSync(tmp, { recursive: true, force: true });
	});

	it('refuses to delete a key outside its root', async () => {
		const victim = path.join(tmp, 'victim.txt');
		fs.writeFileSync(victim, 'keep me');

		for (const key of ['../victim.txt', 'a/../../victim.txt', victim, '..\\victim.txt', './x']) {
			await expect(adapter.delete(key)).rejects.toBeInstanceOf(BadRequestError);
		}
		expect(fs.existsSync(victim)).toBe(true);
	});

	it('refuses an upload path that leaves its root', async () => {
		for (const dir of ['../outside', 'a/../../outside', '~private', 'a\\b']) {
			await expect(adapter.upload(Buffer.from('x'), { path: dir, filename: 'f.txt' })).rejects.toBeInstanceOf(
				BadRequestError,
			);
		}
		expect(fs.existsSync(path.join(tmp, 'outside'))).toBe(false);
	});

	it('keeps upload paths inside the root and strips directories from file names', async () => {
		const result = await adapter.upload(Buffer.from('x'), { path: 'avatars/2026', filename: '../../evil.png' });
		expect(result.key.startsWith('avatars/2026/')).toBe(true);
		expect(fs.existsSync(path.join(root, result.key))).toBe(true);
	});

	it('names files with at least 128 bits of randomness', async () => {
		const names = new Set<string>();
		for (let i = 0; i < 20; i++) {
			const { key } = await adapter.upload(Buffer.from('x'), { filename: 'photo.JPG' });
			expect(key).toMatch(/^photo-[0-9a-f]{32}\.jpg$/);
			names.add(key);
		}
		expect(names.size).toBe(20);
	});

	it('drops extensions that are not plain alphanumerics', async () => {
		const { key } = await adapter.upload(Buffer.from('x'), { filename: 'a.php%00.png/..' });
		expect(key).not.toContain('%');
		expect(key).not.toContain('..');
	});

	it('never builds a public URL that climbs out of the mount', async () => {
		expect(await adapter.getUrl('../../etc/passwd')).toBe('/uploads/etc/passwd');
		expect(await adapter.getUrl('a b/c?.png')).toBe('/uploads/a%20b/c%3F.png');
	});

	describe("visibility 'private'", () => {
		beforeEach(() => {
			adapter.configurePrivateFiles({ signer: MediaSigner.random(), urlBase: '/admin/api/media/file' });
		});

		it('stores private files outside the public folder and returns a signed URL', async () => {
			const result = await adapter.upload(Buffer.from('secret'), {
				filename: 'statement.pdf',
				visibility: 'private',
			});
			expect(result.key.startsWith('~private/')).toBe(true);
			const filePath = adapter.getFilePath(result.key);
			expect(filePath.startsWith(adapter.privateRoot() + path.sep)).toBe(true);
			expect(filePath.startsWith(root + path.sep)).toBe(false);
			expect(fs.readFileSync(filePath, 'utf8')).toBe('secret');

			expect(result.url).toMatch(/^\/admin\/api\/media\/file\/local\/[A-Za-z0-9_-]+\?expires=\d+&signature=/);
		});

		it('verifies the signed URL and rejects a tampered or expired one', async () => {
			const { key, url } = await adapter.upload(Buffer.from('secret'), {
				filename: 'a.pdf',
				visibility: 'private',
			});
			const parsed = new URL(url, 'http://x');
			const token = parsed.pathname.split('/').pop()!;
			const expires = parsed.searchParams.get('expires');
			const signature = parsed.searchParams.get('signature');

			expect(adapter.verifyPrivateRequest(token, expires, signature)).toBe(adapter.getFilePath(key));
			expect(adapter.verifyPrivateRequest(token, Number(expires) + 1, signature)).toBeNull();
			expect(adapter.verifyPrivateRequest(token, expires, `${signature}x`)).toBeNull();
			const otherToken = Buffer.from('~private/../../etc/passwd').toString('base64url');
			expect(adapter.verifyPrivateRequest(otherToken, expires, signature)).toBeNull();

			const expired = await adapter.getUrl(key, { expiresIn: -10 });
			const e = new URL(expired, 'http://x');
			expect(
				adapter.verifyPrivateRequest(token, e.searchParams.get('expires'), e.searchParams.get('signature')),
			).toBeNull();
		});

		it('refuses a private folder inside the public one', () => {
			expect(
				() =>
					new LocalMediaAdapter({
						name: 'bad',
						uploadPath: root,
						publicUrl: '/uploads',
						privateUploadPath: path.join(root, 'private'),
					}),
			).toThrow(/must not be inside uploadPath/);
		});

		it('serves a valid private link through the controller with safe headers, and 403s a bad one', async () => {
			const { url } = await adapter.upload(Buffer.from('<svg/>'), { filename: 'x.svg', visibility: 'private' });
			const parsed = new URL(url, 'http://x');
			const panel: any = { media: { getAdapter: (name: string) => (name === 'local' ? adapter : undefined) } };
			const controller = new MediaController(panel);
			const makeReply = () => {
				const reply: any = { headers: {} as Record<string, string>, statusCode: 200 };
				reply.status = (c: number) => ((reply.statusCode = c), reply);
				reply.header = (n: string, v: string) => ((reply.headers[n.toLowerCase()] = v), reply);
				reply.json = (b: unknown) => (reply.body = b);
				reply.send = (b: unknown) => (reply.body = b);
				return reply;
			};

			const ok = makeReply();
			await controller.handlePrivateFile(
				{
					params: { bucket: 'local', token: parsed.pathname.split('/').pop() },
					query: Object.fromEntries(parsed.searchParams),
				} as any,
				ok,
			);
			expect(ok.statusCode).toBe(200);
			expect(ok.headers['x-content-type-options']).toBe('nosniff');
			expect(ok.headers['content-security-policy']).toContain('sandbox');
			expect(String(ok.body)).toBe('<svg/>');

			const bad = makeReply();
			await controller.handlePrivateFile(
				{ params: { bucket: 'local', token: 'abc' }, query: { expires: '1', signature: 'x' } } as any,
				bad,
			);
			expect(bad.statusCode).toBe(403);
		});
	});
});

describe('media keys, receipts and untrusted file headers', () => {
	it('isSafeMediaKey accepts relative keys and rejects traversal', () => {
		expect(isSafeMediaKey('a/b/c.png')).toBe(true);
		for (const bad of ['', '/abs', '../x', 'a/../../x', 'a/./b', 'C:\\x', 'a\\b', 'a\0b']) {
			expect(isSafeMediaKey(bad)).toBe(false);
		}
	});

	it('upload receipts bind user, bucket and key, and expire', () => {
		const signer = MediaSigner.random();
		const receipt = issueUploadReceipt(signer, { userId: 7, bucket: 'local', key: 'a.png' });
		expect(verifyUploadReceipt(signer, receipt, { userId: 7, bucket: 'local', key: 'a.png' })).toBe(true);
		expect(verifyUploadReceipt(signer, receipt, { userId: 8, bucket: 'local', key: 'a.png' })).toBe(false);
		expect(verifyUploadReceipt(signer, receipt, { userId: 7, bucket: 's3', key: 'a.png' })).toBe(false);
		expect(verifyUploadReceipt(MediaSigner.random(), receipt, { userId: 7, bucket: 'local', key: 'a.png' })).toBe(
			false,
		);
		const expired = issueUploadReceipt(signer, { userId: 7, bucket: 'local', key: 'a.png', ttlSeconds: -1 });
		expect(verifyUploadReceipt(signer, expired, { userId: 7, bucket: 'local', key: 'a.png' })).toBe(false);
	});

	it('derives the same signing key from the same secret', () => {
		const a = MediaSigner.derive('a-long-enough-jwt-secret', 'media');
		const b = MediaSigner.derive('a-long-enough-jwt-secret', 'media');
		expect(b.verify('payload', a.sign('payload'))).toBe(true);
		expect(MediaSigner.derive('a-long-enough-jwt-secret', 'other').verify('payload', a.sign('payload'))).toBe(
			false,
		);
	});

	it('marks active file types as sandboxed downloads', () => {
		expect(untrustedFileHeaders('a.png')).toEqual({ 'X-Content-Type-Options': 'nosniff' });
		expect(untrustedFileHeaders('a.svg')['Content-Security-Policy']).toContain('sandbox');
		const html = untrustedFileHeaders('a.html');
		expect(html['Content-Disposition']).toBe('attachment');
		expect(html['Content-Security-Policy']).toContain('sandbox');
	});
});
