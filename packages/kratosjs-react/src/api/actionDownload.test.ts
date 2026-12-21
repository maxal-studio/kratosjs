import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executeAction } from './actionsApi';
import { REVOKE_AFTER_MS, saveActionDownload } from './actionDownload';
import { mockFetch, restoreFetch } from '../test/mockFetch';

/**
 * Gamnoid #6 (client): a file an action returns is saved through a Blob typed
 * `application/octet-stream` and a temporary `<a download>`. It is never opened: no
 * navigation to the blob URL and no `window.open`, so an HTML file cannot run script in the
 * admin origin whatever content type the server sent.
 */
describe('action downloads', () => {
	let blobs: Blob[];
	let clicks: HTMLAnchorElement[];
	let openSpy: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		blobs = [];
		clicks = [];
		vi.stubGlobal('URL', {
			...URL,
			createObjectURL: vi.fn((blob: Blob) => {
				blobs.push(blob);
				return 'blob:http://admin.test/1';
			}),
			revokeObjectURL: vi.fn(),
		});
		openSpy = vi.fn();
		vi.stubGlobal('open', openSpy);
		vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
			clicks.push(this);
		});
	});

	afterEach(() => {
		restoreFetch();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	const html = {
		filename: 'page.html',
		contentType: 'text/html',
		base64: btoa('<script>alert(1)</script>'),
		size: 25,
	};

	it('saves the bytes as application/octet-stream through an <a download>', async () => {
		const before = window.location.href;
		saveActionDownload(html);
		expect(blobs).toHaveLength(1);
		expect(blobs[0].type).toBe('application/octet-stream');
		expect(await blobs[0].text()).toBe('<script>alert(1)</script>');
		expect(clicks).toHaveLength(1);
		expect(clicks[0].download).toBe('page.html');
		expect(clicks[0].getAttribute('href')).toBe('blob:http://admin.test/1');
		// The anchor is temporary, nothing navigated, nothing opened
		expect(document.body.contains(clicks[0])).toBe(false);
		expect(window.location.href).toBe(before);
		expect(openSpy).not.toHaveBeenCalled();
	});

	it('revokes the blob URL, after the browser has had time to read it', () => {
		vi.useFakeTimers();
		try {
			saveActionDownload(html);
			expect(URL.revokeObjectURL).not.toHaveBeenCalled();
			vi.advanceTimersByTime(REVOKE_AFTER_MS);
			expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:http://admin.test/1');
		} finally {
			vi.useRealTimers();
		}
	});

	it('never uses the declared content type, even an allowed one', () => {
		saveActionDownload({ filename: 'a.pdf', contentType: 'application/pdf', base64: btoa('%PDF') });
		expect(blobs[0].type).toBe('application/octet-stream');
	});

	it('an action answer with a download is saved by the action runner', async () => {
		mockFetch([{ match: '/keys/actions', body: { message: 'Done', download: { ...html, filename: 'keys.csv' } } }]);
		const result = await executeAction('http://api.test/admin/keys', 'export', '1');
		expect(result.success).toBe(true);
		expect(clicks).toHaveLength(1);
		expect(clicks[0].download).toBe('keys.csv');
		expect(blobs[0].type).toBe('application/octet-stream');
	});
});
