---
title: Writing an HTTP Adapter
---

# Writing an HTTP Adapter

An adapter connects KratosJs to an HTTP framework. Because core composes the entire
request pipeline itself, an adapter is a thin translation layer — the Express adapter is
~150 lines. This guide walks through the contract; use
`@maxal_studio/kratosjs-express` and core's `InMemoryHttpAdapter` (bare `node:http`) as
reference implementations.

## The contract

```typescript
import { KratosHttpAdapter } from '@maxal_studio/kratosjs';
import type { AdapterInitContext, AdminSpaService, RouteDefinition, StaticMount } from '@maxal_studio/kratosjs';

export class MyAdapter extends KratosHttpAdapter {
	readonly name = 'my-framework';

	init(ctx: AdapterInitContext): void | Promise<void> {}
	registerRoute(route: RouteDefinition): void {}
	useStatic(mount: StaticMount): void {}
	serveAdminSpa(spa: AdminSpaService): void | Promise<void> {}
	listen(port: number, callback?: () => void): Promise<void> {}
	getPort(): number {}
	close(): Promise<void> {}
	getNative<T = unknown>(): T {}
}
```

The panel drives it in a fixed order during `start()`:

```text
init(ctx) → useStatic(...) per mount → registerRoute(...) per route
        → serveAdminSpa(spa) → listen(port)
```

### `init(ctx)`

Create the native app. Install JSON body parsing honoring `ctx.bodyLimit` — the default for
routes without their own limit ('1mb') — **and** each route's `route.bodyLimit` (the panel's
upload routes carry `uploadBodyLimit`, '50mb'). A larger body must get a JSON `413` and never
be parsed. When the parser runs before routing (Express, Koa), `BodyLimitTable` from core
picks the limit per request: `match(method, path)` returns `{ limit, requiresCredentials, body, matched }`
(`matched: false` is a request no panel route takes: the app's own, or a 404). Apply CORS per
`ctx.cors` (`{ origin, credentials } | false`; the panel default is `false`). Static mounts flagged `untrusted` (upload folders) must send
`untrustedFileHeaders(filePath)` with every file. Do **not** install cookie parsing — core parses the
`Cookie` header itself. `ctx.panelPath` is the admin UI mount path (default `'/'`) — used
in `serveAdminSpa` to scope the SPA.

Since 4.0 the context also carries:

- `ctx.trustProxy` — `panel.http({ trustProxy })`. Core resolves `req.ip` from it; pass the
  socket address as `remoteAddress` to `buildKratosRequest` (and keep `ip` as your
  framework's value). You may also apply it to the framework itself.
- `ctx.notFound` — the panel's last-resort handler (the app's `panel.notFound()` or a JSON
  404). Call it, like a route handler, for requests that nothing else answered: after
  routes, static mounts (including a missing file) and the SPA fallback. On an app the
  user passed in, install it only when `ctx.customNotFound` is true.
- `ctx.securityHeaders` — the panel's headers (`panel.http({ securityHeaders })`, with the API
  policy `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`). On an app the
  adapter owns, send them on every response: routes, static files, the admin client,
  preflights, errors answered before a route runs, 404s. On an app the user passed in, only on
  the panel's own answers (its routes, static mounts and admin client). A header the handler
  or a static mount sets wins. HTML documents get the document policy on top: core's
  `reply.html()` and views set it themselves, the admin shell's comes from `spa.indexHeaders()`.
- `ctx.clientAllowed` — set when `panel.http({ allowIps })` is. Call
  `ctx.clientAllowed(socketRemoteAddress, headers)` **first**, before the body is read, for
  every request the adapter serves (on an app the user passed in: the panel's own answers),
  and answer `panel.errorResponse(adapterErrors.ipNotAllowed(), req)` (`403 ip_not_allowed`)
  when it returns false. Core resolves the client from the socket address and
  `X-Forwarded-For` with `trustProxy`.
- A malformed address (`/orders/%zz`), on a server the adapter owns: after the headers and `clientAllowed`,
  `if (isMalformedAddress(url))` answer `panel.errorResponse(adapterErrors.badAddress(), req)` (`400 bad_address`). Frameworks have
  answers of their own for it, some of them before any hook, without the headers.

### `registerRoute(route)`

Map one `RouteDefinition` onto the native router:

- `route.method` — uppercase (`'GET'`, `'POST'`, ...)
- `route.path` — absolute, already prefixed with the panel base path; the pattern language
  is `':name'` segments only (no regexes or wildcards), which Express 5, Fastify, and most
  routers support natively
- `route.handler` — **one** fully composed function; auth, ORM/request context, and error
  handling are already inside it

Routes are registered in table order and the adapter MUST preserve that order as match
precedence (first match wins).

When `route.requiresCredentials` is set (an auth-required route with a large `bodyLimit`, such
as the media upload routes), answer `MISSING_CREDENTIALS` (`401` JSON) **before reading the
body** when `hasAuthCredentials(headers)` is false (no auth cookie, no `Bearer` header), so an
anonymous client can't make the server parse a large body. Both are exported from core; the
token itself is still checked by the composed handler. Express and Koa check it in their
body-parsing middleware (`BodyLimitTable.match()` returns the flag), Fastify in an `onRequest`
route hook, Hapi in a route `onPreAuth` extension.

Panel routes read **JSON only**, unless `route.body === 'form'`. Before reading a body, call
`classifyRequestBody(method, headers, route.body)`:

| Result          | Do                                                                                                    |
| --------------- | ----------------------------------------------------------------------------------------------------- |
| `'none'`        | GET/HEAD/OPTIONS, or no body: read nothing                                                            |
| `'json'`        | parse JSON with the route's limit                                                                     |
| `'form'`        | (`body: 'form'` routes only) read the raw body (`readRawBody(stream, limit)`), then `parseFormBody()` |
| `'unsupported'` | answer `panel.errorResponse(adapterErrors.unsupportedMediaType(), req)` (`415`) unread                |

A body whose declared `Content-Length` is over the route's limit (`declaresBodyOver(headers,
limit)`) gets the `413` before it is read, so the client is not left uploading it. Never let the
framework's own form or multipart parser fill `req.body` on a panel route. On an app the user
passed in, the app's own routes keep their parsers. `BodyLimitTable` matches paths
case-insensitively with an optional trailing slash: it must match every request your router
sends to a panel route, or that request gets the defaults (no `415`, no early `401`).

Per request, build the neutral request/reply and invoke the handler:

```typescript
import { buildKratosRequest, createReply, type ReplyDriver } from '@maxal_studio/kratosjs';

nativeRouter[method](route.path, async (nativeReq, nativeRes) => {
	const req = buildKratosRequest({
		method: nativeReq.method,
		url: nativeReq.url, // path INCLUDING query string
		protocol, // honor x-forwarded-proto when present
		host: nativeReq.headers.host,
		ip: nativeReq.socket?.remoteAddress,
		params: nativeReq.params,
		query: nativeReq.query,
		body: nativeReq.body,
		headers: nativeReq.headers,
		raw: nativeReq,
		panel: this.panel, // from init(ctx)
	});
	const reply = createReply(new MyReplyDriver(nativeRes));
	await route.handler(req, reply);
});
```

`buildKratosRequest` derives everything else (cookie parsing, case-insensitive header
lookup, media helpers). The `ReplyDriver` is the only response surface you implement:

```typescript
class MyReplyDriver implements ReplyDriver {
	constructor(private res: NativeResponse) {}
	get raw() {
		return this.res;
	}
	setStatus(code: number) {}
	setHeader(name: string, value: string) {}
	appendHeader(name: string, value: string) {} // multiple Set-Cookie headers!
	sendBody(body: string | Buffer) {} // terminal: write + end
}
```

Core implements the full `KratosReply` on top (JSON content types, redirects, RFC 6265
cookie serialization, double-send protection) — so those behave byte-identically on every
adapter.

### `useStatic(mount)`

Serve `mount.directory` at `mount.urlPath` (e.g. `express.static`). Guard against path
traversal if your framework doesn't. A missing file falls through to `ctx.notFound`.

Apply the shared static rules from core: `mountCacheControl(mount, relativePath)` for
`Cache-Control` (immutable mounts and media-named uploads), `untrustedFileHeaders()` for
`untrusted` mounts, and a precompressed `.br`/`.gz` sibling the request accepts (never for
`untrusted` mounts). An adapter that sends files itself can call
`resolveStaticFile(dir, decodedPath, { acceptEncoding, cacheControl, untrusted, precompressed: true })`,
which returns the file to send and all its headers. For the admin bundle use
`adminFileCacheControl(relativePath)`, and send the SPA shell with `Cache-Control: no-cache`
(`NO_CACHE_CONTROL`). The HTTP contract suite checks all of it.

### `serveAdminSpa(spa)`

Wire the admin SPA **after** all routes, so API routes win. The SPA is scoped to the panel
path (`ctx.panelPath`, default `'/'`): gate the fallback on
`spa.shouldFallback(method, pathname)` and serve prod assets from the panel-path-stripped
path (`spa.assetRelativePath(pathname)`). Paths outside the panel path must fall through
(404), which is what frees `/` for the app's own routes.

- **Production** (`spa.mode === 'production'`): serve `spa.adminDistDir` assets under the
  panel path (using `spa.assetRelativePath(pathname)` to map `/admin/assets/x` →
  `assets/x`), then a catch-all for `spa.shouldFallback(method, pathname)` (GET/HEAD)
  requests sending `spa.getIndexHtml()` with `spa.indexHeaders()` (HTML content type,
  `Cache-Control: no-cache` and the shell's `Content-Security-Policy`).
- **Development**: `const dev = await spa.createDevServer()` returns Vite in middleware
  mode — `dev.middlewares` is a standard connect-style middleware (Express: `app.use(dev.middlewares)`;
  Fastify: via `@fastify/middie`), then a GET/HEAD catch-all sending
  `await dev.renderIndexHtml(originalUrl)`, also with `spa.indexHeaders()`.
  **Gotcha:** when the panel path is non-root, Vite's base middleware **strips the panel
  path from the raw request URL** before your fallback runs. Scope the dev fallback against
  the _original_ pathname (Express `req.originalUrl`, Koa `ctx.originalUrl`, or a snapshot
  taken before Vite runs), not the framework's post-middleware URL.

All panel-specific HTML transformation (the escaped title and favicon, and the settings the
React client boots from, as JSON in `<script type="application/json" id="kratos-settings">`)
happens inside the service — never reimplement it. The shell runs no inline script, so its
`script-src 'self'` policy holds.

### `listen` / `getPort` / `close` / `getNative`

`listen(0)` must work and `getPort()` must return the OS-assigned port (the contract test
suite relies on it). `close()` also closes the SPA dev server if one was created, and only
what the adapter created: an app or server the user passed in stays open.
`getNative()` returns the framework app for user escape hatches.

## Validating with the contract test suite

Core exports the same test suite that the Express adapter and the in-memory reference
adapter run. If your adapter passes it, KratosJs runs on it:

```typescript
// test/contract.test.ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runHttpAdapterContractSuite } from '@maxal_studio/kratosjs/testing';
import { MyAdapter } from '../src';

runHttpAdapterContractSuite({
	name: 'MyAdapter',
	createAdapter: () => new MyAdapter(),
	test: { describe, it, expect, beforeAll, afterAll },
});
```

The suite pins: request field mapping (params/query/body/headers/cookies/ip/protocol),
reply semantics (status/headers/JSON/binary/HTML/redirects), exact cookie serialization
(path scoping, HttpOnly, SameSite, Max-Age), error mapping, route-order precedence, static
mounts, CORS, multi-megabyte JSON bodies, `415` for non-JSON bodies and flat forms on
`body: 'form'` routes, `Cache-Control: no-store` on JSON, the security headers on every
answer, `allowIps`, and production SPA serving (escaped settings JSON, no inline script).
Its auth section runs a real panel (a `MemoryAuthStore` and `memoryUsers`, no database) on
your adapter: the session cookie's flags, sign-in, `/auth/me` and logout, revocation, CSRF on
cookie writes, bearer tokens with abilities, two session guards, and a challenge.

## Packaging conventions

- Name: `kratosjs-<framework>` (scoped or not)
- `peerDependencies`: `@maxal_studio/kratosjs` (the major you support)
- Export the adapter class plus a typed `get<Framework>App(panel)` helper
- Don't make the adapter a Plugin — plugins run _during_ `start()`, while the adapter is
  what `start()` orchestrates. It has its own dedicated `panel.httpAdapter()` slot.
