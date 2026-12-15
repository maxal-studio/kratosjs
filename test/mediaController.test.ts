import { describe, expect, it, vi, beforeEach } from 'vitest';
import { Panel } from '../src';
import { MediaController } from '../src/panel/controllers/MediaController';
import { PanelHooks, MediaHooks, MediaHookContext } from '../src/panel/PanelHooks';
import { mergeMediaHooks } from '../src/utils/panelHelpers';
import { MediaSigner, issueUploadReceipt } from '../src/adapters/media/signing';
import { uploadMedia, type UploadMediaOptions } from '../src/panel/mediaUpload';

/** Minimal response double capturing status + json. */
function makeRes() {
	const res: any = {};
	res.statusCode = 200;
	res.body = undefined;
	res.status = vi.fn((code: number) => {
		res.statusCode = code;
		return res;
	});
	res.json = vi.fn((payload: any) => {
		res.body = payload;
		return res;
	});
	return res;
}

/** Fake media adapter recording upload/delete calls. */
function makeAdapter() {
	return {
		upload: vi.fn(async () => ({ key: 'uploads/file.png', url: 'http://x/uploads/file.png' })),
		delete: vi.fn(async () => undefined),
		getName: () => 'local',
	};
}

/** Build a panel double with the surface MediaController consumes, including a
 *  real array-based media-hook engine (register + execute mirror the Panel). */
function makePanel(adapter = makeAdapter()) {
	const hooks = new PanelHooks();
	let mediaHooks: MediaHooks = {};
	const signer = MediaSigner.random();
	const panel: any = {
		hooks,
		getMediaSigner: () => signer,
		media: {
			// Named lookups answer an adapter of that name (sharing the spies)
			getAdapter: vi.fn((name?: string) => (name ? { ...adapter, getName: () => name } : adapter)),
			getOrCreateDefaultAdapter: vi.fn(() => adapter),
		},
		registerMediaHooks(next: MediaHooks) {
			mediaHooks = mergeMediaHooks(mediaHooks, next);
			return panel;
		},
		async executeMediaHooks(event: keyof MediaHooks, ctx: MediaHookContext) {
			for (const handler of mediaHooks[event] || []) {
				await handler(ctx);
			}
		},
		// A resource form without upload fields (tests set one when they need it)
		createResourceInstance: () => ({ getFormSchema: () => ({ components: [] }) }),
		// The real upload pipeline, run against this double
		uploadMedia: (file: Buffer, options: UploadMediaOptions) => uploadMedia(panel, file, options),
	};
	return { panel, hooks, adapter };
}

/** A resource double whose capability flags can be toggled per test. */
function makeResource(caps: { create?: boolean; edit?: boolean; del?: boolean; view?: boolean } = {}) {
	const { create = true, edit = true, del = true, view = true } = caps;
	return {
		resourceClass: {
			getCanCreate: () => create,
			getCanEdit: () => edit,
			getCanDelete: () => del,
			getCanView: () => view,
			getSlug: () => 'posts',
		},
	};
}

const base64 = Buffer.from('hello').toString('base64');

describe('MediaController authorization', () => {
	let adapter: ReturnType<typeof makeAdapter>;
	let panel: any;
	let hooks: PanelHooks;
	let controller: MediaController;

	beforeEach(() => {
		({ panel, hooks, adapter } = makePanel());
		controller = new MediaController(panel);
	});

	describe('per-resource upload', () => {
		it('allows upload when the user has write access', async () => {
			const req: any = {
				body: { file: base64, filename: 'a.png' },
				panelResource: makeResource(),
				authUser: { id: 'u1' },
			};
			const res = makeRes();

			await controller.handleUpload(req, res);

			expect(res.statusCode).toBe(200);
			expect(adapter.upload).toHaveBeenCalledOnce();
		});

		it('returns 403 when the user lacks both create and edit', async () => {
			const req: any = {
				body: { file: base64 },
				panelResource: makeResource({ create: false, edit: false }),
				authUser: { id: 'u1' },
			};
			const res = makeRes();

			await controller.handleUpload(req, res);

			expect(res.statusCode).toBe(403);
			expect(adapter.upload).not.toHaveBeenCalled();
		});

		it('allows upload for an editor who cannot create', async () => {
			const req: any = {
				body: { file: base64 },
				panelResource: makeResource({ create: false, edit: true }),
				authUser: { id: 'u1' },
			};
			const res = makeRes();

			await controller.handleUpload(req, res);

			expect(res.statusCode).toBe(200);
		});
	});

	describe('upload destination', () => {
		it("takes a file field's bucket, folder and visibility from the resource form, not the client", async () => {
			panel.createResourceInstance = () => ({
				getFormSchema: () => ({
					components: [
						{
							type: 'fileUpload',
							name: 'photo',
							bucket: 'vault',
							directory: 'photos',
							visibility: 'private',
						},
					],
				}),
			});
			const req: any = {
				body: {
					file: base64,
					filename: 'a.png',
					fieldName: 'photo',
					bucket: 'other',
					path: 'x',
					visibility: 'public',
				},
				panelResource: makeResource(),
				authUser: { id: 'u1' },
			};
			const res = makeRes();
			await controller.handleUpload(req, res);
			expect(res.statusCode).toBe(200);
			expect(panel.media.getAdapter).toHaveBeenCalledWith('vault');
			expect(adapter.upload).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({ path: 'photos', visibility: 'private' }),
			);
			expect(res.body.data.bucket).toBe('vault');
		});
	});

	describe('per-resource delete', () => {
		it('allows delete (image replace during edit) for an editor lacking record-delete', async () => {
			const receipt = issueUploadReceipt(panel.getMediaSigner(), {
				userId: 'u1',
				bucket: 'local',
				key: 'uploads/file.png',
			});
			const req: any = {
				body: { key: 'uploads/file.png', receipt },
				panelResource: makeResource({ edit: true, del: false }),
				authUser: { id: 'u1' },
			};
			const res = makeRes();

			await controller.handleDelete(req, res);

			expect(res.statusCode).toBe(200);
			expect(adapter.delete).toHaveBeenCalledWith('uploads/file.png');
		});

		it('returns 403 when the user has no write access', async () => {
			const req: any = {
				body: { key: 'uploads/file.png' },
				panelResource: makeResource({ create: false, edit: false }),
				authUser: { id: 'u1' },
			};
			const res = makeRes();

			await controller.handleDelete(req, res);

			expect(res.statusCode).toBe(403);
			expect(adapter.delete).not.toHaveBeenCalled();
		});
	});

	describe('media access-check hooks', () => {
		it('blocks an upload when mediaUploadAccessCheck returns false', async () => {
			hooks.mediaUploadAccessCheck = vi.fn(async () => false);
			const req: any = { body: { file: base64 }, authUser: { id: 'u1' } }; // global route, no resource
			const res = makeRes();

			await controller.handleUpload(req, res);

			expect(res.statusCode).toBe(403);
			expect(adapter.upload).not.toHaveBeenCalled();
		});

		it('guards arbitrary-key deletion via mediaDeleteAccessCheck', async () => {
			hooks.mediaDeleteAccessCheck = vi.fn(async () => false);
			const req: any = { body: { key: 'someone-elses/file.png' }, authUser: { id: 'u1' } };
			const res = makeRes();

			await controller.handleDelete(req, res);

			expect(res.statusCode).toBe(403);
			expect(hooks.mediaDeleteAccessCheck).toHaveBeenCalledOnce();
			expect(adapter.delete).not.toHaveBeenCalled();
		});
	});

	describe('upload receipts (default delete authorization)', () => {
		it('answers every upload with the bucket and a receipt that authorizes deleting that file', async () => {
			const upRes = makeRes();
			await controller.handleUpload({ body: { file: base64 }, authUser: { id: 'u1' } } as any, upRes);
			expect(upRes.statusCode).toBe(200);
			expect(upRes.body.data).toMatchObject({ key: 'uploads/file.png', bucket: 'local' });
			expect(typeof upRes.body.data.receipt).toBe('string');

			const delRes = makeRes();
			await controller.handleDelete(
				{ body: { key: 'uploads/file.png', receipt: upRes.body.data.receipt }, authUser: { id: 'u1' } } as any,
				delRes,
			);
			expect(delRes.statusCode).toBe(200);
			expect(adapter.delete).toHaveBeenCalledWith('uploads/file.png');
		});

		it('refuses to delete an arbitrary key without a receipt (no hook registered)', async () => {
			const res = makeRes();
			await controller.handleDelete(
				{ body: { key: 'someone-elses/file.png' }, authUser: { id: 'u1' } } as any,
				res,
			);
			expect(res.statusCode).toBe(403);
			expect(adapter.delete).not.toHaveBeenCalled();
		});

		it('refuses a receipt issued to another user or for another key', async () => {
			const signer = panel.getMediaSigner();
			const otherUser = issueUploadReceipt(signer, { userId: 'u2', bucket: 'local', key: 'a.png' });
			const otherKey = issueUploadReceipt(signer, { userId: 'u1', bucket: 'local', key: 'b.png' });
			for (const receipt of [otherUser, otherKey, 'garbage', `${Math.floor(Date.now() / 1000) - 10}.x`]) {
				const res = makeRes();
				await controller.handleDelete({ body: { key: 'a.png', receipt }, authUser: { id: 'u1' } } as any, res);
				expect(res.statusCode).toBe(403);
			}
			expect(adapter.delete).not.toHaveBeenCalled();
		});

		it('lets a registered delete hook decide, telling it whether the receipt was valid', async () => {
			hooks.mediaDeleteAccessCheck = vi.fn(async (ctx: MediaHookContext) => ctx.receiptValid === false);
			const res = makeRes();
			await controller.handleDelete({ body: { key: 'x.png' }, authUser: { id: 'u1' } } as any, res);
			expect(res.statusCode).toBe(200);
			expect(adapter.delete).toHaveBeenCalledWith('x.png');
		});

		it('does not leak internal error messages when the adapter fails', async () => {
			adapter.upload.mockRejectedValueOnce(new Error('ENOENT: /srv/secret/path'));
			const res = makeRes();
			const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
			await controller.handleUpload({ body: { file: base64 }, authUser: { id: 'u1' } } as any, res);
			errSpy.mockRestore();
			expect(res.statusCode).toBe(500);
			expect(JSON.stringify(res.body)).not.toContain('/srv/secret');
		});
	});

	describe('lifecycle hooks', () => {
		it('fires afterMediaUpload with ctx.result and a rich context', async () => {
			const afterMediaUpload = vi.fn();
			panel.registerMediaHooks({ afterMediaUpload: [afterMediaUpload] });
			const req: any = {
				body: { file: base64, filename: 'a.png', fieldName: 'cover', recordId: '42' },
				panelResource: makeResource(),
				authUser: { id: 'u1' },
			};
			const res = makeRes();

			await controller.handleUpload(req, res);

			expect(afterMediaUpload).toHaveBeenCalledOnce();
			const ctx = afterMediaUpload.mock.calls[0][0];
			expect(ctx.result).toMatchObject({ key: 'uploads/file.png' });
			expect(ctx).toMatchObject({
				operation: 'upload',
				resourceSlug: 'posts',
				fieldName: 'cover',
				user: { id: 'u1' },
			});
			// recordId is NOT exposed to per-file upload hooks (forgeable, absent on create)
			expect(ctx.recordId).toBeUndefined();
		});

		it('fires afterMediaDelete with the resolved key after deletion', async () => {
			const afterMediaDelete = vi.fn();
			panel.registerMediaHooks({ afterMediaDelete: [afterMediaDelete] });
			const receipt = issueUploadReceipt(panel.getMediaSigner(), {
				userId: 'u1',
				bucket: 's3',
				key: 'uploads/file.png',
			});
			const req: any = {
				body: { key: { key: 'uploads/file.png', bucket: 's3' }, fieldName: 'cover', receipt },
				panelResource: makeResource(),
				authUser: { id: 'u1' },
			};
			const res = makeRes();

			await controller.handleDelete(req, res);

			expect(adapter.delete).toHaveBeenCalledWith('uploads/file.png');
			expect(afterMediaDelete).toHaveBeenCalledOnce();
			expect(afterMediaDelete.mock.calls[0][0]).toMatchObject({
				operation: 'delete',
				key: 'uploads/file.png',
				bucket: 's3',
				fieldName: 'cover',
			});
		});

		it('lets beforeMediaUpload transform the buffer and rename the file', async () => {
			panel.registerMediaHooks({
				beforeMediaUpload: [
					(ctx: MediaHookContext) => {
						ctx.file = Buffer.from('compressed');
						ctx.filename = 'renamed.png';
						ctx.path = 'optimized';
					},
				],
			});
			const req: any = {
				body: { file: base64, filename: 'original.png' },
				panelResource: makeResource(),
				authUser: { id: 'u1' },
			};
			const res = makeRes();

			await controller.handleUpload(req, res);

			expect(res.statusCode).toBe(200);
			const [buffer, options] = adapter.upload.mock.calls[0];
			expect(buffer.toString()).toBe('compressed');
			expect(options).toMatchObject({ filename: 'renamed.png', path: 'optimized' });
		});

		it('runs stacked beforeMediaUpload handlers in registration order', async () => {
			const order: string[] = [];
			panel.registerMediaHooks({
				beforeMediaUpload: [
					(ctx: MediaHookContext) => {
						order.push('first');
						ctx.filename = 'a';
					},
				],
			});
			panel.registerMediaHooks({
				beforeMediaUpload: [
					(ctx: MediaHookContext) => {
						order.push('second');
						ctx.filename = `${ctx.filename}b`; // sees first hook's mutation
					},
				],
			});
			const req: any = { body: { file: base64 }, panelResource: makeResource(), authUser: { id: 'u1' } };
			const res = makeRes();

			await controller.handleUpload(req, res);

			expect(order).toEqual(['first', 'second']);
			expect(adapter.upload.mock.calls[0][1]).toMatchObject({ filename: 'ab' });
		});

		it('runs onMediaError (with ctx.error) and returns 500 when the adapter throws', async () => {
			adapter.upload.mockRejectedValueOnce(new Error('disk full'));
			const onMediaError = vi.fn();
			panel.registerMediaHooks({ onMediaError: [onMediaError] });
			const req: any = { body: { file: base64 }, panelResource: makeResource(), authUser: { id: 'u1' } };
			const res = makeRes();

			await controller.handleUpload(req, res);

			expect(res.statusCode).toBe(500);
			expect(onMediaError).toHaveBeenCalledOnce();
			expect(onMediaError.mock.calls[0][0].error).toBeInstanceOf(Error);
			expect(onMediaError.mock.calls[0][0].error.message).toBe('disk full');
		});
	});
});

describe('Panel.deleteMediaFiles (backend cascade deletion)', () => {
	it('fires before/after media delete hooks with server-trusted context', async () => {
		const panel = Panel.make('test-media-cascade');
		const order: string[] = [];
		const seen: MediaHookContext[] = [];
		panel.registerMediaHooks({
			beforeMediaDelete: [
				(ctx: MediaHookContext) => {
					order.push('before');
					seen.push({ ...ctx });
				},
			],
			afterMediaDelete: [() => void order.push('after')],
		});

		// No media adapters registered → the actual unlink no-ops, but hooks must still fire.
		await panel.deleteMediaFiles([{ key: 'uploads/old.png', bucket: 'local' }], {
			user: { id: 'u1' } as any,
			resourceSlug: 'posts',
		});

		expect(order).toEqual(['before', 'after']);
		expect(seen[0]).toMatchObject({
			operation: 'delete',
			key: 'uploads/old.png',
			bucket: 'local',
			resourceSlug: 'posts',
			user: { id: 'u1' },
		});
	});

	it('runs hooks once per file', async () => {
		const panel = Panel.make('test-media-cascade-multi');
		const keys: string[] = [];
		panel.registerMediaHooks({ afterMediaDelete: [(ctx: MediaHookContext) => void keys.push(ctx.key!)] });

		await panel.deleteMediaFiles([
			{ key: 'a.png', bucket: 'local' },
			{ key: 'b.png', bucket: 'local' },
		]);

		expect(keys).toEqual(['a.png', 'b.png']);
	});
});
