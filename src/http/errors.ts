import { getRequestContext } from '../RequestContextStorage';
import { buildErrorResponse } from './errorFormat';
import type { KratosRequest } from './types';

/**
 * The minimal response surface handleError needs. Both {@link import('./types').KratosReply}
 * and an Express Response satisfy it structurally.
 */
export interface ErrorReplyTarget {
	status(code: number): { json(payload: unknown): unknown };
	header?(name: string, value: string): unknown;
}

/**
 * Answer an error: `ValidationError` → 400 with the field, rule and translation key;
 * `HttpError` (NotFoundError, ForbiddenError, …) → its status, code, details and headers;
 * anything else → 500 with a generic message (the error is logged). The body is shaped by
 * the panel's `panel.http({ formatError })` (default `{ message, code, … }`). The status is
 * never guessed from an error's message.
 *
 * `req` defaults to the current request (the request context), which also gives the panel.
 */
/** The error each reply answered (for `onResponse` hooks and the access log). */
const answeredErrors = new WeakMap<object, unknown>();

/** The error `sendError()` answered on this reply, if any. @internal */
export function answeredError(reply: object): unknown {
	return answeredErrors.get(reply);
}

/**
 * Remember the error a reply answers: on the reply and the replies it wraps (a view reply
 * wraps the raw one). @internal
 */
export function recordAnsweredError(reply: object, error: unknown): void {
	for (
		let target: object | null = reply;
		target && target !== Object.prototype;
		target = Object.getPrototypeOf(target)
	) {
		answeredErrors.set(target, error);
	}
}

export function sendError(
	reply: ErrorReplyTarget,
	error: unknown,
	req?: KratosRequest,
	options: { legacyErrorField?: boolean } = {},
): void {
	const request = req ?? (getRequestContext()?.request as KratosRequest | undefined);
	const panel = request?.panel;
	const response = panel?.errorResponse
		? panel.errorResponse(error, request)
		: buildErrorResponse(error, { req: request });
	let body = response.body;
	// Auth answers also carry the message as `error` (their 3.x field; removed in 5.0)
	if (options.legacyErrorField && body && typeof body === 'object' && 'message' in body && !('error' in body)) {
		body = { ...(body as Record<string, unknown>), error: (body as { message: unknown }).message };
	}
	recordAnsweredError(reply, error);
	for (const [name, value] of Object.entries(response.headers)) reply.header?.(name, value);
	reply.status(response.status).json(body);
}

/**
 * Format an error into the appropriate HTTP response (see {@link sendError}). Used as the
 * outer catch of every composed route handler and by the panel's controllers.
 */
export function handleError(reply: ErrorReplyTarget, error: any): void {
	sendError(reply, error);
}
