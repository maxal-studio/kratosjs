import { TooManyRequestsError } from './HttpError';
import type { KratosMiddleware, KratosReply, KratosRequest } from './types';

/**
 * A rate limit: at most `limit` requests per `windowSeconds`, counted per client IP, per
 * signed-in user, or per a key of your own. Counts live in `panel.http({ rateLimitStore })`.
 */
export interface RouteRateLimit {
	limit: number;
	windowSeconds: number;
	/**
	 * What is counted: `'ip'` (default, `req.ip`), `'user'` (the user source and id; the IP when
	 * signed out), or a function returning a key (`undefined` skips the limit).
	 */
	by?: 'ip' | 'user' | ((req: KratosRequest) => string | undefined | Promise<string | undefined>);
	/** Names the counter (default: the route's method and path). Rules sharing a name share counts. */
	name?: string;
}

async function subjectOf(rule: RouteRateLimit, req: KratosRequest): Promise<string | undefined> {
	const by = rule.by ?? 'ip';
	if (typeof by === 'function') return by(req);
	// (source, id): user 1 of the players is not admin 1
	if (by === 'user' && req.auth) return `user:${req.auth.userSource}:${req.auth.user.id}`;
	if (by === 'user' && req.authUser?.id !== undefined) return `user:${req.authUser.id}`;
	return `ip:${req.ip ?? 'unknown'}`;
}

/**
 * Count one hit of `rule` for `subject` and throw `TooManyRequestsError` (429 with
 * `Retry-After`) past the limit; sets `RateLimit-Limit`, `RateLimit-Remaining` and
 * `RateLimit-Reset` on `reply`. The panel's store counts in this process while a shared
 * store is down (see `withMemoryFallback`); if a store still throws, the request is allowed
 * and the error logged: an outage of Redis must not lock everyone out.
 */
export async function hitRateLimit(
	req: KratosRequest,
	reply: KratosReply | undefined,
	rule: RouteRateLimit & { name: string },
	subject: string,
): Promise<void> {
	let entry;
	try {
		entry = await req.panel.getRateLimitStore().increment(`rl:${rule.name}:${subject}`, rule.windowSeconds * 1000);
	} catch (error) {
		req.log.error('Rate-limit store failed; the request is allowed', { error, limit: rule.name });
		return;
	}
	const resetSeconds = Math.max(0, Math.ceil((entry.resetAt - Date.now()) / 1000));
	reply?.header('RateLimit-Limit', String(rule.limit));
	reply?.header('RateLimit-Remaining', String(Math.max(0, rule.limit - entry.count)));
	reply?.header('RateLimit-Reset', String(resetSeconds));
	if (entry.count > rule.limit) {
		throw new TooManyRequestsError('Too many requests', { retryAfter: Math.max(1, resetSeconds) });
	}
}

/** Fail fast on a malformed rule. @internal */
export function assertRateLimit(rule: RouteRateLimit, where: string): void {
	if (!Number.isInteger(rule.limit) || rule.limit < 1) {
		throw new Error(`[kratosjs] ${where}: rateLimit.limit must be a positive integer`);
	}
	if (!(rule.windowSeconds > 0)) throw new Error(`[kratosjs] ${where}: rateLimit.windowSeconds must be positive`);
	const by = rule.by ?? 'ip';
	if (by !== 'ip' && by !== 'user' && typeof by !== 'function') {
		throw new Error(`[kratosjs] ${where}: rateLimit.by must be 'ip', 'user' or a function`);
	}
}

/**
 * Middleware enforcing a rate limit, for `panel.use()` or a route's middleware list:
 * `panel.use(rateLimit({ name: 'api', limit: 300, windowSeconds: 60 }))`.
 */
export function rateLimit(rule: RouteRateLimit): KratosMiddleware {
	assertRateLimit(rule, 'rateLimit()');
	const named = { ...rule, name: rule.name ?? 'global' };
	return async (req, reply, next) => {
		const subject = await subjectOf(named, req);
		if (subject !== undefined) await hitRateLimit(req, reply, named, subject);
		await next();
	};
}

/** The middleware for a route's `rateLimit` option. @internal */
export function routeRateLimitStep(rule: RouteRateLimit, defaultName: string): KratosMiddleware {
	return rateLimit({ ...rule, name: rule.name ?? defaultName });
}
