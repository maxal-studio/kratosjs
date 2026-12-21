import { describe, expect, it } from 'vitest';
import { S3MediaAdapter } from '../src/adapters/media/S3MediaAdapter';

// The S3 adapter signed a URL for, and deleted, any key in the bucket (backups, other
// apps' files). Only keys under uploadPath (where upload() puts files) are reachable now.

const adapter = new S3MediaAdapter({
	name: 's3',
	bucket: 'company-bucket',
	region: 'eu-west-1',
	uploadPath: 'uploads',
	accessKeyId: 'AKIATEST',
	secretAccessKey: 'test-secret',
} as any);

describe('S3MediaAdapter keys', () => {
	it('refuses to sign or delete keys outside uploadPath', async () => {
		for (const key of ['backups/db.sql', 'uploadsX/a.png', 'uploads/../backups/db.sql', '/uploads/a.png']) {
			await expect(adapter.getUrl(key)).rejects.toMatchObject({ status: 400 });
			await expect(adapter.delete(key)).rejects.toMatchObject({ status: 400 });
		}
	});

	it('signs its own files', async () => {
		const url = await adapter.getUrl('uploads/2026/a.png');
		expect(url).toContain('company-bucket');
		expect(url).toContain('uploads/2026/a.png');
		expect(url).toContain('X-Amz-Signature');
	});
});

describe('S3MediaAdapter content type', () => {
	it('stores the type of the file extension, never the client-sent one, and HTML as a download', async () => {
		const sent: any[] = [];
		const s3 = new S3MediaAdapter({
			name: 's3',
			bucket: 'company-bucket',
			region: 'eu-west-1',
			uploadPath: 'uploads',
			accessKeyId: 'AKIATEST',
			secretAccessKey: 'test-secret',
		} as any);
		(await s3.getClient()).send = async (command: any) => sent.push(command.input);
		await s3.upload(Buffer.from('<script>alert(1)</script>'), {
			filename: 'cat.png',
			contentType: 'text/html',
			visibility: 'public',
		});
		await s3.upload(Buffer.from('<html></html>'), { filename: 'page.html', contentType: 'text/html' });
		expect(sent[0].ContentType).toBe('image/png');
		expect(sent[0].ContentDisposition).toBeUndefined();
		expect(sent[1].ContentType).toBe('application/octet-stream');
		expect(sent[1].ContentDisposition).toBe('attachment');
	});
});
