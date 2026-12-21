import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Action, BaseResource, FormBuilder, TableBuilder, TextColumn, TextInput } from '../src';
import {
	MAX_ACTION_DOWNLOAD_BYTES,
	sanitizeDownloadFilename,
	serializeActionDownload,
} from '../src/panel/actionDownload';
import { startSqlitePanel, type SqlitePanel } from './sqlitePanel';

/**
 * Gamnoid #6: an action could not return a file. A handler now returns
 * `{ download: { filename, contentType?, body } }`; the answer carries the bytes as base64
 * with a sanitized file name and a content type from an allowlist (anything else is
 * `application/octet-stream`).
 *
 * Also: a handler that returns nothing answered 500 (`result.success` of undefined); it now
 * answers as a success.
 */
const Key = new EntitySchema<any>({
	name: 'Key',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		title: { type: 'string' },
	} as any,
});

const files: Record<string, { filename: string; contentType?: string; body: Buffer | string }> = {
	csv: { filename: 'keys.csv', contentType: 'text/csv', body: 'a,b\n1,2\n' },
	pdf: { filename: 'report.pdf', contentType: 'application/pdf', body: Buffer.from([0x25, 0x50, 0x44, 0x46]) },
	html: { filename: 'page.html', contentType: 'text/html', body: '<script>alert(1)</script>' },
	none: { filename: 'data.bin', body: Buffer.from([1, 2, 3]) },
	charset: { filename: 'notes.txt', contentType: 'Text/Plain; charset=utf-8', body: 'hi' },
	path: { filename: '../../etc/"pass\r\nwd".csv', contentType: 'text/csv', body: 'x' },
	big: { filename: 'big.bin', body: Buffer.alloc(10 * 1024 * 1024 + 1) },
};

class KeyResource extends BaseResource {
	static slug = 'keys';
	static entity = Key;
	static form() {
		return FormBuilder.make().schema([TextInput.make('title')]);
	}
	static table() {
		return TableBuilder.make()
			.columns([TextColumn.make('title')])
			.headerActions([Action.make('download'), Action.make('silent')]);
	}
	static actions() {
		return {
			download: async ({ formData }: any) => ({ success: true, download: files[formData?.kind] }),
			// Returns nothing at all
			silent: async () => undefined,
		} as any;
	}
}

let app: SqlitePanel;

beforeAll(async () => {
	app = await startSqlitePanel([Key], [KeyResource]);
});

afterAll(async () => {
	await app.close();
});

const download = async (kind: string) => {
	const res = await app.post('/keys/actions', { action: 'download', data: { formData: { kind } } });
	return { status: res.status, body: await res.json() };
};

describe('actions return a file download (Gamnoid #6)', () => {
	it('answers the bytes as base64 with the file name and an allowed content type', async () => {
		const { status, body } = await download('csv');
		expect(status).toBe(200);
		expect(body.download).toEqual({
			filename: 'keys.csv',
			contentType: 'text/csv',
			base64: Buffer.from('a,b\n1,2\n').toString('base64'),
			size: 8,
		});
	});

	it('keeps binary bodies intact', async () => {
		const { body } = await download('pdf');
		expect(body.download.contentType).toBe('application/pdf');
		expect(Buffer.from(body.download.base64, 'base64')).toEqual(files.pdf.body);
	});

	it('sends a content type outside the allowlist as application/octet-stream', async () => {
		expect((await download('html')).body.download.contentType).toBe('application/octet-stream');
		expect((await download('none')).body.download.contentType).toBe('application/octet-stream');
		// Case and parameters do not matter for the allowlist
		expect((await download('charset')).body.download.contentType).toBe('text/plain');
	});

	it('sanitizes the file name', async () => {
		const { body } = await download('path');
		expect(body.download.filename).toBe('pass_wd_.csv');
	});

	it('refuses a body over 10 MB', async () => {
		const { status } = await download('big');
		expect(status).toBe(500);
	});
});

describe('sanitizeDownloadFilename', () => {
	it.each([
		['report.csv', 'report.csv'],
		['a/b/c.txt', 'c.txt'],
		['..\\..\\win.ini', 'win.ini'],
		['...hidden', 'hidden'],
		['<x>|?*:.zip', 'x_.zip'],
		['', 'download'],
		['   ', 'download'],
		['ünïcödé.txt', 'ünïcödé.txt'],
	])('%j → %j', (input, expected) => {
		expect(sanitizeDownloadFilename(input)).toBe(expected);
	});

	it('caps the length and keeps the extension', () => {
		const name = sanitizeDownloadFilename(`${'a'.repeat(400)}.csv`);
		expect(name.length).toBeLessThanOrEqual(200);
		expect(name.endsWith('.csv')).toBe(true);
	});
});

describe('download names and bodies (review)', () => {
	it.each([
		// A right-to-left override shows "invoice\u202Efdp.exe" as "invoiceexe.pdf"
		['invoice\u202Efdp.exe', 'invoicefdp.exe'],
		['a\u2066b\u2069.txt', 'ab.txt'],
		['zero\u200bwidth\ufeff.csv', 'zerowidth.csv'],
		// C1 control characters (NEL) are control characters too
		['line\u0085break.txt', 'line_break.txt'],
		['C:\\Users\\x\\evil.csv', 'evil.csv'],
		['folder/', 'download'],
	])('%j → %j', (input, expected) => {
		expect(sanitizeDownloadFilename(input)).toBe(expected);
	});

	it('caps the length without splitting a character', () => {
		const name = sanitizeDownloadFilename(`${'a'.repeat(199)}${'\u{1F600}'.repeat(5)}`);
		expect(Array.from(name)).toHaveLength(200);
		expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(name)).toBe(false);
	});

	it('measures the 10 MB limit in bytes, not string length', () => {
		// 6 Mi characters of a two-byte character: 12 MiB of UTF-8
		expect(() => serializeActionDownload({ filename: 'x.txt', body: '\u00e9'.repeat(6 * 1024 * 1024) })).toThrow(
			/inline limit/,
		);
		// Exactly the limit is accepted
		const ok = serializeActionDownload({ filename: 'x.bin', body: Buffer.alloc(MAX_ACTION_DOWNLOAD_BYTES) });
		expect(ok.size).toBe(MAX_ACTION_DOWNLOAD_BYTES);
	});

	it('encodes a Uint8Array view (offset into a larger buffer) and a UTF-8 string correctly', () => {
		const view = new Uint8Array([9, 1, 2, 3, 9]).subarray(1, 4);
		expect(serializeActionDownload({ filename: 'v.bin', body: view })).toMatchObject({
			base64: Buffer.from([1, 2, 3]).toString('base64'),
			size: 3,
		});
		const text = serializeActionDownload({ filename: 't.txt', body: 'h\u00e9' });
		expect(Buffer.from(text.base64, 'base64').toString('utf8')).toBe('h\u00e9');
		expect(text.size).toBe(3);
	});

	it('refuses a body that is not bytes or a string', () => {
		expect(() => serializeActionDownload({ filename: 'x', body: { a: 1 } as any })).toThrow(/body must be/);
	});
});

describe('a handler that returns nothing', () => {
	it('answers 200 as a success', async () => {
		const res = await app.post('/keys/actions', { action: 'silent', data: {} });
		expect(res.status).toBe(200);
		expect(typeof (await res.json()).message).toBe('string');
	});
});
