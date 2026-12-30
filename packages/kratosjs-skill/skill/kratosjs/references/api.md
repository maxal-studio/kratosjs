# Custom API routes, errors and operations

`panel.route()` routes are public, bare (not prefixed) and run on every HTTP adapter. This page
covers what an API needs around them: errors, request ids and logs, middleware, response
hooks, health checks and shutdown. Views (SSR pages) are in `views.md`.

## Routes

```ts
import { adminRoute, ConflictError } from '@maxal_studio/kratosjs';

// Public JSON endpoint
panel.route('get', '/v1/status', (req, reply) => reply.json({ ok: true }));

// Signed-in user (the panel's auth), bigger body
panel.route('post', '/v1/imports', { auth: 'required', bodyLimit: '10mb' }, async (req, reply) => {
	req.log.info('import started', { rows: req.body.rows.length });
	reply.status(202).json({ queued: true });
});

// Under the panel API base path (`/kratosjs/api/reindex`), auth required
panel.route('post', '/reindex', adminRoute(panel), handler);
```

- Paths: literal segments and `:name` only (`*`, `?`, `(…)`, `{…}`, `+` are refused). Catch-all answers go in `panel.notFound(handler)`.
- Routes are buffered and registered at `start()`, before the panel's own routes. `panel.printRoutes()` (after `start()`) lists what is served, one `GET /v1/status (app)` line per route.
- Bodies: JSON only; anything else is `415 unsupported_media_type` before the handler runs. `{ body: 'form' }` also reads urlencoded HTML forms (flat strings). JSON answers are `Cache-Control: no-store` unless you set one.
- `{ securityHeaders: { contentSecurityPolicy, frameOptions, referrerPolicy, extra } }` changes this route's security headers (`contentSecurityPolicy` may be `base => string`); it can add or change, not remove.
- Inside a handler: `getEm()`, `t()`, `getRequestContext()` work; `req.authUser` is set after `{ auth }`.

## Schemas, rate limits, OpenAPI

```ts
import { z } from 'zod';
panel.openapi({ info: { title: 'Shop API', version: '1.0.0' } }); // serves /openapi.json

panel.route(
	'post',
	'/v1/orders/:id',
	{
		auth: 'required',
		rateLimit: [{ limit: 30, windowSeconds: 60, by: 'user' }], // 'ip' (default) | 'user' | (req) => key
		schema: {
			params: z.object({ id: z.uuid() }),
			query: z.object({ dryRun: z.coerce.boolean().default(false) }),
			body: z.object({ items: z.array(Item).min(1) }),
			response: { 201: Order, 204: null }, // 2xx answers checked
		},
		openapi: { operationId: 'createOrder', tags: ['orders'], summary: 'Place an order', errors: [409] },
	},
	async (req, reply) => {
		// req.params/query/body typed
		reply.status(201).json(await place(req.body)); // only Order's fields are sent
	},
);
```

- Any Standard Schema library (zod 3.24+/4, valibot, arktype). No dependency in core.
- Invalid input: `400 { code: 'validation_failed', details: { issues: [{ in: 'body', path: 'items.0.qty', message }] } }`; the handler never runs.
- `schema.response`: a 2xx `reply.json()` is parsed (unknown fields dropped); a mismatch or an undeclared 2xx status → logged 500 `internal_error`. Error answers are not checked. Path/query values are strings: `z.coerce.number()`.
- Rate limits: IP rules run before auth, others after. `RateLimit-*` headers; 429 `too_many_requests` + `Retry-After`. Store = `panel.http({ rateLimitStore })`; a failing store is logged and the panel counts in this process until it answers (`withMemoryFallback`), so limits keep working. Sign-in and challenge limits count in the auth store (the database) instead (5.0). `rateLimit({ name, limit, windowSeconds })` middleware; `hitRateLimit(req, reply, { name, limit, windowSeconds }, key)` for keys known in the handler.
- OpenAPI: routes with `schema` or `openapi` are listed; `operationId` names body components; zod `.meta({ id })` → shared components; `auth` → bearerAuth + 401. Options: `version: '3.0' | '3.1'`, `path` (or false), `include`, `toJSONSchema`, `errorSchema`, `securitySchemes`. `panel.openApiDocument()` returns it (for build scripts).

## Errors

Throw, don't build error bodies:

```ts
import {
	BadRequestError,
	ConflictError,
	ForbiddenError,
	HttpError,
	NotFoundError,
	TooManyRequestsError,
} from '@maxal_studio/kratosjs';

throw new NotFoundError('Order not found'); // 404 { message, code: 'not_found' }
throw new ConflictError('Locked', { code: 'order_locked', details: { id } });
throw new TooManyRequestsError('Slow down', { retryAfter: 30 }); // + Retry-After: 30
throw new HttpError(402, 'Upgrade', { code: 'plan_required', headers: { 'X-Plan': 'pro' } });
```

- Every error answer (panel API, your routes, the adapter's 404, and those answered before a route runs: 413 `payload_too_large`, 400 `invalid_json`, 400 `bad_address`, 401 `missing_credentials`) is `{ message, code, details?, requestId }` with an `X-Request-Id` header; validation errors add `field`, `rule`, `messageKey`, `params`. Auth answers also carry `error` (a copy of `message`, removed in 5.0).
- A plain `Error` is a 500 `internal_error` with a generic message (logged with the real one). The status is never guessed from the message.
- Your own shape: `panel.http({ formatError: (info, req) => body })` (`info`: status, message, code, details, headers, requestId, unexpected, error); it gets `req` for pre-route errors too. A `formatError` that throws or returns something unserialisable falls back to the default body. In your code: `sendError(reply, error)` or `panel.errorResponse(error, req)`.
- Typed errors: `BadRequestError` 400, `UnauthorizedError` 401, `ForbiddenError` 403, `NotFoundError` 404, `ConflictError` 409, `PayloadTooLargeError` 413, `TooManyRequestsError` 429, `ServiceUnavailableError` 503 (both take `{ retryAfter }`), `HttpError(status, message, { code, details, headers })`. Only `HttpError`s (brand-checked, across module copies) keep their status: another library's error with a `status` field is a 500.

## Request ids and logs

- `req.id`: a UUID, or the incoming `X-Request-Id` when trusted (`trustProxy` set and the connection is from a trusted proxy, or `panel.http({ requestIdHeader: 'x-correlation-id' })`; `false` = always generate). Sent back as `X-Request-Id`, added to error bodies.
- `req.log.info(msg, fields)`: the panel logger with `requestId` on every line.
- `panel.logger({ debug, info, warn, error, child? })`, signature `(message, fields?)`; pino: `info: (m, f) => log.info(f ?? {}, m)`. `panel.logger(false)` silences. Default: console.
- `panel.http({ accessLog: true })`: one `info` line per request (method, path without query, status, durationMs, requestId, userId).

## Middleware and response hooks

```ts
panel.use(async (req, reply, next) => {
	// scope 'all' (default) | 'panel' | 'routes'
	if (maintenance) return reply.status(503).json({ message: 'Back soon', code: 'maintenance' });
	await next();
});
panel.onResponse((req, reply, { statusCode, durationMs, error }) => metrics.observe(req.path, statusCode, durationMs));
```

- `use()` runs after the ORM/locale context, before auth, on panel API and `panel.route()` answers only (not static files, the admin shell, preflights or the default 404). `panel.middleware([...])` sets panel-scope middleware (replaces).
- `panel.use(mw, { after: 'auth' })` (5.1) runs after the auth step: `req.auth` (user, session with `confirmations`) is set, so it can guard by session state or rate-limit per user. Not run when auth answered 401; on `panel.route()` routes it runs right after the route's auth, before `freshAuth`, per-user limits and schema validation.
- `onResponse` runs after the response is sent; errors in it are logged. `reply.statusCode` and `reply.getHeader(name)` read what was sent.

## Operations

```ts
panel
	.http({ trustProxy: 1, keepAliveTimeout: 65_000, requestTimeout: 30_000, headersTimeout: 20_000, host: '0.0.0.0' })
	.health({ checks: { redis: () => redis.ping() } }) // GET /healthz, /readyz (database check added automatically)
	.enableShutdownHooks(); // SIGTERM/SIGINT → stop({ closeDatabase: true }) → exit
```

- `/readyz` answers 503 with `{ status: 'error', checks: { redis: 'error' } }` (failures logged, never sent) and `{ status: 'shutting_down' }` during `stop()`.
- `panel.stop({ timeoutMs = 10000, closeDatabase })`: new requests get 503 `service_unavailable` + `Retry-After: 5` + `Connection: close`; running ones finish; then the server closes.
- Behind a load balancer set `keepAliveTimeout` above its idle timeout (else random 502s).
- An internal panel: `panel.http({ allowIps: ['10.0.0.0/8'] })` → every other client gets `403 ip_not_allowed` (files and admin client included). Needs `trustProxy` as a hop count or CIDRs behind a proxy (`true` is refused at `start()`); keep a VPN/proxy allow-list in front.

## Testing

```ts
import { createTestClient, InMemoryHttpAdapter } from '@maxal_studio/kratosjs/testing';

const panel = createPanel().httpAdapter(new InMemoryHttpAdapter()).adminClient(false).views(false).logger(false);
await panel.start(0); // free port
const client = createTestClient(panel); // cookie jar, same-origin Origin header, CSRF token on writes
await client.login({ email: 'admin@example.com', password: 'secret' }); // provider 'password' by default; throws on failure
// or: await client.actingAs({ id: 1 }) (a session without a password); client.withToken(plainText) for token-guard routes
const { status, body } = await client.post('/products', { name: 'Desk' }); // path relative to the API base path
await client.get('/healthz', { root: true }); // your own routes
await panel.stop({ closeDatabase: true });
```

- Don't parse `Set-Cookie` or build `Cookie` headers by hand; don't fake the request context — call over HTTP.
- Error bodies carry a fresh `requestId`: assert with `toMatchObject`, not `toEqual`.
- Hand-made `KratosRequest`/`KratosReply` mocks need `id` + `log` (request) and `statusCode` + `getHeader()` (reply); prefer `buildKratosRequest()` / `createReply()` from core.

## Custom HTTP adapters

Rarely needed (Express/Fastify/Hapi/Koa/NestJS exist). An adapter must build requests and replies with `buildKratosRequest()` / `createReply()`; pass the request to `panel.errorResponse(error, req)` for errors it answers itself (body too large, invalid JSON, missing credentials via `hasAuthCredentials()`/`RouteDefinition.requiresCredentials`, its 404 → `ctx.notFound`) so they carry `requestId`; honour `RouteDefinition.bodyLimit` (`BodyLimitTable`) and `uploadBodyLimit`; answer a body `classifyRequestBody(method, headers, route.body)` calls `'unsupported'` with `adapterErrors.unsupportedMediaType()` (415) before reading it and parse `'form'` bodies with `parseFormBody()`; call `ctx.clientAllowed(remoteAddress, headers)` first (`adapterErrors.ipNotAllowed()`, 403); send `ctx.securityHeaders` on every answer (shared app: the panel's own) and the shell with `spa.indexHeaders()`; serve static mounts with `resolveStaticFile()` (`Cache-Control`, `.br`/`.gz` siblings; the SPA shell `no-cache`). Verify with `runHttpAdapterContractSuite` from `@maxal_studio/kratosjs/testing`.
