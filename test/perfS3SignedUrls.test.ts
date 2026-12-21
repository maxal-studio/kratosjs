import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * F5: the S3 adapter signed a new URL for every private media value of every answer
 * (every row's image and each of its variants, on each list refresh), and every new
 * signature is a new URL the browser cannot cache. Signed URLs are now reused for half of
 * their lifetime (bounded cache), and table rows sign only the variant they show.
 */
const signed = vi.hoisted(() => ({ count: 0 }));
vi.mock('@aws-sdk/s3-request-presigner', async importOriginal => {
	const actual: any = await importOriginal();
	return {
		...actual,
		getSignedUrl: (...args: any[]) => {
			signed.count++;
			return actual.getSignedUrl(...args);
		},
	};
});

import { S3MediaAdapter } from '../src/adapters/media/S3MediaAdapter';
import { MediaManager } from '../src/panel/MediaManager';

const make = (extra: Record<string, unknown> = {}) =>
	new S3MediaAdapter({
		name: 's3',
		bucket: 'bucket',
		region: 'eu-west-1',
		uploadPath: 'uploads',
		accessKeyId: 'AKIATEST',
		secretAccessKey: 'secret',
		signedUrlExpiration: 600,
		...extra,
	} as any);

beforeEach(() => {
	signed.count = 0;
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
});

afterEach(() => {
	vi.useRealTimers();
});

describe('S3 signed URL reuse (F5)', () => {
	it('signs a key once and reuses the URL for half of its lifetime', async () => {
		const s3 = make();
		const first = await s3.getUrl('uploads/a.png');
		vi.setSystemTime(new Date('2026-12-01T10:04:00Z'));
		expect(await s3.getUrl('uploads/a.png')).toBe(first);
		expect(await s3.getUrl('uploads/a.png')).toBe(first);
		expect(signed.count).toBe(1);

		// Past half of the 600 s: a fresh signature, never one about to expire
		vi.setSystemTime(new Date('2026-12-01T10:05:01Z'));
		expect(await s3.getUrl('uploads/a.png')).not.toBe(first);
		expect(signed.count).toBe(2);
	});

	it('keys the cache by expiry, is bounded, and forgets deleted files', async () => {
		const s3 = make({ signedUrlCacheSize: 2 });
		(await s3.getClient()).send = async () => ({});
		await s3.getUrl('uploads/a.png');
		await s3.getUrl('uploads/a.png', { expiresIn: 60 });
		expect(signed.count).toBe(2);
		await s3.getUrl('uploads/b.png'); // evicts the oldest (a.png, 600 s)
		await s3.getUrl('uploads/a.png');
		expect(signed.count).toBe(4);
		await s3.delete('uploads/b.png');
		await s3.getUrl('uploads/b.png');
		expect(signed.count).toBe(5);
	});

	it('signs every time with signedUrlCacheSize: 0', async () => {
		const s3 = make({ signedUrlCacheSize: 0 });
		await s3.getUrl('uploads/a.png');
		await s3.getUrl('uploads/a.png');
		expect(signed.count).toBe(2);
	});

	it('reuses no longer than half the life of temporary credentials', async () => {
		const s3 = make({ signedUrlExpiration: 3600 });
		((await s3.getClient()).config as any).credentials = async () => ({
			accessKeyId: 'ASIATEST',
			secretAccessKey: 'secret',
			sessionToken: 'token',
			expiration: new Date('2026-12-01T10:10:00Z'),
		});
		const first = await s3.getUrl('uploads/a.png');
		vi.setSystemTime(new Date('2026-12-01T10:04:59Z'));
		expect(await s3.getUrl('uploads/a.png')).toBe(first);
		vi.setSystemTime(new Date('2026-12-01T10:05:01Z'));
		await s3.getUrl('uploads/a.png');
		expect(signed.count).toBe(2);
	});
});

describe('media URLs of table rows (F5)', () => {
	const image = {
		key: 'uploads/a.png',
		bucket: 's3',
		variants: {
			thumbnail: { key: 'uploads/a-thumb.png' },
			medium: { key: 'uploads/a-medium.png' },
			large: { key: 'uploads/a-large.png' },
		},
	};
	const manager = () => {
		const media = new MediaManager();
		media.register([make({ signedUrlCacheSize: 0, isDefault: true })]);
		return media;
	};

	it('a table row signs the original and its thumbnail only', async () => {
		const row = await manager().transformFieldsToUrls(
			{ id: 1, image },
			{ columns: [{ name: 'image', type: 'image' }] },
			'table',
		);
		expect(signed.count).toBe(2);
		expect(row.image.url).toContain('X-Amz-Signature');
		expect(row.image.variants.thumbnail.url).toContain('X-Amz-Signature');
		expect(row.image.variants.medium).toEqual({ key: 'uploads/a-medium.png', bucket: 's3' });
	});

	it('a form signs every variant', async () => {
		const record = await manager().transformFieldsToUrls(
			{ id: 1, image },
			{ components: [{ type: 'fileUpload', name: 'image' }] },
			'form',
		);
		expect(signed.count).toBe(4);
		expect(record.image.variants.large.url).toContain('X-Amz-Signature');
	});
});
