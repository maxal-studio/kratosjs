import { STATUS_CODES } from 'http';
import type { KratosRequest } from '../http/types';
import { isHttpError } from '../http/HttpError';
import { ValidationError } from '../resource/types';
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
export function describeViewError(error: unknown): ViewErrorInfo {
	if (error instanceof ValidationError) {
		return { status: 400, message: error.message, error };
	}
	if (isHttpError(error)) {
		return {
			status: error.status,
			message: String(error.message),
			...(error.code !== undefined ? { code: error.code } : {}),
			error,
		};
	}
	const raw = (error as { message?: unknown } | undefined)?.message;
	const expose = process.env.NODE_ENV === 'development' && typeof raw === 'string';
	return { status: 500, message: expose ? (raw as string) : 'Internal server error', error };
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
