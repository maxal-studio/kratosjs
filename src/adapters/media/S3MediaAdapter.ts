import { BadRequestError } from '../../http/HttpError';
import { contentTypeFor, untrustedFileHeaders } from '../../http/staticFiles';
import {
	S3Client,
	PutObjectCommand,
	DeleteObjectCommand,
	GetObjectCommand,
	PutObjectCommandInput,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
	MediaAdapter,
	MediaUploadResult,
	MediaUploadOptions,
	MediaDeleteOptions,
	MediaUrlOptions,
} from './MediaAdapter';

/**
 * Configuration for S3MediaAdapter
 */
export interface S3MediaAdapterConfig {
	/** Unique name for this adapter instance (e.g., 's3-images', 's3-videos', 'minio') */
	name: string;
	/** S3 bucket name */
	bucket: string;
	/** AWS region */
	region: string;
	/** Path prefix for all uploads (e.g., 'uploads', 'images', 'videos') */
	uploadPath: string;
	/** AWS access key ID */
	accessKeyId?: string;
	/** AWS secret access key */
	secretAccessKey?: string;
	/** Custom S3 endpoint (for S3-compatible services like MinIO, DigitalOcean Spaces) */
	endpoint?: string;
	/** Public URL base for accessing files (if different from S3 URL) */
	publicUrl?: string;
	/** Force path style URLs (required for some S3-compatible services) */
	forcePathStyle?: boolean;
	/** Default visibility for uploads */
	defaultVisibility?: 'public' | 'private';
	/** Default expiration time for signed URLs (in seconds) */
	signedUrlExpiration?: number;
	/**
	 * How many signed URLs to keep for reuse (default 1000; `0` signs every time). A URL is
	 * reused for at most half of its lifetime (and half of the signing credentials' remaining
	 * life), so one handed out is always valid for at least half of `signedUrlExpiration`.
	 * Reusing a URL also lets the browser cache the file: a new signature is a new URL.
	 */
	signedUrlCacheSize?: number;
	/** Whether this adapter is the default */
	isDefault?: boolean;
}

/**
 * S3 Media Adapter for AWS S3 and S3-compatible storage services
 *
 * @example
 * ```typescript
 * // Simple usage - each adapter needs a unique name
 * const s3Adapter = new S3MediaAdapter({
 *   name: 's3-main',
 *   bucket: 'my-bucket',
 *   region: 'us-east-1',
 *   accessKeyId: process.env.AWS_ACCESS_KEY_ID,
 *   secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
 * });
 *
 * // Multiple S3 adapters with different configurations
 * const s3Images = new S3MediaAdapter({
 *   name: 's3-images',
 *   bucket: 'images-bucket',
 *   region: 'us-east-1',
 *   isDefault: true, // Set as default
 * });
 *
 * const s3Videos = new S3MediaAdapter({
 *   name: 's3-videos',
 *   bucket: 'videos-bucket',
 *   region: 'us-east-1',
 * });
 *
 * // For MinIO or other S3-compatible services:
 * const minioAdapter = new S3MediaAdapter({
 *   name: 'minio',
 *   bucket: 'my-bucket',
 *   region: 'us-east-1',
 *   endpoint: 'http://localhost:9000',
 *   forcePathStyle: true,
 *   accessKeyId: 'minioadmin',
 *   secretAccessKey: 'minioadmin',
 * });
 *
 * // Register all adapters
 * panel.mediaAdapters([s3Images, s3Videos, minioAdapter]);
 * ```
 */
export class S3MediaAdapter extends MediaAdapter<S3MediaAdapterConfig> {
	private client: S3Client;
	private _name: string;
	/** Signed URLs by `key|expiresIn`, in insertion order (oldest first) for eviction */
	private signedUrls = new Map<string, { url: string; reuseUntil: number }>();

	constructor(config: S3MediaAdapterConfig) {
		// Pass isDefault to base class
		super(config, {
			isDefault: config.isDefault || false,
		});
		this._name = config.name;

		const clientConfig: any = {
			region: config.region,
		};

		// Add credentials if provided
		if (config.accessKeyId && config.secretAccessKey) {
			clientConfig.credentials = {
				accessKeyId: config.accessKeyId,
				secretAccessKey: config.secretAccessKey,
			};
		}

		// Add custom endpoint for S3-compatible services
		if (config.endpoint) {
			clientConfig.endpoint = config.endpoint;
		}

		// Force path style for S3-compatible services
		if (config.forcePathStyle) {
			clientConfig.forcePathStyle = true;
		}

		this.client = new S3Client(clientConfig);
	}

	/**
	 * Upload a file to S3
	 */
	async upload(file: Buffer | NodeJS.ReadableStream, options?: MediaUploadOptions): Promise<MediaUploadResult> {
		const originalFilename = options?.filename || 'file';
		const uniqueFilename = this.generateUniqueFilename(originalFilename);

		// Build the key with uploadPath prefix
		// The key saved in the database should be uploadPath/filename
		let key = this.buildStorageKey(options, uniqueFilename);
		// Add uploadPath prefix to the key
		const uploadPathPrefix = this.config.uploadPath.replace(/^\/|\/$/g, '');
		if (uploadPathPrefix) {
			key = `${uploadPathPrefix}/${key}`;
		}

		// Determine ACL based on visibility
		const visibility = options?.visibility || this.config.defaultVisibility || 'private';
		const acl = visibility === 'public' ? 'public-read' : 'private';

		// Ensure we have a Buffer for S3 upload
		const body = Buffer.isBuffer(file) ? file : file;

		// Build the put command
		const commandInput: PutObjectCommandInput = {
			Bucket: this.config.bucket,
			Key: key,
			Body: body as Buffer,
			ACL: acl,
		};

		// The stored type follows the file's extension, as for local files: a client could
		// otherwise store HTML with a `.png` name and `text/html` type, served as a page.
		// HTML, XML, scripts and unknown types download instead of rendering.
		const contentType = contentTypeFor(key);
		commandInput.ContentType = contentType;
		const disposition = untrustedFileHeaders(key)['Content-Disposition'];
		if (disposition) {
			commandInput.ContentDisposition = disposition;
		}

		// Add metadata if provided
		if (options?.metadata) {
			commandInput.Metadata = Object.fromEntries(
				Object.entries(options.metadata).map(([k, v]) => [k, String(v)]),
			);
		}

		// Upload to S3
		await this.client.send(new PutObjectCommand(commandInput));

		// Generate URL
		const url = await this.getUrl(key, { visibility });

		return {
			key,
			url,
			metadata: {
				bucket: this.config.bucket,
				contentType,
				visibility,
			},
		};
	}

	/**
	 * Only keys under `uploadPath` (where `upload()` puts every file) may be deleted or
	 * signed: other objects in the bucket (backups, other apps' files) are never reachable
	 * through the panel, whatever key a record holds.
	 */
	private assertOwnKey(key: unknown): asserts key is string {
		this.assertSafeKey(key);
		const prefix = this.config.uploadPath.replace(/^\/|\/$/g, '');
		if (prefix && !key.startsWith(`${prefix}/`)) {
			throw new BadRequestError('Invalid media key', { code: 'invalid_media_key' });
		}
	}

	/**
	 * Delete a file from S3
	 */
	async delete(key: string, _options?: MediaDeleteOptions): Promise<void> {
		this.assertOwnKey(key);
		for (const cached of [...this.signedUrls.keys()]) {
			if (cached.startsWith(`${key}|`)) this.signedUrls.delete(cached);
		}
		await this.client.send(
			new DeleteObjectCommand({
				Bucket: this.config.bucket,
				Key: key,
			}),
		);
	}

	/**
	 * Get URL for accessing the file
	 * Returns a signed URL for private files, direct URL for public files
	 */
	async getUrl(key: string, options?: MediaUrlOptions & { visibility?: string }): Promise<string> {
		// If public URL is configured, use it
		if (this.config.publicUrl) {
			return `${this.config.publicUrl.replace(/\/$/, '')}/${key}`;
		}

		// For public files, return direct S3 URL
		if (options?.visibility === 'public') {
			if (this.config.endpoint) {
				// S3-compatible service
				const baseUrl = this.config.endpoint.replace(/\/$/, '');
				if (this.config.forcePathStyle) {
					return `${baseUrl}/${this.config.bucket}/${key}`;
				}
				return `${baseUrl}/${key}`;
			}
			// Standard S3 URL
			return `https://${this.config.bucket}.s3.${this.config.region}.amazonaws.com/${key}`;
		}

		// For private files, generate signed URL (only for this adapter's own files)
		this.assertOwnKey(key);
		const expiresIn = options?.expiresIn || this.config.signedUrlExpiration || 3600;
		const cacheSize = this.config.signedUrlCacheSize ?? 1000;
		const cacheKey = `${key}|${expiresIn}`;
		const now = Date.now();
		if (cacheSize > 0) {
			const cached = this.signedUrls.get(cacheKey);
			if (cached && cached.reuseUntil > now) return cached.url;
			this.signedUrls.delete(cacheKey);
		}

		const command = new GetObjectCommand({
			Bucket: this.config.bucket,
			Key: key,
		});
		const url = await getSignedUrl(this.client, command, { expiresIn });

		if (cacheSize > 0) {
			// The URL stops working at the end of expiresIn or when the (temporary) credentials
			// that signed it expire, whichever is first: reuse it for half of that
			let lifetime = expiresIn * 1000;
			const credentials: any = await this.credentials();
			if (credentials?.expiration instanceof Date) {
				lifetime = Math.min(lifetime, credentials.expiration.getTime() - now);
			}
			if (lifetime > 0) {
				while (this.signedUrls.size >= cacheSize) {
					this.signedUrls.delete(this.signedUrls.keys().next().value as string);
				}
				this.signedUrls.set(cacheKey, { url, reuseUntil: now + lifetime / 2 });
			}
		}
		return url;
	}

	/** The client's current credentials (cached by the SDK), or undefined */
	private async credentials(): Promise<unknown> {
		try {
			const provider: any = (this.client.config as any).credentials;
			return typeof provider === 'function' ? await provider() : provider;
		} catch {
			return undefined;
		}
	}

	/**
	 * Get provider name
	 */
	getProviderName(): string {
		return 's3';
	}

	/**
	 * Get the unique name for this adapter
	 */
	getName(): string {
		return this._name;
	}

	/**
	 * Get the S3 client instance for advanced operations
	 */
	getClient(): S3Client {
		return this.client;
	}

	/**
	 * Get the bucket name
	 */
	getBucket(): string {
		return this.config.bucket;
	}
}
