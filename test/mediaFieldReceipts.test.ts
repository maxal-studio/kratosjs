import { describe, expect, it } from 'vitest';
import { MediaManager } from '../src/panel/MediaManager';
import { MediaSigner, issueUploadReceipt } from '../src/adapters/media/signing';

// A file field used to store whatever key (and bucket) the client sent: a user who could
// edit any record could point it at another file, read it through the record's signed
// URL, and delete it by clearing the field. New keys now need this user's upload receipt.

const signer = new MediaSigner('field-receipts-test-secret-0123');
const fakeAdapter = (name: string) =>
	({
		getName: () => name,
		isDefault: () => name === 'public',
		getUrl: async (key: string) => `/${name}/${key}`,
		formatData: async (r: { key: string }) => ({ key: r.key, bucket: name }),
	}) as any;

function manager() {
	const m = new MediaManager();
	m.register([fakeAdapter('public'), fakeAdapter('vault')]);
	return m;
}

const schema = {
	components: [
		{ type: 'fileUpload', name: 'photo', bucket: 'public' },
		{ type: 'fileUpload', name: 'gallery', bucket: 'public', multiple: true },
	],
} as any;
const alice = { id: 'alice' };
const check = { signer, user: alice };
const receipt = (key: string, userId = 'alice', bucket = 'public') =>
	issueUploadReceipt(signer, { userId, bucket, key });

describe('media field values from requests', () => {
	it("refuses a key without a receipt, with a forged one, or with another user's", async () => {
		for (const photo of [
			'~private/payroll.csv',
			{ key: '~private/payroll.csv', bucket: 'vault' },
			{ key: 'uploads/a.png', receipt: 'forged' },
			{ key: 'uploads/a.png', receipt: receipt('uploads/a.png', 'mallory') },
		]) {
			await expect(manager().transformFieldsForStorage({ photo }, schema, check)).rejects.toMatchObject({
				status: 400,
			});
		}
	});

	it("ignores a client-chosen bucket: the receipt must match the field's bucket", async () => {
		const data = { photo: { key: 'x.csv', bucket: 'vault', receipt: receipt('x.csv', 'alice', 'vault') } };
		await expect(manager().transformFieldsForStorage(data, schema, check)).rejects.toMatchObject({ status: 400 });
	});

	it("stores the user's own upload in the field's bucket", async () => {
		const data: any = {
			photo: { key: 'uploads/a.png', bucket: 'vault', receipt: receipt('uploads/a.png') },
			gallery: [{ key: 'uploads/b.png', receipt: receipt('uploads/b.png') }],
		};
		await manager().transformFieldsForStorage(data, schema, check);
		expect(data.photo).toEqual({ key: 'uploads/a.png', bucket: 'public' });
		expect(data.gallery).toEqual([{ key: 'uploads/b.png', bucket: 'public' }]);
	});

	it('keeps keys the record already has on update, and checks new ones', async () => {
		const existing = { photo: { key: 'old.png', bucket: 'vault' }, gallery: [{ key: 'g1.png', bucket: 'public' }] };
		const data: any = { photo: 'old.png', gallery: ['g1.png', { key: 'g2.png', receipt: receipt('g2.png') }] };
		await manager().transformFieldsForUpdate(data, existing, schema, ['photo', 'gallery'], check);
		expect(data.photo).toEqual({ key: 'old.png', bucket: 'vault' });
		expect(data.gallery).toEqual([
			{ key: 'g1.png', bucket: 'public' },
			{ key: 'g2.png', bucket: 'public' },
		]);

		await expect(
			manager().transformFieldsForUpdate(
				{ photo: { key: 'other.csv', bucket: 'vault' } },
				existing,
				schema,
				['photo'],
				check,
			),
		).rejects.toMatchObject({ status: 400 });
	});

	it('trusts server code that passes no check', async () => {
		const data: any = { photo: 'seed/logo.png' };
		await manager().transformFieldsForStorage(data, schema);
		expect(data.photo).toEqual({ key: 'seed/logo.png', bucket: 'public' });
	});

	it('keeps keys of the stored values passed as existing (a page form saved again)', async () => {
		const stored = { photo: { key: 'logo.png', bucket: 'public' } };
		const data: any = { photo: 'logo.png' };
		await manager().transformFieldsForStorage(data, schema, check, stored);
		expect(data.photo).toEqual({ key: 'logo.png', bucket: 'public' });
		await expect(
			manager().transformFieldsForStorage({ photo: 'other.png' }, schema, check, stored),
		).rejects.toMatchObject({ status: 400 });
	});
});

describe('a field naming an unknown bucket', () => {
	const typo = { components: [{ type: 'fileUpload', name: 'photo', bucket: 'pubic' }] } as any;

	it('refuses the value instead of saving it unchecked', async () => {
		for (const run of [
			() =>
				manager().transformFieldsForStorage(
					{ photo: { key: '~private/payroll.csv', bucket: 'vault' } },
					typo,
					check,
				),
			() => manager().transformFieldsForUpdate({ photo: 'x.csv' }, { photo: null }, typo, ['photo'], check),
		]) {
			await expect(run()).rejects.toMatchObject({ status: 400, code: 'media_adapter_not_found' });
		}
	});

	it('fails the panel start, naming the field', async () => {
		const { BaseResource, FormBuilder, FileUpload, Panel } = await import('../src');
		const { InMemoryHttpAdapter } = await import('../src/http/testing');
		const { Author } = await import('./entities.sql');
		const { SqliteDriver } = await import('@mikro-orm/sqlite');
		class PhotoResource extends BaseResource {
			static slug = 'photos';
			static entity = Author;
			static form() {
				return FormBuilder.make().schema([FileUpload.make('photo').disk('pubic')]);
			}
		}
		const panel = Panel.make('typo')
			.httpAdapter(new InMemoryHttpAdapter())
			.adminClient(false)
			.orm(
				{ driver: SqliteDriver, dbName: ':memory:', entities: [Author] },
				{ migrate: false, updateSchema: true },
			);
		panel.mediaAdapters([fakeAdapter('public')]).resources([PhotoResource as any]);
		try {
			await expect(panel.start(0)).rejects.toThrow(/No media adapter is named 'pubic' \(photos\.form\(\)/);
		} finally {
			await panel
				.getOrm()
				?.close(true)
				.catch(() => undefined);
		}
	});
});
