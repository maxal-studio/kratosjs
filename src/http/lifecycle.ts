import type { Panel } from '../Panel';
import { answeredError, sendError } from './errors';
import { adapterErrors } from './errorFormat';
import { setReplySecurityHeaders } from './reply';
import { clientAddressForAllowList } from './request';
import type { KratosHandler, KratosReply, KratosRequest } from './types';

/** What an `onResponse` hook learns about the finished request. */
export interface ResponseInfo {
	/** The status sent. */
	statusCode: number;
	/** Time from the request reaching the panel to the handler finishing, in milliseconds. */
	durationMs: number;
	/** The error answered with (a thrown error, a 404, …), if any. */
	error?: unknown;
}

/** Runs after every panel and route response: metrics, audit lines, … Errors are logged. */
export type OnResponseHook = (req: KratosRequest, reply: KratosReply, info: ResponseInfo) => void | Promise<void>;

/**
 * Wrap a fully composed route handler with the per-request work every route shares:
 * the `X-Request-Id` answer header, the in-flight count used by `panel.stop()`, the
 * panel's security headers for HTML answers, `allowIps` (again: adapters check it before
 * the body is read), and, once the handler is done, the `onResponse` hooks and the access log.
 */
export function withRequestLifecycle(panel: Panel, handler: KratosHandler): KratosHandler {
	return async (req, reply) => {
		const started = performance.now();
		reply.header('X-Request-Id', req.id);
		const securityHeaders = panel.getSecurityHeaderSet?.();
		if (securityHeaders) setReplySecurityHeaders(reply, securityHeaders);
		if (panel.isClientIpAllowed && !panel.isClientIpAllowed(clientAddressForAllowList(req))) {
			sendError(reply, adapterErrors.ipNotAllowed(), req);
			return;
		}
		const release = panel.trackRequest(reply);
		if (!release) return; // shutting down: answered 503
		try {
			await handler(req, reply);
		} finally {
			release();
			await panel.finishRequest(req, reply, {
				statusCode: reply.statusCode,
				durationMs: Math.round((performance.now() - started) * 10) / 10,
				error: answeredError(reply),
			});
		}
	};
}
