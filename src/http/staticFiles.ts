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
