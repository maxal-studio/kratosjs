import { STATUS_CODES } from 'http';
import type { KratosRequest } from '../http/types';
import { describeError } from '../http/errorFormat';
import type { ViewErrorInfo } from './types';

/** True when the client asked for an HTML page (a browser navigation or form post). */
export function acceptsHtml(req: KratosRequest): boolean {
	return /\btext\/html\b/i.test(req.header('accept') ?? '');
}

/**
 * What an error page may show about a thrown value. The rule is the API's: a
 * `ValidationError` is a `400` and an {@link HttpError} keeps its status, message and
 * `code` (both are written for the client); anything else is a `500` with a generic
 * message, the raw one only with `NODE_ENV=development`, so stack details, file paths and
 * SQL never reach the page.
 */
export function describeViewError(error: unknown, req?: KratosRequest): ViewErrorInfo {
	// The API's rule (describeError), so pages and JSON answers never disagree
	const info = describeError(error, req);
	return {
		status: info.status,
		message: info.message,
		code: info.code,
		...(info.requestId ? { requestId: info.requestId } : {}),
		error,
	};
}

function escapeHtml(text: string): string {
	return text.replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`);
}

/** The plain page answered to a browser when there is no error view (or it failed). */
export function fallbackErrorHtml(info: Pick<ViewErrorInfo, 'status' | 'message'>): string {
	const reason = STATUS_CODES[info.status] ?? 'Error';
	return (
		'<!doctype html><html lang="en"><head><meta charset="utf-8">' +
		'<meta name="viewport" content="width=device-width, initial-scale=1">' +
		`<title>${info.status} ${escapeHtml(reason)}</title></head>` +
		`<body><h1>${info.status} ${escapeHtml(reason)}</h1><p>${escapeHtml(info.message)}</p></body></html>`
	);
}
