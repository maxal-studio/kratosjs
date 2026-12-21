import type { KratosRequest } from './types';
import type { Panel } from '../Panel';
import type { RequestContext } from '../RequestContext';
import { requestContextStorage } from '../RequestContextStorage';

/** Build the framework-neutral RequestContext from a KratosRequest. */
export function buildRequestContext(panel: Panel, req: KratosRequest): RequestContext {
	return withEm(panel, {
		request: req,
		ip: req.ip,
		user: req.authUser,
		...(req.auth ? { auth: req.auth } : {}),
		query: req.query,
		body: req.body as Record<string, any> | undefined,
		headers: req.headers,
		resolveMediaUrl: (mediaValue: any) => panel.resolveMediaUrl(mediaValue),
		activeLocale: panel.resolveLocale({
			query: req.query as Record<string, unknown>,
			headers: req.headers,
		}),
	});
}

/** Expose the request's entity manager as `context.em`, resolved on first use (none without an ORM). */
export function withEm(panel: Panel, context: RequestContext): RequestContext {
	Object.defineProperty(context, 'em', {
		enumerable: false,
		configurable: true,
		get: () => {
			try {
				return panel.getEm();
			} catch {
				return undefined; // no ORM configured or not started
			}
		},
	});
	return context;
}

/**
 * Continue the request inside a fresh request context, so `getRequestContext().user`
 * (forms, tables, hooks, `t()`) sees the user an auth middleware just attached. Route
 * middleware like `requireAuth` runs after the route's context was built; without this
 * the context kept the anonymous user.
 */
export async function continueWithUser(panel: Panel, req: KratosRequest, next: () => Promise<void>): Promise<void> {
	const current = requestContextStorage.getStore();
	if (current && current.user === req.authUser) return next();
	await requestContextStorage.run(buildRequestContext(panel, req), next);
}
