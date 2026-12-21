/** A file returned by an action (`ActionResponse.download` on the server, Gamnoid #6). */
export interface ActionDownloadPayload {
	filename: string;
	/** Informative only: the file is always saved as `application/octet-stream` */
	contentType?: string;
	base64: string;
	size?: number;
}

/** How long the blob URL of a saved file lives. */
export const REVOKE_AFTER_MS = 40_000;

/** The only type a downloaded file's Blob ever gets. */
export const DOWNLOAD_BLOB_TYPE = 'application/octet-stream';

function decodeBase64(base64: string): Uint8Array {
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

/**
 * Save an action's file through a temporary `<a download>` on a Blob typed
 * `application/octet-stream`. The browser saves it; it is never opened in the admin origin
 * (no navigation to the blob URL, no `window.open`), so an HTML or SVG file cannot run
 * script there whatever type the server declared.
 */
export function saveActionDownload(download: ActionDownloadPayload): void {
	if (!download || typeof download.base64 !== 'string') return;
	const blob = new Blob([decodeBase64(download.base64) as BlobPart], { type: DOWNLOAD_BLOB_TYPE });
	const url = URL.createObjectURL(blob);
	const anchor = document.createElement('a');
	anchor.href = url;
	anchor.download = download.filename || 'download';
	anchor.rel = 'noopener';
	anchor.style.display = 'none';
	document.body.appendChild(anchor);
	try {
		anchor.click();
	} finally {
		anchor.remove();
		// Revoked once the browser has read it: revoking right after the click can cancel the
		// download in some browsers (FileSaver.js waits 40 s for the same reason)
		setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS);
	}
}
