import { BadRequestError } from '../../http/HttpError';
import { contentTypeFor, untrustedFileHeaders } from '../../http/staticFiles';
// Types only: the SDK is an optional peer, loaded on first use (see loadS3Sdk).
import type { S3Client, S3ClientConfig, PutObjectCommandInput } from '@aws-sdk/client-s3';
import {
	MediaAdapter,
	MediaUploadResult,
	MediaUploadOptions,
	MediaDeleteOptions,
	MediaUrlOptions,
	originOf,
} from './MediaAdapter';

interface S3Sdk {
	s3: typeof import('@aws-sdk/client-s3');
	presigner: typeof import('@aws-sdk/s3-request-presigner');
}

let s3Sdk: Promise<S3Sdk> | undefined;

/**
 * Load the AWS SDK on first use, once per process. `@aws-sdk/client-s3` and
 * `@aws-sdk/s3-request-presigner` are optional peers: an app without S3 storage does not
 * install them, and the core barrel must load without them (Gamnoid #26).
 */
function loadS3Sdk(): Promise<S3Sdk> {
	s3Sdk ??= Promise.all([import('@aws-sdk/client-s3'), import('@aws-sdk/s3-request-presigner')]).then(
		([s3, presigner]) => ({ s3, presigner }),
		(error: unknown) => {
			s3Sdk = undefined;
			const missing = new Error(
				'[kratosjs] S3MediaAdapter needs @aws-sdk/client-s3 and @aws-sdk/s3-request-presigner. ' +
					'Install them: npm install @aws-sdk/client-s3 @aws-sdk/s3-request-presigner ' +
					`(${error instanceof Error ? error.message : String(error)})`,
			);
			(missing as Error & { cause?: unknown }).cause = error;
			throw missing;
		},
	);
	return s3Sdk;
}

/**
 * What `S3MediaAdapter.getClient()` is typed as: the members of the AWS SDK's `S3Client` that
 * apps use, declared here so KratosJs's types do not import `@aws-sdk/client-s3`, an optional
 * peer (Gamnoid #26). The value is the SDK's `S3Client`: `getClient<S3Client>()` types it so.
 */
export interface S3ClientLike {
	/** Send an SDK command (`new ListObjectsV2Command({ ... })`); resolves with its output */
	send(command: any, options?: any): Promise<any>;
	/** The resolved client config (region, credentials provider, endpoint, ...) */
	config: any;
	/** Close the client's sockets */
	destroy(): void;
}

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
	private client?: Promise<S3Client>;
	private _name: string;
	/** Signed URLs by `key|expiresIn`, in insertion order (oldest first) for eviction */
	private signedUrls = new Map<string, { url: string; reuseUntil: number }>();

	constructor(config: S3MediaAdapterConfig) {
		// Pass isDefault to base class
		super(config, {
			isDefault: config.isDefault || false,
		});
		this._name = config.name;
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
		const { s3 } = await loadS3Sdk();
		const client = await this.sdkClient();
		await client.send(new s3.PutObjectCommand(commandInput));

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
		const { s3 } = await loadS3Sdk();
		const client = await this.sdkClient();
		await client.send(
			new s3.DeleteObjectCommand({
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

		const { s3, presigner } = await loadS3Sdk();
		const client = await this.sdkClient();
		const command = new s3.GetObjectCommand({
			Bucket: this.config.bucket,
			Key: key,
		});
		const url = await presigner.getSignedUrl(client, command, { expiresIn });

		if (cacheSize > 0) {
			// The URL stops working at the end of expiresIn or when the (temporary) credentials
			// that signed it expire, whichever is first: reuse it for half of that
			let lifetime = expiresIn * 1000;
			const credentials: any = await this.credentials(client);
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
	private async credentials(client: S3Client): Promise<unknown> {
		try {
			const provider: any = (client.config as any).credentials;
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

	/** Where browsers load the files from: `publicUrl`, and the bucket's own URLs (signed links). */
	getContentOrigins(): string[] {
		const { bucket, region, endpoint, forcePathStyle, publicUrl } = this.config;
		const origins = [originOf(publicUrl)];
		const endpointOrigin = originOf(endpoint);
		if (endpointOrigin) {
			origins.push(endpointOrigin);
			// Virtual-hosted URLs on an S3-compatible endpoint: https://<bucket>.<host>
			if (!forcePathStyle) {
				const url = new URL(endpointOrigin);
				origins.push(`${url.protocol}//${bucket}.${url.host}`);
			}
		} else {
			origins.push(`https://${bucket}.s3.${region}.amazonaws.com`);
		}
		return [...new Set(origins.filter((origin): origin is string => origin !== undefined))];
	}

	/**
	 * Get the unique name for this adapter
	 */
	getName(): string {
		return this._name;
	}

	/**
	 * The S3 client, for advanced operations. Async since 5.0: the AWS SDK is loaded (and the
	 * client created) on first use. Rejects when `@aws-sdk/client-s3` or
	 * `@aws-sdk/s3-request-presigner` is not installed.
	 *
	 * The value is the SDK's `S3Client`. The declared type is the structural
	 * {@link S3ClientLike}, so KratosJs's published types name no `@aws-sdk/*` module (apps
	 * without the SDK type-check with `skipLibCheck: false`); pass the SDK's type for the full
	 * one: `const client = await adapter.getClient<S3Client>()`.
	 */
	getClient<TClient = S3ClientLike>(): Promise<TClient> {
		return this.sdkClient() as Promise<unknown> as Promise<TClient>;
	}

	/** The SDK client, created once the SDK has loaded; a failed load is retried on the next call */
	private sdkClient(): Promise<S3Client> {
		if (!this.client) {
			const client = loadS3Sdk().then(({ s3 }) => new s3.S3Client(this.clientConfig()));
			client.catch(() => {
				if (this.client === client) this.client = undefined;
			});
			this.client = client;
		}
		return this.client;
	}

	private clientConfig(): S3ClientConfig {
		const { region, accessKeyId, secretAccessKey, endpoint, forcePathStyle } = this.config;
		return {
			region,
			// Credentials when both are given; otherwise the SDK's default provider chain
			...(accessKeyId && secretAccessKey ? { credentials: { accessKeyId, secretAccessKey } } : {}),
			// Custom endpoint and path-style URLs for S3-compatible services (MinIO, Spaces)
			...(endpoint ? { endpoint } : {}),
			...(forcePathStyle ? { forcePathStyle: true } : {}),
		};
	}

	/**
	 * Get the bucket name
	 */
	getBucket(): string {
		return this.config.bucket;
	}
}
