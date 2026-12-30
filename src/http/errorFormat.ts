import { ValidationError } from '../resource/types';
import {
	BadRequestError,
	ForbiddenError,
	HttpError,
	PayloadTooLargeError,
	UnauthorizedError,
	isHttpError,
} from './HttpError';
import type { KratosRequest } from './types';
import { getLogger } from './logger';

/**
 * Everything known about an error the framework answers with, before it is turned into a
 * response body. Passed to `panel.http({ formatError })`.
 */
export interface ErrorInfo {
	/** HTTP status. */
	status: number;
	/** The message for the client (a generic one for unexpected errors in production). */
	message: string;
	/**
	 * Machine-readable code: the `HttpError`'s `code`, `validation_failed` for validation
	 * errors, `internal_error` for unexpected ones, or one of the framework's own
	 * (`not_found`, `payload_too_large`, `invalid_json`, `missing_credentials`, …).
	 */
	code: string;
	/** Extra JSON-safe data (`HttpError` `details`; field issues of a validation error). */
	details?: unknown;
	/** Headers to send (e.g. `Retry-After`). */
	headers: Record<string, string>;
	/** Validation errors: the field, the rule and the translation key and params. */
	field?: string;
	rule?: string;
	messageKey?: string;
	params?: Record<string, unknown>;
	/** The request id (`X-Request-Id`), when the request has one. */
	requestId?: string;
	/** True for errors the framework did not expect (answered 500, logged). */
	unexpected: boolean;
	/** The original error. Never send it as is: it may hold internals. */
	error: unknown;
}

/**
 * Turn an error into the response body. The default is
 * `{ message, code, details?, field?, rule?, messageKey?, params?, requestId? }`.
 */
export type ErrorFormatter = (info: ErrorInfo, req?: KratosRequest) => unknown;

/** The default codes of the statuses the framework answers itself. */
const STATUS_CODES: Record<number, string> = {
	400: 'bad_request',
	401: 'unauthorized',
	403: 'forbidden',
	404: 'not_found',
	405: 'method_not_allowed',
	409: 'conflict',
	413: 'payload_too_large',
	415: 'unsupported_media_type',
	422: 'unprocessable_entity',
	429: 'too_many_requests',
	500: 'internal_error',
	503: 'service_unavailable',
};

/** The default `code` for a status (`http_<status>` when there is no name for it). */
export function codeForStatus(status: number): string {
	return STATUS_CODES[status] ?? `http_${status}`;
}

/**
 * Describe an error: its status, message, code and headers. A `ValidationError` is 400, an
 * `HttpError` its own status, anything else 500 with a generic message (the raw message
 * only with NODE_ENV=development). The status is never guessed from the message.
 */
export function describeError(error: unknown, req?: KratosRequest): ErrorInfo {
	const requestId = (req as { id?: string } | undefined)?.id;
	if (error instanceof ValidationError) {
		return {
			status: 400,
			message: error.message,
			code: 'validation_failed',
			headers: {},
			field: error.field,
			rule: error.rule,
			...(error.messageKey ? { messageKey: error.messageKey } : {}),
			...(error.params ? { params: error.params } : {}),
			...(requestId ? { requestId } : {}),
			unexpected: false,
			error,
		};
	}
	if (isHttpError(error)) {
		return {
			status: error.status,
			message: String(error.message),
			code: error.code ?? codeForStatus(error.status),
			...(error.details !== undefined ? { details: error.details } : {}),
			headers: { ...(error.headers ?? {}) },
			...(requestId ? { requestId } : {}),
			unexpected: false,
			error,
		};
	}
	const expose = process.env.NODE_ENV === 'development' && typeof (error as Error)?.message === 'string';
	return {
		status: 500,
		message: expose ? (error as Error).message : 'Internal server error',
		code: 'internal_error',
		headers: {},
		...(requestId ? { requestId } : {}),
		unexpected: true,
		error,
	};
}

/** The default error body. */
export function defaultErrorBody(info: ErrorInfo): Record<string, unknown> {
	return {
		message: info.message,
		code: info.code,
		...(info.details !== undefined ? { details: info.details } : {}),
		...(info.field !== undefined ? { field: info.field } : {}),
		...(info.rule !== undefined ? { rule: info.rule } : {}),
		...(info.messageKey !== undefined ? { messageKey: info.messageKey } : {}),
		...(info.params !== undefined ? { params: info.params } : {}),
		...(info.requestId !== undefined ? { requestId: info.requestId } : {}),
	};
}

/** A ready-to-send error answer. */
export interface ErrorResponse {
	status: number;
	headers: Record<string, string>;
	body: unknown;
}

/**
 * Build the answer for an error with the app's formatter (or the default body). A
 * formatter that throws falls back to the default body, so an error answer is always sent.
 */
export function buildErrorResponse(
	error: unknown,
	options: { formatter?: ErrorFormatter; req?: KratosRequest; log?: (info: ErrorInfo) => void } = {},
): ErrorResponse {
	const info = describeError(error, options.req);
	if (info.unexpected) {
		if (options.log) options.log(info);
		else getLogger().error('Unhandled error', { error });
	}
	let body: unknown = defaultErrorBody(info);
	if (options.formatter) {
		try {
			const formatted = options.formatter(info, options.req);
			// The body must serialise: a formatter that returns the request or the error
			// (circular) would leave the client without an answer
			JSON.stringify(formatted);
			body = formatted;
		} catch (formatError) {
			getLogger().error('formatError failed; answering with the default error body', { error: formatError });
		}
	}
	// Answers built outside the request pipeline (body parser, adapter 404) still carry
	// the id the body and the log line name
	const headers = { ...info.headers };
	const has = (header: string) => Object.keys(headers).some(name => name.toLowerCase() === header);
	if (options.req?.id && !has('x-request-id')) {
		headers['X-Request-Id'] = options.req.id;
	}
	// Error answers are never cached (like every JSON answer, see reply.json())
	if (!has('cache-control')) headers['Cache-Control'] = 'no-store';
	return { status: info.status, headers, body };
}

/**
 * The errors adapters answer before a route runs (body parsing, credentials), so every
 * adapter sends them in the panel's error shape:
 * `panel.errorResponse(adapterErrors.x(), toKratosRequest(raw, panel))`. Pass the request:
 * without it the answer has no `requestId` and no `X-Request-Id` header.
 */
export const adapterErrors = {
	payloadTooLarge: () => new PayloadTooLargeError('Payload too large', { code: 'payload_too_large' }),
	invalidJson: () => new BadRequestError('Invalid JSON body', { code: 'invalid_json' }),
	unsupportedMediaType: () => new HttpError(415, 'Unsupported media type', { code: 'unsupported_media_type' }),
	badAddress: () => new BadRequestError('Malformed address', { code: 'bad_address' }),
	addressTooLong: () => new HttpError(414, 'Address too long', { code: 'address_too_long' }),
	ipNotAllowed: () => new ForbiddenError('Forbidden', { code: 'ip_not_allowed' }),
	missingCredentials: () =>
		new UnauthorizedError('Unauthorized - No token provided', { code: 'missing_credentials' }),
};

/**
 * Whether a request's address holds a `%` that starts no character (`/orders/%zz`): no route
 * or file can be read from it. Adapters answer it with `adapterErrors.badAddress()`, after the
 * security headers and `allowIps` (the frameworks' own answers have neither).
 */
export function isMalformedAddress(url: string | undefined): boolean {
	const path = (url ?? '').split('?')[0];
	if (!path.includes('%')) return false;
	try {
		decodeURIComponent(path);
		return false;
	} catch {
		return true;
	}
}

/**
 * Map an error a framework's body parser raised (status 400/413/415 with its own shape)
 * to one of {@link adapterErrors}; undefined when it isn't a body error.
 */
export function bodyParserError(error: unknown): HttpError | undefined {
	const status = (error as { status?: number; statusCode?: number })?.status ?? (error as any)?.statusCode;
	if (status === 413) return adapterErrors.payloadTooLarge();
	if (status === 415) return adapterErrors.unsupportedMediaType();
	if (status === 400 || status === 422) return adapterErrors.invalidJson();
	return undefined;
}

/**
 * The 401 for a large-body route asked without credentials, in the panel's shape (with the
 * auth answers' `error` field).
 */
export function missingCredentialsResponse(format: (error: unknown) => ErrorResponse): ErrorResponse {
	const response = format(adapterErrors.missingCredentials());
	const body = response.body;
	if (body && typeof body === 'object' && 'message' in body && !('error' in body)) {
		return { ...response, body: { ...(body as Record<string, unknown>), error: (body as any).message } };
	}
	return response;
}
