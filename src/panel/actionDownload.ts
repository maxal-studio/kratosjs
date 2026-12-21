/**
 * Files returned by action handlers (`ActionResponse.download`, Gamnoid #6).
 *
 * The bytes travel inline, base64 in the JSON answer, so the size is capped. The client
 * saves them through a Blob typed `application/octet-stream` (never opened in the admin
 * origin); the content type sent here is informative and comes from an allowlist.
 */

/** The largest file an action may return inline. */
export const MAX_ACTION_DOWNLOAD_BYTES = 10 * 1024 * 1024;

/** Content types an action download may declare; anything else is `application/octet-stream`. */
export const ACTION_DOWNLOAD_CONTENT_TYPES: readonly string[] = [
	'text/csv',
	'application/json',
	'text/plain',
	'application/pdf',
	'application/zip',
	'image/png',
];

const FALLBACK_TYPE = 'application/octet-stream';
const MAX_FILENAME_LENGTH = 200;

/** The file an action handler returns. */
export interface ActionDownload {
	/** The suggested file name (sanitized before it is sent) */
	filename: string;
	/** One of {@link ACTION_DOWNLOAD_CONTENT_TYPES}; anything else is sent as `application/octet-stream` */
	contentType?: string;
	/** The file's bytes (a string is encoded as UTF-8), at most 10 MB */
	body: Buffer | Uint8Array | string;
}

/** The download as the action answer carries it. */
export interface SerializedActionDownload {
	filename: string;
	contentType: string;
	base64: string;
	size: number;
}

/** The allowlisted content type of `contentType` (lower case, parameters dropped), or octet-stream. */
export function allowedDownloadType(contentType: string | undefined): string {
	const base = (contentType ?? '').split(';')[0].trim().toLowerCase();
	return ACTION_DOWNLOAD_CONTENT_TYPES.includes(base) ? base : FALLBACK_TYPE;
}

/**
 * Invisible format characters that can disguise a name: bidirectional overrides and
 * isolates (`invoice\u202Efdp.exe` shows as `invoiceexe.pdf`), zero-width characters and
 * the byte order mark.
 */
const INVISIBLE_FORMAT_CHARACTERS = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;

/**
 * A file name safe to offer for saving: the last path segment, without control
 * characters, quotes, characters file systems refuse or invisible format characters
 * (bidirectional overrides, zero-width), without leading dots, at most 200 characters (the
 * extension kept, never splitting a character), `download` when nothing is left.
 */
export function sanitizeDownloadFilename(name: string): string {
	let base = String(name ?? '')
		.normalize('NFC')
		.split(/[\\/]/)
		.pop()!
		.replace(INVISIBLE_FORMAT_CHARACTERS, '')
		// Control characters, quotes and reserved characters become one underscore
		// eslint-disable-next-line no-control-regex -- control characters are what is removed
		.replace(/[\u0000-\u001f\u007f-\u009f"'`<>:|?*]+/g, '_')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/^[.\s_]+/, '');
	const chars = Array.from(base);
	if (chars.length > MAX_FILENAME_LENGTH) {
		const dot = chars.lastIndexOf('.');
		const ext = dot > 0 && chars.length - dot <= 16 ? chars.slice(dot) : [];
		base = [...chars.slice(0, MAX_FILENAME_LENGTH - ext.length), ...ext].join('');
	}
	return base || 'download';
}

/** Validate and encode a handler's download for the answer. Throws on a bad shape or a body over 10 MB. */
export function serializeActionDownload(download: ActionDownload): SerializedActionDownload {
	if (!download || typeof download !== 'object' || typeof download.filename !== 'string') {
		throw new Error('[kratosjs] action download: { filename, contentType?, body } expected');
	}
	const { body } = download;
	let bytes: Buffer;
	if (typeof body === 'string') bytes = Buffer.from(body, 'utf8');
	else if (body instanceof Uint8Array) bytes = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
	else throw new Error('[kratosjs] action download: body must be a Buffer, a Uint8Array or a string');
	if (bytes.length > MAX_ACTION_DOWNLOAD_BYTES) {
		throw new Error(
			`[kratosjs] action download "${download.filename}" is ${bytes.length} bytes; the inline limit is ${MAX_ACTION_DOWNLOAD_BYTES}`,
		);
	}
	return {
		filename: sanitizeDownloadFilename(download.filename),
		contentType: allowedDownloadType(download.contentType),
		base64: bytes.toString('base64'),
		size: bytes.length,
	};
}
