import type { RouteDefinition } from './types';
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

/** Characters with a framework-specific meaning in a route path (wildcards, regex groups, optionals). */
const UNPORTABLE_PATH = /[*?()[\]{}+]/;

/**
 * Throw when a route path uses syntax that adapters read differently (`*`, `(...)`,
 * `{...}`, `?`): only literal segments and `:name` parameters mean the same thing on
 * Express, Fastify, Hapi and Koa.
 */
export function assertPortableRoutePath(routePath: string): void {
	if (UNPORTABLE_PATH.test(routePath)) {
		throw new Error(
			`[kratosjs] route path '${routePath}': use literal segments and :name parameters only ` +
				'(wildcards, optional and regex segments differ between HTTP adapters). ' +
				'For a catch-all answer use panel.notFound(handler).',
		);
	}
}

/** Methods that carry no body: no limit lookup is needed. */
const BODYLESS = new Set(['GET', 'HEAD', 'OPTIONS']);

type LimitEntry = { regex: RegExp; limit: number; requiresCredentials: boolean };

/**
 * Per-route body limits for adapters whose body parser runs before routing
 * (Express, Koa). Routes are checked in registration order, which is also the
 * order the router matches them, so the first matching route decides.
 */
export class BodyLimitTable {
	private readonly routes = new Map<string, LimitEntry[]>();
	private readonly defaultBytes: number;

	constructor(defaultLimit: string) {
		this.defaultBytes = parseByteSize(defaultLimit);
	}

	/** Record a route's limit (routes without `bodyLimit` use the default). */
	add(route: Pick<RouteDefinition, 'method' | 'path' | 'bodyLimit' | 'requiresCredentials'>): void {
		const method = route.method.toUpperCase();
		if (BODYLESS.has(method)) return;
		const limit = route.bodyLimit ? parseByteSize(route.bodyLimit) : this.defaultBytes;
		const requiresCredentials = route.requiresCredentials === true;
		const list = this.routes.get(method) ?? [];
		list.push({ regex: compileRoutePath(route.path), limit, requiresCredentials });
		this.routes.set(method, list);
	}

	/** The limit, in bytes, for a request. Unmatched requests get the default. */
	limitFor(method: string, pathname: string): number {
		return this.match(method, pathname).limit;
	}

	/** The matched route's limit and whether it needs credentials before its body is read. */
	match(method: string, pathname: string): { limit: number; requiresCredentials: boolean } {
		const list = this.routes.get(method.toUpperCase());
		if (list) {
			for (const route of list) {
				if (route.regex.test(pathname)) {
					return { limit: route.limit, requiresCredentials: route.requiresCredentials };
				}
			}
		}
		return { limit: this.defaultBytes, requiresCredentials: false };
	}
}
