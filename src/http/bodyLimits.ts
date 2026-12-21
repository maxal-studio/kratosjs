import type { RouteDefinition } from './types';
import type { RouteBodyType } from './bodies';
import type { CredentialSpec } from './credentials';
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

type LimitEntry = {
	regex: RegExp;
	limit: number;
	requiresCredentials: boolean | CredentialSpec;
	body: RouteBodyType;
};

/** What {@link BodyLimitTable.match} knows about a request's route. */
export interface BodyRouteMatch {
	/** The body limit in bytes (the default for an unmatched request). */
	limit: number;
	/**
	 * Refuse the request before its body is read when it has none of these credentials
	 * (pass it to `hasAuthCredentials(headers, requiresCredentials)`); false: no check.
	 */
	requiresCredentials: boolean | CredentialSpec;
	/** What the route accepts (`'json'` for an unmatched request). */
	body: RouteBodyType;
	/** A panel route matched (false: the request is the app's own, or a 404). */
	matched: boolean;
}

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
	add(route: Pick<RouteDefinition, 'method' | 'path' | 'bodyLimit' | 'requiresCredentials' | 'body'>): void {
		const method = route.method.toUpperCase();
		if (BODYLESS.has(method)) return;
		const limit = route.bodyLimit ? parseByteSize(route.bodyLimit) : this.defaultBytes;
		const requiresCredentials = route.requiresCredentials || false;
		const list = this.routes.get(method) ?? [];
		// Case-insensitive, like Express's and @koa/router's default matching: a request the
		// router sends to the route must get the route's body rules (`/AUTH/login` too), or its
		// body would be parsed with the defaults. Matching more than the router is the safe side.
		const regex = new RegExp(compileRoutePath(route.path).source, 'i');
		list.push({ regex, limit, requiresCredentials, body: route.body ?? 'json' });
		this.routes.set(method, list);
	}

	/** The limit, in bytes, for a request. Unmatched requests get the default. */
	limitFor(method: string, pathname: string): number {
		return this.match(method, pathname).limit;
	}

	/**
	 * The matched route's limit, whether it needs credentials before its body is read, and
	 * the bodies it accepts.
	 */
	match(method: string, pathname: string): BodyRouteMatch {
		const list = this.routes.get(method.toUpperCase());
		if (list) {
			for (const route of list) {
				if (route.regex.test(pathname)) {
					return {
						limit: route.limit,
						requiresCredentials: route.requiresCredentials,
						body: route.body,
						matched: true,
					};
				}
			}
		}
		return { limit: this.defaultBytes, requiresCredentials: false, body: 'json', matched: false };
	}
}
