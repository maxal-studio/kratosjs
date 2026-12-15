import type { KratosViewReply } from '../views/types';
import { BadRequestError, HttpError } from './HttpError';
import { sendError } from './errors';
import { issuePath, isStandardSchema, type StandardSchemaV1 } from './standardSchema';
import type { KratosMiddleware, KratosReply, KratosRequest } from './types';

/**
 * Schemas of a `panel.route()` route (any Standard Schema library: zod, valibot, arktype, …).
 * `params`, `query` and `body` are validated before the handler and replaced by the parsed
 * values (so defaults, coercion and stripping apply); `response` lists the success bodies
 * by status (`null`: no body) — a 2xx JSON answer is checked against its schema and only
 * the parsed value is sent. All of them also describe the route in `panel.openapi()`.
 */
export interface RouteSchema {
	params?: StandardSchemaV1;
	query?: StandardSchemaV1;
	body?: StandardSchemaV1;
	response?: Record<number, StandardSchemaV1 | null>;
}

type Output<S, Fallback> = S extends StandardSchemaV1 ? StandardSchemaV1.InferOutput<S> : Fallback;

/** The request a handler gets on a route with a {@link RouteSchema}: params, query and body typed. */
export type SchemaRequest<S extends RouteSchema> = Omit<KratosRequest, 'params' | 'query' | 'body'> & {
	params: Output<S['params'], Record<string, string>>;
	query: Output<S['query'], Record<string, any>>;
	body: Output<S['body'], any>;
};

/** Fail fast on a schema that isn't a Standard Schema (a typo, a plain object). @internal */
export function assertRouteSchema(schema: RouteSchema, where: string): void {
	for (const part of ['params', 'query', 'body'] as const) {
		if (schema[part] !== undefined && !isStandardSchema(schema[part])) {
			throw new Error(`[kratosjs] ${where}: schema.${part} is not a Standard Schema (zod, valibot, arktype, …)`);
		}
	}
	for (const [status, response] of Object.entries(schema.response ?? {})) {
		if (!/^[1-5]\d\d$/.test(status))
			throw new Error(`[kratosjs] ${where}: schema.response key ${status} is not a status`);
		if (response !== null && !isStandardSchema(response)) {
			throw new Error(`[kratosjs] ${where}: schema.response[${status}] is not a Standard Schema`);
		}
	}
}

/**
 * Middleware validating params, query and body. A failure answers
 * `400 { code: 'validation_failed', details: { issues: [{ in, path, message }] } }`.
 */
export function validateRequestStep(schema: RouteSchema): KratosMiddleware {
	const parts = (['params', 'query', 'body'] as const).filter(part => schema[part] !== undefined);
	return async (req, _reply, next) => {
		const issues: { in: string; path: string; message: string }[] = [];
		for (const part of parts) {
			const result = await schema[part]!['~standard'].validate(req[part]);
			if (result.issues) {
				for (const issue of result.issues)
					issues.push({ in: part, path: issuePath(issue), message: issue.message });
			} else {
				(req as unknown as Record<string, unknown>)[part] = result.value;
			}
		}
		if (issues.length > 0) {
			throw new BadRequestError('The request is not valid', { code: 'validation_failed', details: { issues } });
		}
		await next();
	};
}

/**
 * Wrap a route's reply so a 2xx `json()` answer is checked against `responses[status]` and
 * only the parsed value is sent (fields the schema doesn't declare never leave). A body
 * that doesn't match, or a 2xx status the route doesn't declare, is logged and answered
 * with a 500: the client never gets what the contract doesn't promise. Returns the reply
 * and a `settle()` to await after the handler (validation may be async).
 */
export function withResponseSchemas(
	req: KratosRequest,
	raw: KratosReply,
	reply: KratosViewReply,
	responses: Record<number, StandardSchemaV1 | null>,
): { reply: KratosViewReply; settle: () => Promise<void> } {
	let pending: Promise<void> | undefined;
	let claimed = false;
	const wrapped = Object.create(reply) as KratosViewReply;
	const fail = (message: string, fields: Record<string, unknown>) => {
		req.log.error(message, { method: req.method, path: req.path, ...fields });
		if (!raw.sent) sendError(raw, new HttpError(500, 'Internal server error', { code: 'internal_error' }), req);
	};
	Object.defineProperty(wrapped, 'sent', { get: () => claimed || raw.sent });
	// Chainable calls return this reply, so `reply.status(201).json(body)` is checked too
	for (const method of ['status', 'header', 'cookie', 'clearCookie'] as const) {
		const original = reply[method] as (...args: unknown[]) => unknown;
		(wrapped as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => {
			original.apply(reply, args);
			return wrapped;
		};
	}
	wrapped.json = (payload: unknown) => {
		const status = raw.statusCode;
		if (claimed || raw.sent || status < 200 || status >= 300) return reply.json(payload);
		claimed = true;
		if (!(status in responses)) {
			fail(`Route answered ${status}, which its schema.response does not declare`, { status });
			return;
		}
		const schema = responses[status];
		if (schema === null) {
			fail(`Route answered a body with ${status}, which its schema.response declares without one`, { status });
			return;
		}
		pending = Promise.resolve(schema['~standard'].validate(payload)).then(
			result => {
				if (result.issues) {
					const issues = result.issues.map(issue => ({ path: issuePath(issue), message: issue.message }));
					fail('Response does not match its schema.response', { status, issues });
				} else {
					raw.json(result.value);
				}
			},
			error => fail('Response schema threw', { status, error }),
		);
	};
	return { reply: wrapped, settle: async () => pending };
}
