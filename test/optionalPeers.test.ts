import { describe, expect, it, vi } from 'vitest';

// Gamnoid #26: the core barrel loaded the S3 adapter, which imported `@aws-sdk/client-s3` and
// `@aws-sdk/s3-request-presigner` at load time. Both are optional peers (pnpm does not install
// them), so `import { Panel } from '@maxal_studio/kratosjs'` failed in apps without S3. Here
// both packages are unresolvable, as in such an app: the barrel must load, and only using the
// S3 adapter fails, with a message naming both packages.

function missing(name: string): never {
	const error = new Error(`Cannot find package '${name}'`) as Error & { code: string };
	error.code = 'ERR_MODULE_NOT_FOUND';
	throw error;
}

vi.mock('@aws-sdk/client-s3', () => missing('@aws-sdk/client-s3'));
vi.mock('@aws-sdk/s3-request-presigner', () => missing('@aws-sdk/s3-request-presigner'));

describe('optional peers (Gamnoid #26)', () => {
	it('loads the core barrel without the AWS SDK; the S3 adapter rejects on use, naming both packages', async () => {
		const kratos = await import('../src/index');
		expect(typeof kratos.Panel).toBe('function');

		const adapter = new kratos.S3MediaAdapter({
			name: 's3',
			bucket: 'bucket',
			region: 'eu-west-1',
			uploadPath: 'uploads',
		});
		const failure = /@aws-sdk\/client-s3.*@aws-sdk\/s3-request-presigner/;
		await expect(adapter.upload(Buffer.from('x'), { filename: 'a.png' })).rejects.toThrow(failure);
		await expect(adapter.getUrl('uploads/a.png')).rejects.toThrow(failure);
		await expect(adapter.getClient()).rejects.toThrow(failure);
	});
});
