import { describe, expect, it } from 'vitest';
import { handleError } from '../src/http/errors';
import { ForbiddenError, isHttpError } from '../src/http/HttpError';

// An HTTP client's error (AxiosError) has a numeric status, a name ending in "Error" and a
// toJSON() that includes the outbound request config and headers. It was answered with
// its upstream status and that JSON; it is an unexpected error and gets a generic 500.

class AxiosLikeError extends Error {
	status = 401;
	config = { headers: { Authorization: 'Bearer sk_live_secret' } };
	constructor() {
		super('Request failed with status code 401');
		this.name = 'AxiosError';
	}
	toJSON() {
		return { message: this.message, stack: this.stack, config: this.config };
	}
}

function capture() {
	const out: { status?: number; body?: any } = {};
	return {
		out,
		reply: {
			status(code: number) {
				out.status = code;
				return { json: (body: unknown) => (out.body = body) };
			},
		},
	};
}

describe('typed errors', () => {
	it('does not treat look-alike errors as HttpError', () => {
		const { out, reply } = capture();
		const original = console.error;
		console.error = () => {};
		handleError(reply, new AxiosLikeError());
		console.error = original;
		expect(isHttpError(new AxiosLikeError())).toBe(false);
		expect(out.status).toBe(500);
		expect(JSON.stringify(out.body)).not.toContain('sk_live_secret');
	});

	it('recognises HttpError copies from another module instance by their brand', () => {
		const copy = Object.assign(new Error('Nope'), {
			status: 403,
			[Symbol.for('kratosjs.HttpError')]: true,
		});
		expect(isHttpError(copy)).toBe(true);
		const { out, reply } = capture();
		handleError(reply, new ForbiddenError('No', { code: 'locked' }));
		expect(out).toEqual({ status: 403, body: { message: 'No', code: 'locked' } });
	});
});
