/**
 * Open a record-provided URL in a new tab. Only http(s) (or same-origin relative) URLs
 * are opened: a stored `javascript:` URL would otherwise run in the admin's origin.
 */
export function openInNewTab(url: string): void {
	let protocol: string;
	try {
		protocol = new URL(url, window.location.href).protocol;
	} catch {
		return;
	}
	if (protocol !== 'http:' && protocol !== 'https:') return;
	window.open(url, '_blank', 'noopener,noreferrer');
}
