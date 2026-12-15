# Deployment

See also [Security](/backend/security) for the checklist before going live.

What a KratosJs server needs in production, on every HTTP adapter: the proxy in front, health
checks, a graceful shutdown, logs and server timeouts.

```typescript
const panel = Panel.make('admin')
	.httpAdapter(new ExpressAdapter())
	.http({
		trustProxy: 1, // one load balancer in front: req.ip, req.protocol and X-Request-Id come from it
		keepAliveTimeout: 65_000, // above the balancer's idle timeout (60 s on most)
		accessLog: true, // one line per request
	})
	.logger(myLogger) // pino, winston, … (default: console)
	.health({ checks: { redis: () => redis.ping() } }) // GET /healthz and /readyz
	.enableShutdownHooks(); // SIGTERM / SIGINT: finish running requests, close the database, exit

await panel.start(Number(process.env.PORT ?? 3000));
```

## Behind a proxy

Set `trustProxy` to the proxies in front of the app, so `req.ip`, `req.protocol` and `req.host`
describe the client and not the proxy. See
[HTTP Adapters → Deploying behind a proxy](/backend/http-adapters#deploying-behind-a-proxy).

## Health checks

```typescript
panel.health({
	path: '/healthz', // default
	readyPath: '/readyz', // default
	checks: {
		redis: async () => {
			await redis.ping();
		},
		payments: () => paymentsClient.isUp(), // false or a throw = down
	},
	timeoutMs: 2000, // per check (default 2000)
});
```

| Path       | Answers                                                                                       |
| ---------- | --------------------------------------------------------------------------------------------- |
| `/healthz` | `200 { "status": "ok" }` while the process serves requests (liveness)                         |
| `/readyz`  | `200 { "status": "ok", "checks": { "database": "ok", "redis": "ok" } }` when everything is up |
|            | `503 { "status": "error", "checks": { "database": "ok", "redis": "error" } }` otherwise       |
|            | `503 { "status": "shutting_down" }` while `stop()` runs                                       |

The `database` check is added when the panel has an ORM. A failed check is logged with its
error; the answer names only the check, so the endpoints can stay public. Both answer
`Cache-Control: no-store`.

## Graceful shutdown

`panel.stop()` stops in order:

1. New requests get `503 { "code": "service_unavailable" }` with `Retry-After: 5` and
   `Connection: close`, so the balancer moves them to another instance.
2. Requests already running finish, up to `timeoutMs` (default 10 s; then a warning is logged).
3. The HTTP server (and the Vite dev server in development) closes.
4. With `closeDatabase: true`, the ORM's connections close.

```typescript
await panel.stop({ timeoutMs: 15_000, closeDatabase: true });
```

`panel.enableShutdownHooks({ signals, timeoutMs })` does this on `SIGTERM` and `SIGINT` (by
default), then exits with code 0 (1 if stopping failed). Call it before `start()`. Give the
platform's grace period (`terminationGracePeriodSeconds` on Kubernetes) a few seconds more than
`timeoutMs`.

## Logs

Core writes its warnings and unexpected errors to the panel's logger, the console by default.
Plug in your own with `panel.logger()`; the signature is `(message, fields?)`:

```typescript
import pino from 'pino';

const log = pino();
panel.logger({
	debug: (msg, fields) => log.debug(fields ?? {}, msg),
	info: (msg, fields) => log.info(fields ?? {}, msg),
	warn: (msg, fields) => log.warn(fields ?? {}, msg),
	error: (msg, fields) => log.error(fields ?? {}, msg),
	child: bindings => wrap(log.child(bindings)), // optional
});
```

`panel.logger(false)` silences it. Every request has `req.log`, the same logger with the
request id on every line:

```typescript
panel.route('post', '/v1/orders', { auth: 'required' }, async (req, reply) => {
	req.log.info('order placed', { orderId: order.id });
	reply.status(201).json(order);
});
```

`panel.http({ accessLog: true })` adds one `info` line per request with `method`, `path`
(without the query string), `status`, `durationMs`, `requestId` and `userId` (when signed in).

## Request ids

Every request has an id, `req.id`. It is sent back as `X-Request-Id`, added to error bodies
(`requestId`) and to every `req.log` line, so a user's error report leads to the logs.

| Setting                               | `req.id`                                                                |
| ------------------------------------- | ----------------------------------------------------------------------- |
| default                               | a random UUID                                                           |
| `trustProxy` set (not `false`)        | the incoming `X-Request-Id` when a trusted proxy connected, else a UUID |
| `requestIdHeader: 'x-correlation-id'` | that header from any client, else a UUID                                |
| `requestIdHeader: false`              | always a UUID                                                           |

An incoming id is used only when it is 1 to 128 letters, digits, `.`, `_`, `:` or `-`.

## Server timeouts and host

```typescript
panel.http({
	host: '127.0.0.1', // listen on one interface (default: all)
	requestTimeout: 30_000, // most time to receive a whole request (Node default 300 s)
	headersTimeout: 20_000, // most time to receive the headers (Node default 60 s)
	keepAliveTimeout: 65_000, // idle keep-alive time (Node default 5 s)
});
```

Every official adapter applies them to the server it creates. Behind a load balancer, keep
`keepAliveTimeout` above the balancer's idle timeout, or it may reuse a connection the app just
closed and answer 502. On an app you passed to the adapter (`new ExpressAdapter({ app })`,
NestJS), the server is yours: set them there.
