import type { HttpMethod, RouteDefinition } from './types';
import { parseByteSize } from './request';

/** Default JSON body limit for every route without its own (`panel.http({ bodyLimit })`). */
export const DEFAULT_BODY_LIMIT = '1mb';

/** Default limit of the panel's media upload routes (`panel.http({ uploadBodyLimit })`). */
export const DEFAULT_UPLOAD_BODY_LIMIT = '50mb';

/** Compile a ':name'-segment route path into an anchored RegExp. */
export function compileRoutePath(routePath: string): RegExp {
	const pattern = routePath
		.split('/')
		.map(segment => (segment.startsWith(':') ? '[^/]+' : segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
		.join('/');
	return new RegExp(`^${pattern}/?$`);
}

/**
 * Per-route body limits for adapters whose body parser runs before routing
 * (Express, Koa). Routes are checked in registration order, which is also the
 * order the router matches them, so the first matching route decides.
 */
export class BodyLimitTable {
	private readonly routes: { method: HttpMethod; regex: RegExp; limit: number; requiresCredentials: boolean }[] = [];
	private readonly defaultBytes: number;

	constructor(defaultLimit: string) {
		this.defaultBytes = parseByteSize(defaultLimit);
	}

	/** Record a route's limit (routes without `bodyLimit` use the default). */
	add(route: Pick<RouteDefinition, 'method' | 'path' | 'bodyLimit' | 'requiresCredentials'>): void {
		this.routes.push({
			method: route.method,
			regex: compileRoutePath(route.path),
			limit: route.bodyLimit ? parseByteSize(route.bodyLimit) : this.defaultBytes,
			requiresCredentials: route.requiresCredentials === true,
		});
	}

	/** The limit, in bytes, for a request. Unmatched requests get the default. */
	limitFor(method: string, pathname: string): number {
		return this.match(method, pathname).limit;
	}

	/** The matched route's limit and whether it needs credentials before its body is read. */
	match(method: string, pathname: string): { limit: number; requiresCredentials: boolean } {
		const upper = method.toUpperCase();
		for (const route of this.routes) {
			if (route.method === upper && route.regex.test(pathname)) {
				return { limit: route.limit, requiresCredentials: route.requiresCredentials };
			}
		}
		return { limit: this.defaultBytes, requiresCredentials: false };
	}
}
