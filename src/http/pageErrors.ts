/**
 * Refusals a person sees. The CSRF check answers its own refusal (JSON); on a page's route a
 * browser that posted a plain HTML form would show that JSON as text. `panel.route()` sets a
 * page handler for such a request, and {@link refuseRequest} answers through it.
 */
import { sendError } from './errors.js';
import type { KratosReply, KratosRequest } from './types.js';

type PageErrorHandler = (error: unknown) => Promise<void>;

const handlers = new WeakMap<KratosRequest, PageErrorHandler>();

/** Answer this request's refusals with the route's error page. @internal */
export function setPageErrorHandler(req: KratosRequest, handler: PageErrorHandler): void {
	handlers.set(req, handler);
}

/** Answer `error`: the route's error page when it has one for this request, else JSON. @internal */
export async function refuseRequest(reply: KratosReply, req: KratosRequest, error: unknown): Promise<void> {
	const page = handlers.get(req);
	if (page) await page(error);
	else sendError(reply, error, req, { legacyErrorField: true });
}
