/**
 * Request bodies: what a route accepts and how a form body is read. Every adapter uses
 * these, so a body is accepted, refused or parsed the same way on every framework.
 */

/** What a route accepts (`panel.route(..., { body })`): JSON only (default), or JSON and urlencoded forms. */
export type RouteBodyType = 'json' | 'form';

/** How a request's body is to be read: none, as JSON, as a form, or refused with 415. */
export type RequestBodyKind = 'none' | 'json' | 'form' | 'unsupported';

/** The media type of an HTML form post. */
export const FORM_CONTENT_TYPE = 'application/x-www-form-urlencoded';

type Headers = Record<string, string | string[] | undefined>;

function headerOf(headers: Headers, name: string): string | undefined {
	const value = headers[name] ?? headers[name.toLowerCase()];
	return Array.isArray(value) ? value[0] : value;
}

/** Methods whose body is never read. */
const BODYLESS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** True when the request carries a body: a `Content-Length` above 0, or a `Transfer-Encoding`. */
export function requestHasBody(headers: Headers): boolean {
	if (headerOf(headers, 'transfer-encoding')) return true;
	const length = headerOf(headers, 'content-length');
	return length !== undefined && Number(length) > 0;
}

/**
 * True when the request declares (`Content-Length`) a body over `limit` bytes. Adapters
 * answer it with `adapterErrors.payloadTooLarge()` (413) before reading the body, so the
 * client is not left uploading a body that will be refused.
 */
export function declaresBodyOver(headers: Headers, limit: number): boolean {
	const declared = Number(headerOf(headers, 'content-length'));
	return Number.isFinite(declared) && declared > limit;
}

/** The request's media type, lower-cased and without parameters (`''` when there is none). */
export function mediaTypeOf(headers: Headers): string {
	return (headerOf(headers, 'content-type') ?? '').split(';')[0].trim().toLowerCase();
}

/**
 * How to read a request's body on a route that accepts `accepts` (Gamnoid #13):
 * - `'none'`: a bodyless method, or no body sent;
 * - `'json'`: `application/json` (with or without a charset);
 * - `'form'`: `application/x-www-form-urlencoded`, only on `body: 'form'` routes;
 * - `'unsupported'`: anything else, including a body without a `Content-Type`. Adapters
 *   answer it with `adapterErrors.unsupportedMediaType()` (415) before reading the body.
 *
 * The panel API and `/auth/*` are JSON-only, so a cross-site HTML form (urlencoded,
 * multipart or `text/plain`) can never reach them with a body they read.
 */
export function classifyRequestBody(
	method: string,
	headers: Headers,
	accepts: RouteBodyType = 'json',
): RequestBodyKind {
	if (BODYLESS.has(method.toUpperCase()) || !requestHasBody(headers)) return 'none';
	const type = mediaTypeOf(headers);
	if (type === 'application/json') return 'json';
	if (accepts === 'form' && type === FORM_CONTENT_TYPE) return 'form';
	return 'unsupported';
}

/** Keys a form body never sets: they would reach an object's prototype when merged. */
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const REPEATED_KEYS = Symbol('kratosjs.repeatedFormKeys');

/**
 * Parse an `application/x-www-form-urlencoded` body flat: every key maps to a string, the
 * first value of a repeated key wins, brackets are part of the key (`a[b]=1` is the key
 * `'a[b]'`, never a nested object) and `__proto__`, `constructor` and `prototype` are
 * dropped.
 */
export function parseFormBody(body: string | Buffer): Record<string, string> {
	const result: Record<string, string> = {};
	const repeated = new Set<string>();
	for (const [key, value] of new URLSearchParams(typeof body === 'string' ? body : body.toString('utf-8'))) {
		if (UNSAFE_KEYS.has(key)) continue;
		if (Object.prototype.hasOwnProperty.call(result, key)) repeated.add(key);
		else result[key] = value;
	}
	if (repeated.size > 0) Object.defineProperty(result, REPEATED_KEYS, { value: [...repeated] });
	return result;
}

/** The keys that were more than once in a body {@link parseFormBody} parsed. @internal */
export function repeatedFormKeys(body: object): string[] {
	return (body as { [REPEATED_KEYS]?: string[] })[REPEATED_KEYS] ?? [];
}

/** What {@link readRawBody} returns for a body over the limit (the rest was drained, not kept). */
export const BODY_TOO_LARGE = Symbol('kratosjs.body-too-large');

/**
 * Read a request stream into a Buffer up to `limit` bytes. A request whose declared
 * `Content-Length` is over the limit gets {@link BODY_TOO_LARGE} at once, before its body
 * arrives (the rest is drained in the background, so the client reads the 413); one that
 * goes over while streaming (chunked) gets it at the end, the rest drained, not kept.
 */
export function readRawBody(stream: NodeJS.ReadableStream, limit: number): Promise<Buffer | typeof BODY_TOO_LARGE> {
	const headers = (stream as { headers?: Headers }).headers;
	if (headers && declaresBodyOver(headers, limit)) {
		stream.resume();
		return Promise.resolve(BODY_TOO_LARGE);
	}
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let total = 0;
		stream.on('data', (chunk: Buffer | string) => {
			const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
			total += buffer.length;
			if (total <= limit) chunks.push(buffer);
		});
		stream.on('end', () => resolve(total > limit ? BODY_TOO_LARGE : Buffer.concat(chunks)));
		stream.on('error', reject);
	});
}
