import { randomBytes } from 'crypto';
import * as path from 'path';
import { BadRequestError } from '../../http/HttpError';
import { getLogger } from '../../http/logger';

/**
 * True when `key` is a safe relative storage key (see {@link MediaAdapter.assertSafeKey}).
 */
export function isSafeMediaKey(key: unknown): key is string {
	if (typeof key !== 'string' || key.length === 0 || key.length > 1024) return false;
	if (key.includes('\0') || key.includes('\\')) return false;
	if (key.startsWith('/') || /^[a-zA-Z]:/.test(key)) return false;
	return key.split('/').every(segment => segment !== '.' && segment !== '..');
}

/**
 * Normalize an upload directory (`path` option / `FileUpload.directory()`): trims
 * slashes, drops empty segments, and throws a 400 for `.`/`..` segments, backslashes,
 * NUL bytes, or segments starting with `~` (reserved for adapter namespaces such as the
 * local adapter's `~private/`).
 */
export function normalizeMediaPath(dir: unknown): string {
	if (dir === undefined || dir === null || dir === '') return '';
	if (typeof dir !== 'string') {
		throw new BadRequestError('Invalid media path', { code: 'invalid_media_path' });
	}
	const segments = dir.split('/').filter(segment => segment.length > 0);
	for (const segment of segments) {
		if (segment === '.' || segment === '..' || segment.startsWith('~') || /[\\\0]/.test(segment)) {
			throw new BadRequestError('Invalid media path', { code: 'invalid_media_path' });
		}
	}
	return segments.join('/');
}

/**
 * Result returned after a successful media upload
 */
export interface MediaUploadResult {
	/** The bucket key/path for the uploaded file */
	key: string;
	/** Public URL if available */
	url?: string;
	/** Additional metadata from the upload */
	metadata?: Record<string, any>;
	/** Optional variants (e.g., thumbnails) */
	variants?: Record<string, { key: string; bucket?: string }>;
}

/**
 * Options for uploading media files
 */
export interface MediaUploadOptions {
	/** Directory path within bucket */
	path?: string;
	/** Custom filename (without extension) */
	filename?: string;
	/** MIME type of the file */
	contentType?: string;
	/** Additional metadata to store */
	metadata?: Record<string, any>;
	/** Visibility setting */
	visibility?: 'public' | 'private';
	/** Additional provider-specific options */
	[key: string]: any;
}

/**
 * Options for deleting media files
 */
export interface MediaDeleteOptions {
	/** Additional provider-specific options */
	[key: string]: any;
}

/**
 * Options for generating media URLs
 */
export interface MediaUrlOptions {
	/** Expiration time in seconds for signed URLs */
	expiresIn?: number;
	/** Additional provider-specific options */
	[key: string]: any;
}

/** Options of `resolveFieldUrls` */
export interface ResolveMediaOptions {
	/** The variants that get a URL (the others keep key and bucket); all when omitted */
	variants?: string[];
}

/**
 * Context provided to formatData for customization
 */
export interface MediaFormatContext {
	/** Name of the form field */
	fieldName: string;
	/** ID of the record being updated (if editing) */
	recordId?: string;
	/** Whether the field accepts multiple files */
	isArray?: boolean;
	/** Existing value of the field (for appending to arrays) */
	existingValue?: any;
	/** Resource slug */
	resourceSlug?: string;
	/** Additional context data */
	[key: string]: any;
}

/**
 * Resolved media value for frontend consumption
 * Contains URL (for display), key (for deletion), and bucket name
 */
export interface ResolvedMediaValue {
	/** URL for displaying the media */
	url: string;
	/** Storage key for deletion */
	key: string;
	/** Storage adapter name */
	bucket: string;
	/** Optional variants (e.g., thumbnails) */
	variants?: Record<string, ResolvedMediaValue>;
}

/** The origin of an absolute http(s) URL, or undefined for a path or another scheme. */
export function originOf(url: string | undefined): string | undefined {
	if (!url || !/^https?:\/\//i.test(url)) return undefined;
	try {
		return new URL(url).origin;
	} catch {
		return undefined;
	}
}

/**
 * Abstract base class for media bucket adapters
 *
 * Extend this class to implement custom bucket providers (S3, local, GCS, etc.)
 */
export abstract class MediaAdapter<TConfig = Record<string, any>> {
	protected config: TConfig;
	protected _isDefault: boolean = false;

	constructor(config: TConfig, options?: { isDefault?: boolean }) {
		this.config = config;
		this._isDefault = options?.isDefault || false;
	}

	/**
	 * Get the unique name/identifier for this adapter
	 * @returns Adapter name (e.g., 'local', 's3', 'gcs')
	 */
	abstract getName(): string;

	/**
	 * Check if this adapter is the default adapter
	 * @returns true if this is the default adapter
	 */
	isDefault(): boolean {
		return this._isDefault;
	}

	/**
	 * Upload a file to bucket
	 * @param file - File buffer or readable stream
	 * @param options - Upload options
	 * @returns Upload result with key and optional URL
	 */
	abstract upload(file: Buffer | NodeJS.ReadableStream, options?: MediaUploadOptions): Promise<MediaUploadResult>;

	/**
	 * Delete a file from bucket
	 * @param key - The bucket key of the file to delete
	 * @param options - Delete options
	 */
	abstract delete(key: string, options?: MediaDeleteOptions): Promise<void>;

	/**
	 * Get a URL for accessing the file
	 * @param key - The bucket key of the file
	 * @param options - URL generation options (e.g., expiration for signed URLs)
	 * @returns The URL to access the file
	 */
	abstract getUrl(key: string, options?: MediaUrlOptions): Promise<string>;

	/**
	 * Get the provider name identifier
	 * @returns Provider name (e.g., 's3', 'local', 'gcs')
	 */
	abstract getProviderName(): string;

	/**
	 * The origins (`https://cdn.example.com`) browsers load this adapter's files from, when
	 * they are not the panel's own. The panel adds them to the `img-src` of its document
	 * Content-Security-Policy, so the admin client and views can show the images. Default:
	 * none (files served by the panel itself).
	 */
	getContentOrigins(): string[] {
		return [];
	}

	/**
	 * Format the upload result for database bucket
	 * Always returns standardized format: { key, bucket, variants? }
	 *
	 * @param result - The upload result
	 * @param context - Context about the upload (field name, record ID, etc.)
	 * @returns Data to store in the database: { key, bucket, variants? }
	 */
	async formatData(result: MediaUploadResult, _context?: MediaFormatContext): Promise<any> {
		return {
			key: result.key,
			bucket: this.getName(),
			...(result.variants ? { variants: result.variants } : {}),
		};
	}

	/**
	 * Resolve a field value from the database to { url, key, bucket } for frontend consumption
	 *
	 * @param fieldValue - The raw field value from the database
	 * @param fieldName - The name of the field (for context)
	 * @param getAdapterByName - Function to look up adapter by bucket name
	 * @param options - `variants`: the variants that get a URL (others keep key and bucket);
	 * every variant when omitted
	 * @returns ResolvedMediaValue with url, key, bucket, and variants, or array/null
	 */
	async resolveFieldUrls(
		fieldValue: any,
		_fieldName?: string,
		getAdapterByName?: (name: string) => MediaAdapter<any> | undefined,
		options?: ResolveMediaOptions,
	): Promise<any> {
		if (!fieldValue) return null;

		// Handle array of values
		if (Array.isArray(fieldValue)) {
			return Promise.all(fieldValue.map(item => this.resolveSingleValue(item, getAdapterByName, options)));
		}

		// Handle single value
		return this.resolveSingleValue(fieldValue, getAdapterByName, options);
	}

	/**
	 * Resolve a single stored value to { url, key, bucket, variants? } for frontend
	 *
	 * @param value - The stored value (object with { key, bucket } or string key)
	 * @param getAdapterByName - Function to look up adapter by bucket name
	 * @returns Resolved value with url, key, bucket, and variants
	 */
	protected async resolveSingleValue(
		value: any,
		getAdapterByName?: (name: string) => MediaAdapter<any> | undefined,
		options?: ResolveMediaOptions,
	): Promise<any> {
		// Handle new format: { key, bucket, variants? }
		if (value && typeof value === 'object' && value.key && value.bucket) {
			const bucketName = value.bucket;
			const adapter = getAdapterByName ? getAdapterByName(bucketName) : this;

			if (!adapter) {
				getLogger().warn(`Media adapter "${bucketName}" not found`);
				return null;
			}

			const url = await adapter.getUrl(value.key);

			const result: any = {
				key: value.key,
				bucket: bucketName,
				url,
			};

			// Resolve variants if present
			if (value.variants && typeof value.variants === 'object') {
				result.variants = {};
				for (const [variantName, variantData] of Object.entries(value.variants)) {
					if (variantData && typeof variantData === 'object' && 'key' in variantData) {
						const variantStorage = (variantData as any).bucket || bucketName;
						if (options?.variants && !options.variants.includes(variantName)) {
							// Not shown here: no URL to sign
							result.variants[variantName] = { key: (variantData as any).key, bucket: variantStorage };
							continue;
						}
						const variantAdapter = getAdapterByName ? getAdapterByName(variantStorage) : adapter;
						if (variantAdapter) {
							const variantUrl = await variantAdapter.getUrl((variantData as any).key);
							result.variants[variantName] = {
								key: (variantData as any).key,
								bucket: variantStorage,
								url: variantUrl,
							};
						}
					}
				}
			}

			return result;
		}

		// String form: a bare storage key (assume current adapter)
		const key = String(value);
		const url = await this.getUrl(key);
		return {
			key,
			bucket: this.getName(),
			url,
		};
	}

	/**
	 * Generate an unguessable filename: the sanitized original base name (for humans),
	 * a 128-bit random suffix from `crypto.randomBytes`, and the sanitized extension.
	 * Example: `invoice_march-3f0c9a1b2d4e5f60718293a4b5c6d7e8.pdf`.
	 * @param originalFilename - Original filename (untrusted)
	 */
	protected generateUniqueFilename(originalFilename: string): string {
		const name = path.posix.basename(String(originalFilename || 'file').replace(/\\/g, '/'));
		const dot = name.lastIndexOf('.');
		const rawBase = dot > 0 ? name.slice(0, dot) : name;
		const rawExt = dot > 0 ? name.slice(dot + 1) : '';

		const base = rawBase.replace(/[^a-zA-Z0-9_-]/g, '_').substring(0, 50) || 'file';
		const ext = /^[a-zA-Z0-9]{1,12}$/.test(rawExt) ? rawExt.toLowerCase() : '';
		const random = randomBytes(16).toString('hex');

		return ext ? `${base}-${random}.${ext}` : `${base}-${random}`;
	}

	/**
	 * Throw a 400 unless `key` is a safe relative storage key: a non-empty string with no
	 * NUL byte, no backslash, no leading slash or drive letter, and no `.` / `..` segment.
	 * Every adapter checks keys that come from a request before using them.
	 */
	protected assertSafeKey(key: unknown): asserts key is string {
		if (!isSafeMediaKey(key)) {
			throw new BadRequestError('Invalid media key', { code: 'invalid_media_key' });
		}
	}

	/**
	 * Build the full bucket key from path and filename
	 * @param options - Upload options containing path
	 * @param filename - The filename
	 * @returns Full bucket key
	 */
	protected buildStorageKey(options: MediaUploadOptions | undefined, filename: string): string {
		const dir = normalizeMediaPath(options?.path);
		return dir ? `${dir}/${filename}` : filename;
	}
}
