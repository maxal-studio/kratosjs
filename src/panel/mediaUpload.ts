import type { Panel } from '../Panel';
import type { AuthUser } from '../auth/types';
import type { MediaHookContext } from './PanelHooks';
import { issueUploadReceipt } from '../adapters/media/signing';
import { BadRequestError, ForbiddenError } from '../http/HttpError';
import { t } from '../i18n/serverT';
import { getLogger } from '../http/logger';

/** Options of {@link Panel.uploadMedia}. */
export interface UploadMediaOptions {
	/** Media adapter name (default: the panel's default adapter). Hooks may reroute it. */
	bucket?: string;
	/** Folder inside the bucket, e.g. 'avatars/2026'. Must stay inside the bucket. */
	path?: string;
	/** Original file name; the stored name adds 128 random bits. */
	filename?: string;
	contentType?: string;
	/** Extra storage metadata forwarded to the adapter. */
	metadata?: Record<string, any>;
	/** 'public' (default) or 'private' (local: signed URLs; S3: private ACL). */
	visibility?: 'public' | 'private';
	/** The user the file is uploaded for. Seen by hooks; binds the delete receipt. */
	user?: AuthUser;
	/** Resource the upload belongs to (hook context only). */
	resourceSlug?: string;
	/** Form field hints passed to hooks (forgeable when they come from a client). */
	fieldName?: string;
	isArray?: boolean;
	existingValue?: any;
	/**
	 * Run the app's upload access-check hook (`registerMediaUploadAccessCheckHook`).
	 * Default `false` for `panel.uploadMedia()` (your own code decided already) and
	 * `true` for `req.uploadMedia()` and the panel's upload routes (a user asked).
	 * When the hook answers false, a `ForbiddenError` (403) is thrown.
	 */
	checkAccess?: boolean;
}

/** Result of {@link Panel.uploadMedia}. Store `{ key, bucket }`; `url` is for display. */
export interface UploadMediaResult {
	key: string;
	url: string;
	bucket: string;
	/** Signed receipt authorizing `user` to delete this file via the media delete route (24 h). */
	receipt: string;
}

/**
 * The one upload code path: access check (optional) → beforeMediaUpload hooks →
 * adapter upload → afterMediaUpload hooks; onMediaError hooks on failure.
 * Used by the panel's upload routes, `panel.uploadMedia()` and `req.uploadMedia()`.
 */
export async function uploadMedia(
	panel: Panel,
	file: Buffer | Uint8Array,
	options: UploadMediaOptions = {},
): Promise<UploadMediaResult> {
	if (!file || !(file instanceof Uint8Array)) {
		throw new BadRequestError(t('core:media.file_required'), { code: 'file_required' });
	}

	const context: MediaHookContext = {
		operation: 'upload',
		user: options.user,
		resourceSlug: options.resourceSlug,
		fieldName: options.fieldName,
		isArray: options.isArray,
		existingValue: options.existingValue,
		bucket: options.bucket,
		// Mutable: a beforeMediaUpload hook may replace the bytes (compress/crop)
		file: Buffer.isBuffer(file) ? file : Buffer.from(file),
		filename: options.filename,
		contentType: options.contentType,
		path: options.path,
		metadata: options.metadata,
	};

	if (options.checkAccess && panel.hooks.mediaUploadAccessCheck) {
		const allowed = await panel.hooks.mediaUploadAccessCheck(context);
		if (!allowed) {
			throw new ForbiddenError(t('core:media.no_permission_upload'), { code: 'media_upload_forbidden' });
		}
	}

	try {
		await panel.executeMediaHooks('beforeMediaUpload', context);

		// A hook may have rerouted the bucket; else the default adapter
		const adapter = context.bucket
			? panel.media.getAdapter(context.bucket)
			: panel.media.getAdapter() || panel.media.getOrCreateDefaultAdapter();
		if (!adapter) {
			throw new BadRequestError(t('core:media.adapter_not_found'), { code: 'media_adapter_not_found' });
		}

		const stored = await adapter.upload(context.file as Buffer, {
			filename: context.filename || 'file',
			contentType: context.contentType,
			path: context.path,
			visibility: options.visibility,
			metadata: context.metadata,
		});

		const bucket = adapter.getName();
		const url = stored.url ?? (await adapter.getUrl(stored.key));
		context.result = { key: stored.key, url, bucket };
		await panel.executeMediaHooks('afterMediaUpload', context);

		return {
			key: stored.key,
			url,
			bucket,
			receipt: issueUploadReceipt(panel.getMediaSigner(), { userId: options.user?.id, bucket, key: stored.key }),
		};
	} catch (error) {
		context.error = error instanceof Error ? error : new Error(String(error));
		try {
			await panel.executeMediaHooks('onMediaError', context);
		} catch (hookError) {
			getLogger().error('Error in onMediaError hook', { error: hookError });
		}
		throw error;
	}
}
