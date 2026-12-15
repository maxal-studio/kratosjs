import { ValidationError } from '../resource/types';
import { isHttpError } from './HttpError';

/**
 * The minimal response surface handleError needs. Both {@link import('./types').KratosReply}
 * and an Express Response satisfy it structurally, so the v1 express path keeps working
 * while the neutral pipeline uses the same implementation.
 */
export interface ErrorReplyTarget {
	status(code: number): { json(payload: unknown): unknown };
	header?(name: string, value: string): unknown;
}

/**
 * Format an error into the appropriate HTTP response.
 * ValidationError → 400 with structured fields (client renders in active locale);
 * HttpError (NotFoundError, ForbiddenError, …) → its status;
 * anything else → 500 with a generic message (the error is logged). The status is never
 * guessed from an error's message (v3 mapped any message containing "not found" to 404).
 * Also used as the outer catch of every composed route handler.
 */
export function handleError(reply: ErrorReplyTarget, error: any): void {
	if (error instanceof ValidationError) {
		reply.status(400).json({
			message: error.message,
			field: error.field,
			rule: error.rule,
			// Structured fields let the client render the message in the active locale.
			...(error.messageKey ? { messageKey: error.messageKey } : {}),
			...(error.params ? { params: error.params } : {}),
		});
	} else if (isHttpError(error)) {
		for (const [name, value] of Object.entries(error.headers ?? {})) reply.header?.(name, value);
		// Built from the known fields, never from an error's own toJSON()
		reply.status(error.status).json({
			message: String(error.message),
			...(error.code !== undefined ? { code: error.code } : {}),
			...(error.details !== undefined ? { details: error.details } : {}),
		});
	} else {
		// Unexpected errors are logged server-side; the client gets a generic message so
		// stack details, file paths and SQL never leak. Set NODE_ENV=development to see
		// the raw message in responses while developing.
		console.error('[kratosjs] Unhandled error:', error);
		const expose = process.env.NODE_ENV === 'development' && typeof error?.message === 'string';
		reply.status(500).json({
			message: expose ? error.message : 'Internal server error',
		});
	}
}
