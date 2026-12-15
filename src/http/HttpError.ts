/**
 * Typed HTTP errors. Throw one from a resource hook, an action, a custom route or a
 * plugin and the panel answers with its status and `{ message, code?, details? }`.
 *
 * ```typescript
 * import { NotFoundError, ForbiddenError } from '@maxal_studio/kratosjs';
 *
 * beforeUpdate: [async ctx => {
 *   if (!canEdit(ctx.user)) throw new ForbiddenError('You cannot edit this order');
 * }],
 * ```
 *
 * The status comes from the class, never from the message text.
 */
export interface HttpErrorOptions {
	/** Machine-readable code sent as `code` (e.g. 'order_locked'). */
	code?: string;
	/** Extra JSON-safe data sent as `details`. */
	details?: unknown;
	/** The underlying error, kept for logging (never sent to the client). */
	cause?: unknown;
	/** Headers sent with the error answer (e.g. `Retry-After`). */
	headers?: Record<string, string>;
}

/**
 * Brand shared by every copy of this module (two installed versions, dual CJS/ESM loads),
 * so `isHttpError` recognises them without trusting look-alikes such as an AxiosError,
 * which also has a numeric `status` and a `toJSON()` (that one includes request headers).
 */
const HTTP_ERROR_BRAND = Symbol.for('kratosjs.HttpError');

export class HttpError extends Error {
	readonly [HTTP_ERROR_BRAND] = true;
	readonly status: number;
	readonly code?: string;
	readonly details?: unknown;
	readonly headers?: Record<string, string>;

	constructor(status: number, message: string, options: HttpErrorOptions = {}) {
		super(message);
		this.name = 'HttpError';
		this.status = status;
		this.code = options.code;
		this.details = options.details;
		this.headers = options.headers;
		if (options.cause !== undefined) {
			(this as { cause?: unknown }).cause = options.cause;
		}
	}

	/** The JSON body sent to the client. */
	toJSON(): { message: string; code?: string; details?: unknown } {
		return {
			message: this.message,
			...(this.code !== undefined ? { code: this.code } : {}),
			...(this.details !== undefined ? { details: this.details } : {}),
		};
	}
}

/** 400: the request is malformed or its values are unusable. */
export class BadRequestError extends HttpError {
	constructor(message = 'Bad request', options?: HttpErrorOptions) {
		super(400, message, options);
		this.name = 'BadRequestError';
	}
}

/** 401: no valid credentials. */
export class UnauthorizedError extends HttpError {
	constructor(message = 'Unauthorized', options?: HttpErrorOptions) {
		super(401, message, options);
		this.name = 'UnauthorizedError';
	}
}

/** 403: authenticated, but not allowed. */
export class ForbiddenError extends HttpError {
	constructor(message = 'Forbidden', options?: HttpErrorOptions) {
		super(403, message, options);
		this.name = 'ForbiddenError';
	}
}

/** 404: the target does not exist (or is hidden from this user). */
export class NotFoundError extends HttpError {
	constructor(message = 'Not found', options?: HttpErrorOptions) {
		super(404, message, options);
		this.name = 'NotFoundError';
	}
}

/** 409: the request conflicts with the current state (duplicate, stale version). */
export class ConflictError extends HttpError {
	constructor(message = 'Conflict', options?: HttpErrorOptions) {
		super(409, message, options);
		this.name = 'ConflictError';
	}
}

/** 413: the request body is larger than the route allows. */
export class PayloadTooLargeError extends HttpError {
	constructor(message = 'Request body too large', options?: HttpErrorOptions) {
		super(413, message, options);
		this.name = 'PayloadTooLargeError';
	}
}

/**
 * True for any {@link HttpError}, including copies from another module instance. Other
 * errors that happen to carry a `status` (an HTTP client's error for an upstream call)
 * are not: they are unexpected errors, answered with a generic 500.
 */
/** 429: too many requests. `retryAfter` (seconds) is sent as `Retry-After`. */
export class TooManyRequestsError extends HttpError {
	constructor(message = 'Too many requests', options: HttpErrorOptions & { retryAfter?: number } = {}) {
		const { retryAfter, ...rest } = options;
		super(429, message, {
			code: 'too_many_requests',
			...rest,
			headers: {
				...(retryAfter !== undefined ? { 'Retry-After': String(Math.max(1, Math.ceil(retryAfter))) } : {}),
				...(rest.headers ?? {}),
			},
		});
		this.name = 'TooManyRequestsError';
	}
}

/** 503: the service (or a dependency such as the database) is unavailable. */
export class ServiceUnavailableError extends HttpError {
	constructor(message = 'Service unavailable', options: HttpErrorOptions & { retryAfter?: number } = {}) {
		const { retryAfter, ...rest } = options;
		super(503, message, {
			...rest,
			headers: {
				...(retryAfter !== undefined ? { 'Retry-After': String(Math.max(1, Math.ceil(retryAfter))) } : {}),
				...(rest.headers ?? {}),
			},
		});
		this.name = 'ServiceUnavailableError';
	}
}

export function isHttpError(error: unknown): error is HttpError {
	if (error instanceof HttpError) return true;
	if (typeof error !== 'object' || error === null) return false;
	const status = (error as { status?: unknown }).status;
	return (
		(error as Record<symbol, unknown>)[HTTP_ERROR_BRAND] === true &&
		typeof status === 'number' &&
		status >= 400 &&
		status < 600
	);
}
