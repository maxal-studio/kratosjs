import * as fs from 'fs/promises';
import * as path from 'path';
import { Readable } from 'stream';
import {
	MediaAdapter,
	MediaUploadResult,
	MediaUploadOptions,
	MediaDeleteOptions,
	MediaUrlOptions,
	isSafeMediaKey,
	originOf,
} from './MediaAdapter';
import { MediaSigner, nowSeconds } from './signing';
import { BadRequestError } from '../../http/HttpError';

/**
 * Configuration for LocalMediaAdapter
 */
export interface LocalMediaAdapterConfig {
	/** Unique name for this adapter instance (e.g., 'local-uploads', 'local-temp', 'local-public') */
	name: string;
	/** Base directory for public file uploads (absolute path). Served at `publicUrl`. */
	uploadPath: string;
	/** Public URL base for accessing public files */
	publicUrl: string;
	/** Create directories recursively if they don't exist */
	createDirectories?: boolean;
	/** Whether this adapter is the default */
	isDefault?: boolean;
	/**
	 * Visibility used when an upload does not ask for one. Default `'public'`.
	 * `'private'` files are stored under {@link privateUploadPath} (never served
	 * statically) and reached only through short-lived signed URLs.
	 */
	defaultVisibility?: 'public' | 'private';
	/**
	 * Directory for private files (absolute path). Must not be inside `uploadPath`.
	 * Default: a sibling of `uploadPath` named `<uploadPath>-private`.
	 */
	privateUploadPath?: string;
	/**
	 * Secret for signing private-file URLs (at least 16 characters). Default: derived
	 * from the panel's JWT secret, or a random per-process secret when the panel has no
	 * auth. Set it explicitly when several server instances must accept each other's URLs.
	 */
	signingSecret?: string;
	/** Lifetime of a private-file URL in seconds. Default 3600. */
	signedUrlExpiration?: number;
}

/** Key prefix marking a file stored in the private directory. */
export const LOCAL_PRIVATE_PREFIX = '~private/';

/**
 * Local File System Media Adapter
 *
 * Stores public files under `uploadPath` (served at `publicUrl`) and private files
 * under `privateUploadPath` (served only through signed URLs by the panel's
 * `GET <basePath>/media/file/:bucket/:token` route). Every key and directory is checked
 * so a request can never read, write or delete outside these two folders.
 *
 * @example
 * ```typescript
 * const uploads = new LocalMediaAdapter({
 *   name: 'local-uploads',
 *   uploadPath: path.join(process.cwd(), 'uploads'),
 *   publicUrl: '/uploads',
 *   isDefault: true,
 * });
 * panel.mediaAdapters([uploads]);
 * ```
 */
export class LocalMediaAdapter extends MediaAdapter<LocalMediaAdapterConfig> {
	private _name: string;
	private _signer?: MediaSigner;
	private _privateUrlBase?: string;

	constructor(config: LocalMediaAdapterConfig) {
		const fullConfig = {
			createDirectories: true,
			...config,
		};
		super(fullConfig, {
			isDefault: config.isDefault || false,
		});
		this._name = config.name;
		if (config.signingSecret) {
			this._signer = new MediaSigner(config.signingSecret);
		}
		const publicRoot = this.publicRoot();
		const privateRoot = this.privateRoot();
		if (privateRoot === publicRoot || privateRoot.startsWith(publicRoot + path.sep)) {
			throw new Error(
				`[kratosjs] LocalMediaAdapter "${config.name}": privateUploadPath must not be inside uploadPath ` +
					'(uploadPath is served publicly).',
			);
		}
	}

	/**
	 * Called by the panel during start(): the signer (unless `signingSecret` was given)
	 * and the URL base of the private-file route.
	 * @internal
	 */
	configurePrivateFiles(options: { signer: MediaSigner; urlBase: string }): void {
		if (!this.config.signingSecret) {
			this._signer = options.signer;
		}
		this._privateUrlBase = options.urlBase.replace(/\/$/, '');
	}

	getName(): string {
		return this._name;
	}

	/** Absolute directory of public files. */
	publicRoot(): string {
		return path.resolve(this.config.uploadPath);
	}

	/** Absolute directory of private files. */
	privateRoot(): string {
		return path.resolve(this.config.privateUploadPath ?? `${this.publicRoot()}-private`);
	}

	/** True when `key` names a file in the private directory. */
	isPrivateKey(key: string): boolean {
		return key.startsWith(LOCAL_PRIVATE_PREFIX);
	}

	/**
	 * Resolve a key to an absolute path inside the public or private root.
	 * Throws a 400 for an unsafe key or one that would leave its root.
	 */
	resolveKeyPath(key: string): string {
		this.assertSafeKey(key);
		const isPrivate = this.isPrivateKey(key);
		const root = isPrivate ? this.privateRoot() : this.publicRoot();
		const relative = isPrivate ? key.slice(LOCAL_PRIVATE_PREFIX.length) : key;
		if (!isSafeMediaKey(relative)) {
			throw new BadRequestError('Invalid media key', { code: 'invalid_media_key' });
		}
		const full = path.resolve(root, relative);
		if (!full.startsWith(root + path.sep)) {
			throw new BadRequestError('Invalid media key', { code: 'invalid_media_key' });
		}
		return full;
	}

	async upload(file: Buffer | NodeJS.ReadableStream, options?: MediaUploadOptions): Promise<MediaUploadResult> {
		const visibility = options?.visibility ?? this.config.defaultVisibility ?? 'public';
		const uniqueFilename = this.generateUniqueFilename(options?.filename || 'file');
		const relativeKey = this.buildStorageKey(options, uniqueFilename);
		const key = visibility === 'private' ? `${LOCAL_PRIVATE_PREFIX}${relativeKey}` : relativeKey;

		const fullPath = this.resolveKeyPath(key);
		if (this.config.createDirectories) {
			await fs.mkdir(path.dirname(fullPath), { recursive: true });
		}

		if (Buffer.isBuffer(file)) {
			await fs.writeFile(fullPath, file);
		} else {
			await this.writeStream(file as Readable, fullPath);
		}

		const url = await this.getUrl(key);

		return {
			key,
			url,
			metadata: {
				path: fullPath,
				visibility,
			},
		};
	}

	private async writeStream(stream: Readable, filePath: string): Promise<void> {
		const chunks: Buffer[] = [];

		return new Promise((resolve, reject) => {
			stream.on('data', (chunk: Buffer) => chunks.push(chunk));
			stream.on('error', reject);
			stream.on('end', async () => {
				try {
					await fs.writeFile(filePath, Buffer.concat(chunks));
					resolve();
				} catch (err) {
					reject(err);
				}
			});
		});
	}

	async delete(key: string, _options?: MediaDeleteOptions): Promise<void> {
		const fullPath = this.resolveKeyPath(key);

		try {
			await fs.unlink(fullPath);
		} catch (error: any) {
			if (error.code !== 'ENOENT') {
				throw error;
			}
		}
	}

	/**
	 * URL for a key: `publicUrl/<key>` for public files, a signed URL that expires after
	 * `expiresIn` (default `signedUrlExpiration`, 3600 s) for private files.
	 */
	async getUrl(key: string, options?: MediaUrlOptions): Promise<string> {
		if (this.isPrivateKey(key)) {
			this.assertSafeKey(key);
			return this.signedUrl(key, options?.expiresIn);
		}
		// Public URLs touch no file, so legacy or odd stored values still render; each
		// segment is encoded, so a `..` or `?` in a stored key cannot change the URL's path.
		const baseUrl = this.config.publicUrl.replace(/\/$/, '');
		return `${baseUrl}/${String(key)
			.split('/')
			.filter(segment => segment !== '' && segment !== '.' && segment !== '..')
			.map(encodeURIComponent)
			.join('/')}`;
	}

	private signedUrl(key: string, expiresIn?: number): string {
		if (!this._signer || !this._privateUrlBase) {
			throw new Error(
				`[kratosjs] LocalMediaAdapter "${this._name}" cannot sign private-file URLs before panel.start(). ` +
					'Register it with panel.mediaAdapters([...]).',
			);
		}
		const expires = nowSeconds() + (expiresIn ?? this.config.signedUrlExpiration ?? 3600);
		const token = Buffer.from(key, 'utf8').toString('base64url');
		const signature = this._signer.sign(privateUrlPayload(this._name, key, expires));
		return `${this._privateUrlBase}/${encodeURIComponent(this._name)}/${token}?expires=${expires}&signature=${signature}`;
	}

	/**
	 * Check a private-file request (token, expiry, signature) and return the file path,
	 * or `null` when the link is invalid or expired. Used by the panel's private-file route.
	 */
	verifyPrivateRequest(token: string, expires: unknown, signature: unknown): string | null {
		if (!this._signer || typeof token !== 'string' || typeof signature !== 'string') return null;
		const exp = Number(expires);
		if (!Number.isInteger(exp) || exp < nowSeconds()) return null;
		let key: string;
		try {
			key = Buffer.from(token, 'base64url').toString('utf8');
		} catch {
			return null;
		}
		if (!this.isPrivateKey(key) || !isSafeMediaKey(key)) return null;
		if (!this._signer.verify(privateUrlPayload(this._name, key, exp), signature)) return null;
		try {
			return this.resolveKeyPath(key);
		} catch {
			return null;
		}
	}

	getProviderName(): string {
		return 'local';
	}

	/** The origin of an absolute `publicUrl` (a path is served by the panel itself). */
	getContentOrigins(): string[] {
		const origin = originOf(this.config.publicUrl);
		return origin ? [origin] : [];
	}

	/** Get the full file path for a key (throws a 400 for an unsafe key). */
	getFilePath(key: string): string {
		return this.resolveKeyPath(key);
	}

	async exists(key: string): Promise<boolean> {
		try {
			await fs.access(this.resolveKeyPath(key));
			return true;
		} catch {
			return false;
		}
	}
}

function privateUrlPayload(bucket: string, key: string, expires: number): string {
	return ['private-file', bucket, key, String(expires)].join('\n');
}
