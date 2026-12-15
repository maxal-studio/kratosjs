import * as path from 'path';
import { MediaAdapter } from '../adapters/media/MediaAdapter';
import { LocalMediaAdapter } from '../adapters/media/LocalMediaAdapter';
import { verifyUploadReceipt, type MediaSigner } from '../adapters/media/signing';
import { BadRequestError } from '../http/HttpError';
import { t } from '../i18n/serverT';
import { SerializedForm } from '../formbuilder/types';
import { MediaFileInfo, findExistingMediaByKey } from '../utils/mediaHelpers';
import { findFieldConfigByName } from '../utils/formHelpers';
import { getFileUploadFields, getMediaFieldsFromTableSchema } from '../utils/panelHelpers';
import { getLogger } from '../http/logger';

export interface StaticMount {
	path: string;
	directory: string;
}

/**
 * Owns the media adapters of a Panel and every media-field transformation:
 * - adapter registration/lookup (named buckets + default)
 * - URL resolution for stored media values
 * - transforming media fields between frontend (URLs) and storage ({ key, bucket }) formats
 * - deleting files from buckets
 */
/** Request data is checked against upload receipts signed by `signer` for `user`. */
export interface MediaFieldCheck {
	signer: MediaSigner;
	user?: { id?: string | number | null } | null;
}

/** The media variants a table cell displays (the rest get no URL in list answers) */
const TABLE_MEDIA_VARIANTS = ['thumbnail'];

export class MediaManager {
	private _adapters: Map<string, MediaAdapter> = new Map();
	private _defaultAdapterName?: string;
	private _defaultLocalAdapter?: LocalMediaAdapter;
	private _privateFiles?: { signer: MediaSigner; urlBase: string };

	/**
	 * Register media adapters, replacing any previously registered ones.
	 * Returns the static mounts that LocalMediaAdapters need (the caller registers
	 * them with the HTTP adapter, keeping this class HTTP-agnostic).
	 */
	register(adapters: MediaAdapter[]): StaticMount[] {
		this._adapters.clear();
		this._defaultAdapterName = undefined;
		const staticMounts: StaticMount[] = [];

		for (const adapter of adapters) {
			const name = adapter.getName();
			this._adapters.set(name, adapter);

			// Set first adapter with isDefault() === true as default
			if (!this._defaultAdapterName && adapter.isDefault()) {
				this._defaultAdapterName = name;
			}

			// LocalMediaAdapter needs its upload directory served statically
			if (adapter instanceof LocalMediaAdapter) {
				const config = (adapter as any).config;
				if (config && config.uploadPath && config.publicUrl) {
					// Extract the path from publicUrl
					// Handle both full URLs (http://localhost:3001/uploads) and paths (/uploads)
					let staticPath = '/uploads';
					try {
						const url = new URL(config.publicUrl);
						staticPath = url.pathname || '/uploads';
					} catch {
						// If publicUrl is not a full URL, treat it as a path
						staticPath = config.publicUrl.startsWith('/') ? config.publicUrl : `/${config.publicUrl}`;
					}
					staticPath = staticPath.replace(/\/$/, '') || '/uploads';
					staticMounts.push({ path: staticPath, directory: config.uploadPath });
				}
			}
		}

		// If no adapter marked as default, use the first one
		if (!this._defaultAdapterName && adapters.length > 0) {
			this._defaultAdapterName = adapters[0].getName();
		}

		return staticMounts;
	}

	/**
	 * Get the media adapter by name, or return the default adapter
	 */
	getAdapter(name?: string): MediaAdapter | undefined {
		if (name) {
			return this._adapters.get(name);
		}
		if (this._defaultAdapterName) {
			return this._adapters.get(this._defaultAdapterName);
		}
		return undefined;
	}

	/**
	 * Wire every LocalMediaAdapter (current and lazily created) to the panel's
	 * signed private-file route.
	 */
	configureLocalPrivateFiles(options: { signer: MediaSigner; urlBase: string }): void {
		this._privateFiles = options;
		for (const adapter of this._adapters.values()) {
			if (adapter instanceof LocalMediaAdapter) adapter.configurePrivateFiles(options);
		}
	}

	/** Every registered adapter (including the lazily created default local one). */
	getAdapters(): MediaAdapter[] {
		return [...this._adapters.values()];
	}

	/**
	 * Get the default adapter name
	 */
	getDefaultAdapterName(): string | undefined {
		return this._defaultAdapterName;
	}

	/**
	 * Get or create the default local media adapter (fallback when none registered)
	 */
	/**
	 * The adapter a media field stores in: its `disk()`, else the default. A field naming
	 * a bucket no adapter has is refused (400): its value is never saved unchecked.
	 */
	private fieldAdapter(bucketName?: string): MediaAdapter {
		if (!bucketName) return this.getOrCreateDefaultAdapter();
		const adapter = this.getAdapter(bucketName);
		if (!adapter) {
			throw new BadRequestError(t('core:media.adapter_not_found'), {
				code: 'media_adapter_not_found',
				details: { bucket: bucketName },
			});
		}
		return adapter;
	}

	/** Buckets that no registered adapter answers to (from `disk()` on forms and columns). */
	unknownBuckets(buckets: Iterable<string>): string[] {
		const known = new Set(this.getAdapters().map(adapter => adapter.getName()));
		return [...new Set(buckets)].filter(bucket => !known.has(bucket));
	}

	getOrCreateDefaultAdapter(): MediaAdapter {
		const defaultAdapter = this.getAdapter();
		if (defaultAdapter) {
			return defaultAdapter;
		}

		if (!this._defaultLocalAdapter) {
			this._defaultLocalAdapter = new LocalMediaAdapter({
				name: 'local',
				uploadPath: path.join(process.cwd(), 'uploads'),
				publicUrl: '/uploads',
				createDirectories: true,
				isDefault: true,
			});
			if (this._privateFiles) this._defaultLocalAdapter.configurePrivateFiles(this._privateFiles);
			this._adapters.set('local', this._defaultLocalAdapter);
			this._defaultAdapterName = 'local';
		}
		return this._defaultLocalAdapter;
	}

	/**
	 * Resolve media URL from media value (string, object with url, or object with key/bucket)
	 */
	async resolveUrl(mediaValue: any): Promise<string | undefined> {
		if (!mediaValue) return undefined;

		// If it's already a URL string, return it
		if (typeof mediaValue === 'string') {
			return mediaValue;
		}

		// If it's an object with url property, return it
		if (mediaValue.url) {
			return mediaValue.url;
		}

		// If it's an object with key and bucket, use adapter to get URL
		if (mediaValue.key && mediaValue.bucket) {
			const adapter = this.getAdapter(mediaValue.bucket);
			if (adapter) {
				return await adapter.getUrl(mediaValue.key);
			}
		}

		// If it's an object with just key, use default adapter
		if (mediaValue.key) {
			const adapter = this.getAdapter();
			if (adapter) {
				return await adapter.getUrl(mediaValue.key);
			}
		}

		return undefined;
	}

	/**
	 * Format a single media key for database bucket
	 * @param key - The media key (e.g., "uploads-test/test/file.png")
	 * @param bucketName - Optional bucket adapter name (defaults to default adapter)
	 * @returns Formatted media object: { key, bucket }
	 */
	async formatKey(key: string, bucketName?: string): Promise<{ key: string; bucket: string }> {
		if (!key) {
			throw new Error('Media key is required');
		}

		const mediaAdapter = bucketName ? this.getAdapter(bucketName) : this.getAdapter();

		if (!mediaAdapter) {
			// Fallback: return basic format with default bucket name
			return {
				key,
				bucket: bucketName || 'default',
			};
		}

		// Use adapter's formatData method to get proper format
		const formatted = await mediaAdapter.formatData(
			{ key, url: await mediaAdapter.getUrl(key) },
			{ fieldName: '', isArray: false },
		);

		return formatted;
	}

	/**
	 * One incoming media value (a key string, or `{ key, receipt? }` from the admin client)
	 * as the `{ key, bucket }` to store.
	 *
	 * - A key the record already has keeps its stored bucket.
	 * - Untrusted input (`check` set: request data): any other key must come with the
	 *   receipt of an upload by this user to the field's bucket. A bucket sent by the
	 *   client is ignored. Otherwise a client could point a record at any file in any
	 *   bucket, read it through the record's signed URL, and delete it by clearing the field.
	 * - Trusted server code (`check` unset) may store any key, as before.
	 */
	private async resolveIncomingMedia(
		item: unknown,
		fieldName: string,
		isArray: boolean,
		adapter: MediaAdapter,
		existingValue: unknown,
		check?: MediaFieldCheck,
	): Promise<{ key: string; bucket: string }> {
		const key = typeof item === 'string' ? item : (item as { key?: unknown } | null)?.key;
		if (typeof key !== 'string' || key === '') {
			throw new BadRequestError(t('core:media.invalid_field_value'));
		}

		const existing = findExistingMediaByKey(key, existingValue);
		if (existing) {
			return { key: existing.key, bucket: existing.bucket };
		}

		if (check) {
			const receipt =
				typeof item === 'object' && item !== null ? (item as { receipt?: unknown }).receipt : undefined;
			const valid = verifyUploadReceipt(check.signer, receipt, {
				userId: check.user?.id,
				bucket: adapter.getName(),
				key,
			});
			if (!valid) {
				throw new BadRequestError(t('core:media.invalid_field_value'));
			}
		}

		return adapter.formatData({ key, url: await adapter.getUrl(key) }, { fieldName, isArray });
	}

	/**
	 * Transform media fields to storage format (create operation).
	 * Pass `check` for request data (see {@link resolveIncomingMedia}), and `existingRecord`
	 * when saving over stored values: keys it already holds are kept without a receipt.
	 */
	async transformFieldsForStorage(
		data: Record<string, any>,
		formSchema: SerializedForm,
		check?: MediaFieldCheck,
		existingRecord?: Record<string, any> | null,
	): Promise<void> {
		const fileUploadFields = getFileUploadFields(formSchema.components || []);

		for (const fieldName of fileUploadFields) {
			const fieldValue = data[fieldName];

			// Skip null/undefined
			if (fieldValue === null || fieldValue === undefined) {
				continue;
			}

			const fieldConfig = findFieldConfigByName(fieldName, formSchema.components || []);
			const mediaAdapter = this.fieldAdapter(fieldConfig?.bucket);

			data[fieldName] = Array.isArray(fieldValue)
				? await Promise.all(
						fieldValue.map(item =>
							this.resolveIncomingMedia(
								item,
								fieldName,
								true,
								mediaAdapter,
								existingRecord?.[fieldName],
								check,
							),
						),
					)
				: await this.resolveIncomingMedia(
						fieldValue,
						fieldName,
						false,
						mediaAdapter,
						existingRecord?.[fieldName],
						check,
					);
		}
	}

	/**
	 * Transform media fields for update: keys the record already has keep their bucket,
	 * new ones are checked like on create.
	 */
	async transformFieldsForUpdate(
		data: Record<string, any>,
		existingRecord: Record<string, any>,
		formSchema: any,
		fileUploadFields: string[],
		check?: MediaFieldCheck,
	): Promise<void> {
		for (const fieldName of fileUploadFields) {
			const fieldValue = data[fieldName];

			// Skip undefined (no change) or null (cleared)
			if (fieldValue === undefined) {
				delete data[fieldName];
				continue;
			}

			if (fieldValue === null) {
				continue;
			}

			const fieldConfig = findFieldConfigByName(fieldName, formSchema.components || []);
			const defaultAdapter = this.fieldAdapter(fieldConfig?.bucket);

			const existingValue = existingRecord[fieldName];
			data[fieldName] = Array.isArray(fieldValue)
				? await Promise.all(
						fieldValue.map(item =>
							this.resolveIncomingMedia(item, fieldName, true, defaultAdapter, existingValue, check),
						),
					)
				: await this.resolveIncomingMedia(fieldValue, fieldName, false, defaultAdapter, existingValue, check);
		}
	}

	/**
	 * Transform media field values to URLs for frontend consumption
	 * Uses the media adapter's resolveFieldUrls method with adapter lookup
	 */
	async transformFieldsToUrls(data: any, schema: any, schemaType: 'form' | 'table'): Promise<any> {
		if (!data) {
			return data;
		}

		// Get media field names based on schema type
		let mediaFields: string[] = [];
		if (schemaType === 'form') {
			if (!schema?.components) {
				return data;
			}
			mediaFields = getFileUploadFields(schema.components);
		} else {
			// table schema
			mediaFields = getMediaFieldsFromTableSchema(schema);
		}

		if (mediaFields.length === 0) {
			return data;
		}

		// Clone the data to avoid mutating the original
		const result = { ...data };

		// Adapter lookup function
		const getAdapterByName = (name: string) => this.getAdapter(name);

		// Get default adapter for fallback
		const defaultAdapter = this.getAdapter();

		for (const fieldName of mediaFields) {
			const fieldValue = result[fieldName];

			if (!fieldValue) continue;

			// Use the adapter's resolveFieldUrls method with adapter lookup. A table cell shows
			// the original and its `thumbnail` variant: only those get (signed) URLs
			if (defaultAdapter) {
				result[fieldName] = await defaultAdapter.resolveFieldUrls(
					fieldValue,
					fieldName,
					getAdapterByName,
					schemaType === 'table' ? { variants: TABLE_MEDIA_VARIANTS } : undefined,
				);
			}
		}

		return result;
	}

	/**
	 * Delete media files from their buckets
	 */
	async deleteFiles(files: MediaFileInfo[]): Promise<void> {
		if (files.length === 0) return;

		await Promise.all(
			files.map(async ({ key, bucket }) => {
				try {
					const adapter = bucket ? this.getAdapter(bucket) : this.getAdapter();
					if (adapter) {
						await adapter.delete(key);
					}
				} catch (err) {
					getLogger().warn(`Failed to delete file ${key} from bucket ${bucket || 'default'}:`, {
						error: err,
					});
				}
			}),
		);
	}
}
