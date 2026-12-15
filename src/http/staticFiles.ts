import * as fs from 'fs';
import * as path from 'path';

const CONTENT_TYPES: Record<string, string> = {
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.gif': 'image/gif',
	'.webp': 'image/webp',
	'.avif': 'image/avif',
	'.svg': 'image/svg+xml',
	'.ico': 'image/x-icon',
	'.bmp': 'image/bmp',
	'.tif': 'image/tiff',
	'.tiff': 'image/tiff',
	'.heic': 'image/heic',
	'.pdf': 'application/pdf',
	'.mp4': 'video/mp4',
	'.webm': 'video/webm',
	'.mov': 'video/quicktime',
	'.mp3': 'audio/mpeg',
	'.wav': 'audio/wav',
	'.ogg': 'audio/ogg',
	'.m4a': 'audio/mp4',
	'.aac': 'audio/aac',
	'.m4v': 'video/mp4',
	'.txt': 'text/plain; charset=utf-8',
	'.csv': 'text/csv; charset=utf-8',
	'.json': 'application/json',
	'.zip': 'application/zip',
	'.doc': 'application/msword',
	'.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
	'.xls': 'application/vnd.ms-excel',
	'.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
	'.ppt': 'application/vnd.ms-powerpoint',
	'.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
	'.odt': 'application/vnd.oasis.opendocument.text',
	'.ods': 'application/vnd.oasis.opendocument.spreadsheet',
	'.rtf': 'application/rtf',
};

/** Content type for a file name (by extension); `application/octet-stream` when unknown. */
export function contentTypeFor(filePath: string): string {
	return CONTENT_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

/** Types a browser can render inline without running the file's own script. */
const INLINE_SAFE = /^(image\/(?!svg)|video\/|audio\/|application\/pdf|text\/plain)/;

/**
 * Response headers for a file uploaded by users (media folders, private files).
 *
 * - `X-Content-Type-Options: nosniff` everywhere, so a browser never guesses an
 *   uploaded file into HTML or script.
 * - `Content-Security-Policy: sandbox` on anything that is not plain media, so an
 *   uploaded HTML or SVG opened directly cannot run script on the app's origin.
 * - `Content-Disposition: attachment` for types that are neither media nor plain text
 *   (HTML, XML, scripts, unknown), so they download instead of rendering.
 *
 * Adapters apply these to static mounts flagged `untrusted` (the panel flags every
 * LocalMediaAdapter folder).
 */
export function untrustedFileHeaders(filePath: string): Record<string, string> {
	const type = contentTypeFor(filePath);
	const headers: Record<string, string> = { 'X-Content-Type-Options': 'nosniff' };
	if (type === 'image/svg+xml') {
		headers['Content-Security-Policy'] = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:";
	} else if (!INLINE_SAFE.test(type)) {
		headers['Content-Security-Policy'] = "sandbox; default-src 'none'";
		headers['Content-Disposition'] = 'attachment';
	}
	return headers;
}

// ---------------------------------------------------------------------------
// Caching and precompressed files
// ---------------------------------------------------------------------------

/** `Cache-Control` of a file whose name changes with its content: cached for a year, never revalidated */
export const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';

/** `Cache-Control` of the admin client's HTML (it names the current hashed assets): always revalidate */
export const NO_CACHE_CONTROL = 'no-cache';

/** Content types of build files (scripts, styles, fonts), besides {@link contentTypeFor}'s */
const ASSET_TYPES: Record<string, string> = {
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.html': 'text/html; charset=utf-8',
	'.map': 'application/json',
	'.wasm': 'application/wasm',
	'.woff': 'font/woff',
	'.woff2': 'font/woff2',
	'.ttf': 'font/ttf',
	'.otf': 'font/otf',
	'.xml': 'application/xml',
	'.webmanifest': 'application/manifest+json',
};

/** Content type of a static file by extension, build files (js, css, fonts) included */
export function staticContentType(filePath: string): string {
	return ASSET_TYPES[path.extname(filePath).toLowerCase()] ?? contentTypeFor(filePath);
}

/**
 * A build file named by its content hash, as Vite/Rollup emit them under `assets/`
 * (`assets/index-B1c2D3e4.js`): its content never changes under that name.
 */
export function isHashedBuildAsset(relativePath: string): boolean {
	return /(^|\/)assets\/(.+\/)?[^/]+-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$/.test(relativePath.replace(/\\/g, '/'));
}

/**
 * An uploaded file named by `MediaAdapter` (`photo-<32 hex>.png`): every upload gets a new
 * random name, so the content under one never changes.
 */
export function isUniqueUploadName(relativePath: string): boolean {
	return /-[0-9a-f]{32}(\.[a-z0-9]{1,12})?$/.test(relativePath);
}

/**
 * `Cache-Control` for a file of the built admin client (path relative to its folder):
 * hashed assets are immutable, HTML always revalidates, other files keep the server default.
 */
export function adminFileCacheControl(relativePath: string): string | undefined {
	const file = relativePath.replace(/^\/+/, '');
	if (file === '' || file.toLowerCase().endsWith('.html')) return NO_CACHE_CONTROL;
	if (isHashedBuildAsset(file)) return IMMUTABLE_CACHE_CONTROL;
	return undefined;
}

/**
 * `Cache-Control` for a file of a static mount (path relative to the mount's folder):
 * immutable for an `immutable` mount (hashed build assets, such as the views client's)
 * and for uploads named by `MediaAdapter`; the server default otherwise.
 */
export function mountCacheControl(
	mount: { immutable?: boolean; untrusted?: boolean },
	relativePath: string,
): string | undefined {
	if (mount.immutable) return IMMUTABLE_CACHE_CONTROL;
	if (mount.untrusted && isUniqueUploadName(relativePath)) return IMMUTABLE_CACHE_CONTROL;
	return undefined;
}

/** The precompressed encodings a request accepts, best first (`br`, then `gzip`) */
export function acceptedPrecompressed(acceptEncoding: string | string[] | undefined): Array<'br' | 'gzip'> {
	const header = Array.isArray(acceptEncoding) ? acceptEncoding.join(',') : (acceptEncoding ?? '');
	const accepted = new Map<string, boolean>();
	for (const part of header.split(',')) {
		const [name, ...params] = part.trim().toLowerCase().split(';');
		if (!name) continue;
		const q = params.map(p => p.trim()).find(p => p.startsWith('q='));
		accepted.set(name, q === undefined || Number(q.slice(2)) > 0);
	}
	const allows = (name: string) => accepted.get(name) ?? accepted.get('*') ?? false;
	return (['br', 'gzip'] as const).filter(allows);
}

const SIBLING_SUFFIX = { br: '.br', gzip: '.gz' } as const;

/** The precompressed sibling of a file (`app.js.br`, `app.js.gz`) the request accepts, if one exists */
export function precompressedSibling(
	filePath: string,
	acceptEncoding: string | string[] | undefined,
): { path: string; encoding: 'br' | 'gzip' } | undefined {
	for (const encoding of acceptedPrecompressed(acceptEncoding)) {
		const sibling = filePath + SIBLING_SUFFIX[encoding];
		try {
			if (fs.statSync(sibling).isFile()) return { path: sibling, encoding };
		} catch {
			// no such sibling
		}
	}
	return undefined;
}

/** The file to send for a static request and its headers ({@link resolveStaticFile}) */
export interface ResolvedStaticFile {
	/** The file to send: the requested one or its precompressed sibling */
	filePath: string;
	headers: Record<string, string>;
}

/**
 * Resolve a static request for adapters that serve files themselves: the file at the
 * (already URL-decoded) `requestPath` under `rootDir` (never outside it), its precompressed `.br`/`.gz` sibling when allowed and
 * accepted (`Content-Encoding`, `Vary: Accept-Encoding`), its content type, `Cache-Control`
 * and, for upload folders, {@link untrustedFileHeaders}. Undefined when there is no such file.
 */
export function resolveStaticFile(
	rootDir: string,
	requestPath: string,
	options: {
		acceptEncoding?: string | string[];
		cacheControl?: string;
		untrusted?: boolean;
		precompressed?: boolean;
	} = {},
): ResolvedStaticFile | undefined {
	const base = path.resolve(rootDir);
	const filePath = path.resolve(base, requestPath.replace(/^\/+/, ''));
	if (filePath !== base && !filePath.startsWith(base + path.sep)) return undefined;
	try {
		if (!fs.statSync(filePath).isFile()) return undefined;
	} catch {
		return undefined;
	}

	const headers: Record<string, string> = { 'Content-Type': staticContentType(filePath) };
	if (options.untrusted) Object.assign(headers, untrustedFileHeaders(filePath));
	if (options.cacheControl) headers['Cache-Control'] = options.cacheControl;
	if (options.precompressed && !options.untrusted) {
		headers['Vary'] = 'Accept-Encoding';
		const sibling = precompressedSibling(filePath, options.acceptEncoding);
		if (sibling) {
			headers['Content-Encoding'] = sibling.encoding;
			return { filePath: sibling.path, headers };
		}
	}
	return { filePath, headers };
}
