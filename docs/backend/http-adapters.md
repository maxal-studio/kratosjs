---
title: HTTP Adapters
---

# HTTP Adapters

KratosJs core does not depend on any HTTP framework. Everything HTTP-shaped —
routes, requests, replies, cookies, middleware — is expressed through a small
framework-neutral contract, and an **adapter** translates that contract to a concrete
framework. Express (the default), Fastify, Hapi, and Koa ship as official adapters. Already
have a **NestJS** app? Mount a panel onto it with
[`@maxal_studio/kratosjs-nestjs`](/backend/nestjs). Anything else can be supported by
implementing the same contract.

## How it fits together

```text
┌───────────────────────────────────────────────┐
│ KratosJs core                                 │
│  • route table (fully composed handlers)      │
│  • KratosRequest / KratosReply                │
│  • auth, ORM context, i18n, error handling    │
│  • cookie serialization                       │
│  • AdminSpaService (Vite dev / static prod)   │
└───────────────┬───────────────────────────────┘
                │ KratosHttpAdapter contract
    ┌────────┬──────┴──┬────────┬──────────────┐
    ▼        ▼         ▼        ▼               ▼
 Express   Fastify   Hapi     Koa      InMemoryHttpAdapter
 (default) (official)(official)(official)(testing, in core)
```

The key design decision: **core composes the whole request pipeline itself** (auth →
resource resolution → request context → controller, wrapped in one error boundary) and
hands the adapter one plain handler per route. An adapter never implements middleware
semantics, cookie encoding, or error mapping — those behave identically on every framework.

## Official adapters

Four adapters are maintained in the monorepo. `kratosjs new` lets you pick one with
`--http express|fastify|hapi|koa` (Express is the default). All pass the identical contract
suite, so your custom routes and panel behavior are the same on any of them.

| Package                          | Class            | Escape hatch           |
| -------------------------------- | ---------------- | ---------------------- |
| `@maxal_studio/kratosjs-express` | `ExpressAdapter` | `getExpressApp(panel)` |
| `@maxal_studio/kratosjs-fastify` | `FastifyAdapter` | `getFastifyApp(panel)` |
| `@maxal_studio/kratosjs-hapi`    | `HapiAdapter`    | `getHapiApp(panel)`    |
| `@maxal_studio/kratosjs-koa`     | `KoaAdapter`     | `getKoaApp(panel)`     |

An adapter is required — `start()` throws a descriptive error without one.

### Express

```bash
npm install @maxal_studio/kratosjs-express
```

```typescript
import { Panel } from '@maxal_studio/kratosjs';
import { ExpressAdapter } from '@maxal_studio/kratosjs-express';

const panel = Panel.make('admin').httpAdapter(new ExpressAdapter());
```

Mount onto an existing app with `new ExpressAdapter({ app })`.

### Fastify

```bash
npm install @maxal_studio/kratosjs-fastify
```

```typescript
import { Panel } from '@maxal_studio/kratosjs';
import { FastifyAdapter } from '@maxal_studio/kratosjs-fastify';

const panel = Panel.make('admin').httpAdapter(new FastifyAdapter());
```

Body limits come from `panel.http({ bodyLimit })` and per-route options, like every other
adapter (see [HTTP options](#http-options)); they are applied with Fastify's per-route
`bodyLimit`. The adapter's own `bodyLimit` option is deprecated. Fastify closes the connection after a
`413` so it never reads the rest of an oversized body; a client still sending a large body may
see a connection reset instead of the response.

Mount onto an existing instance with `new FastifyAdapter({ app })`, when your own routes share it. The adapter then looks after the
panel's own routes and files only, not every response of the instance. Give it room for long keys in addresses
yourself, since Fastify answers 414 to a parameter over 100 characters (the adapter's own instance takes 2000):

```typescript
const app = fastify({ routerOptions: { maxParamLength: 2000 } });
```

Fastify answers a malformed address (`/orders/%zz`) and a parameter over that limit before any hook runs, so on your own instance those two
answers have neither the panel's headers nor its `allowIps`. Fastify's `frameworkErrors` option gives them the form you want. The adapter's own
instance does it for you.

### Hapi

```bash
npm install @maxal_studio/kratosjs-hapi
```

```typescript
import { Panel } from '@maxal_studio/kratosjs';
import { HapiAdapter } from '@maxal_studio/kratosjs-hapi';

const panel = Panel.make('admin').httpAdapter(new HapiAdapter());
```

Body limits come from `panel.http({ bodyLimit })` and per-route options (applied as Hapi's
per-route `payload.maxBytes`). The adapter's own `bodyLimit` option is deprecated.

Mount onto an existing server with `new HapiAdapter({ app })`.

### Koa

```bash
npm install @maxal_studio/kratosjs-koa
```

```typescript
import { Panel } from '@maxal_studio/kratosjs';
import { KoaAdapter } from '@maxal_studio/kratosjs-koa';

const panel = Panel.make('admin').httpAdapter(new KoaAdapter());
```

Mount onto an existing app with `new KoaAdapter({ app })`.

### Escape hatch: the native app

```typescript
import { getExpressApp } from '@maxal_studio/kratosjs-express';

const app = getExpressApp(panel); // typed; equivalent to panel.getServer<Express>()
app.get('/raw', (req, res) => res.send('raw express'));
```

The Fastify, Hapi, and Koa packages export the analogous `getFastifyApp(panel)` /
`getHapiApp(panel)` / `getKoaApp(panel)`. Register raw routes **before** `panel.start()` so
they precede the admin SPA catch-all (Fastify and Hapi additionally forbid adding routes
after the server starts; for Koa, bring your own `@koa/router`).

## HTTP options

```typescript
panel.http({
	bodyLimit: '1mb', // default JSON body limit of every route (default '1mb')
	uploadBodyLimit: '50mb', // the panel's media upload routes (default '50mb', base64 JSON)
	cors: false, // default: no CORS headers (admin, Views and the dev server are same-origin)
	trustProxy: 1, // behind one load balancer: req.ip is the client (default: unset)
	allowIps: ['10.0.0.0/8'], // serve only these clients (default: every client; see below)
	securityHeaders: { frameOptions: 'SAMEORIGIN' }, // default: on (see below); false turns them off
	rateLimitStore: redisStore(redis), // where sign-in attempt counts live (default: memory; see below)
	formatError: info => ({ error: info }), // the body of every error answer (see Errors)
	requestIdHeader: 'x-request-id', // trusted incoming request id (default: only with trustProxy)
	accessLog: true, // one log line per request (default false)
	host: '0.0.0.0', // and requestTimeout, headersTimeout, keepAliveTimeout (see Deployment)
});

panel.adminClient(false); // headless / API-only: skip serving the admin SPA

panel.panelPath('/admin'); // serve the admin UI under /admin (default '/'); frees the rest

panel.viewsOnly(); // a public site: views and your routes, no panel API and no admin client
```

`viewsOnly()` serves views, your `panel.route()` routes and plugin routes, plus `/auth/*` when
`auth()` is configured (so pages can sign in). The resource API, the admin client, its
catch-all and the bundled `/assets` are not served. `panel.printRoutes()` lists what the
panel serves, one `METHOD /path (source)` line per route in match order (`GET /hello (app)`);
call it after `start()`, when plugin routes are registered. Static mounts, the admin client
and the not-found handler come after these.

Every official adapter honours these options. A body above the limit gets a JSON `413`
(`{ "message": "Payload too large", "code": "payload_too_large" }`) and is never parsed. Error
answers, request ids, logs, health checks and shutdown are described in
[Errors](/backend/errors) and [Deployment](/backend/deployment).

### Per-route body limits

Give one route a bigger (or smaller) limit with an options object before the handlers:

```typescript
// A JSON import endpoint that takes up to 20mb
panel.route('post', '/imports', adminRoute(panel), { bodyLimit: '20mb' }, async (req, reply) => {
	reply.json({ rows: req.body.rows.length });
});
```

The options object may come anywhere before the handler; `adminRoute(panel)` and other
middleware keep working.

A route that needs a signed-in user (`adminRoute(panel)` or `{ auth: 'required' }`) **and** has its own `bodyLimit` answers `401` to a request that carries
no credentials (no session cookie of a guard it accepts, no `Authorization: Bearer` header) before reading its body:
anonymous clients can't make the server parse large bodies. The panel's media upload routes
work the same way.

### Request bodies: JSON, or forms on opt-in routes

The panel API, `/auth/*` and every `panel.route()` read **JSON only**. Any other body — an
HTML form (`application/x-www-form-urlencoded`), `multipart/form-data`, `text/plain`, or a body
without a `Content-Type` — gets `415 { "code": "unsupported_media_type" }` before it is read,
on every adapter. Requests without a body (GET, an empty POST) are not affected. So a form on
another site can't post to the panel's routes with a body they read. Only `application/json`
counts as JSON (any `charset`): `application/merge-patch+json` and other `+json` types get
`415` too. A body whose `Content-Length` is over the route's limit gets `413` before it is
sent.

A route that takes a plain HTML form (no JavaScript) opts in with `body: 'form'`:

```typescript
panel.route('post', '/newsletter', { body: 'form' }, async (req, reply) => {
	// req.body: { email: 'a@example.com' } — every value a string
	reply.redirect('/thanks');
});
```

The form is parsed flat: every key maps to a string (`a[b]=1` is the key `'a[b]'`, never a
nested object), a repeated key keeps its first value, and `__proto__`, `constructor` and
`prototype` are dropped. The route's `bodyLimit` applies, and the route still takes JSON. With
`panel.auth()` configured, a form route checks the Origin and the CSRF token itself: post the
page's `csrfToken` prop as a hidden `_csrf` field (see [Views](/backend/views)). On a panel
without auth, add `csrfProtection(panel)` to the route. On an app you passed to
the adapter (`new ExpressAdapter({ app })`, NestJS) your app's own routes keep their own body
parsers.

### CORS

CORS is **off** by default: the admin client, Views pages and the Vite dev server are served
from the same origin as the API, so browsers need no CORS headers. Turn it on only for a
client on another origin, with an allow-list:

```typescript
panel.http({ cors: { origin: ['https://app.example.com'], credentials: true } });
```

`origin: true` reflects any origin; combined with `credentials: true` it lets **any**
website make requests with your users' cookies, so the panel warns about it when
`NODE_ENV=production`.

### Writes from other sites (CSRF)

A write (`POST`, `PUT`, `PATCH`, `DELETE`) that a session **cookie** authenticates passes two
checks:

1. **Where it comes from.** The panel reads `Sec-Fetch-Site` (every current browser sends it):
   `same-origin` passes, anything else passes only from an origin in your CORS allow-list.
   Without that header an `Origin` must name this host. A write from another site, or one with
   neither header, is refused with `403 { code: 'cross_site_request' }`.
2. **The session's CSRF token**, in the `X-Kratos-CSRF` header (or a `_csrf` field of a form
   post): `419 { code: 'csrf_mismatch' }` without it. The token comes in the answers of
   `/auth/login`, `/auth/me` and `/auth/csrf`, and in the views' `csrfToken` prop. The admin
   client and the views router send it.

`/auth/login`, `/auth/challenge` and `/auth/logout` follow the same rules (sign-in with the
pre-session token from `/auth/csrf`). Requests with an `Authorization: Bearer` header and reads
are not affected; a script that writes uses an [API token](/authentication/overview#api-tokens),
not the cookie.

A separate front end that writes with the cookie must be in the CORS allow-list with
`credentials: true`, and sends the token like the admin client; one that sends
`Authorization: Bearer` needs neither.

### Security headers

Every response the panel serves (API, admin client, Views, static files, errors, 404s) carries:

| Header                       | Default                                                        |
| ---------------------------- | -------------------------------------------------------------- |
| `X-Content-Type-Options`     | `nosniff`                                                      |
| `X-Frame-Options`            | `DENY`                                                         |
| `Content-Security-Policy`    | `default-src 'none'; frame-ancestors 'none'` (HTML: see below) |
| `Referrer-Policy`            | `same-origin`                                                  |
| `Cross-Origin-Opener-Policy` | `same-origin`                                                  |
| `Strict-Transport-Security`  | `max-age=15552000`, only with `NODE_ENV=production`            |
| `Cache-Control` (JSON only)  | `no-store` (answers and errors), unless the route set its own  |

HTML documents (Views pages, `reply.html()`, a `reply.send()` with a `text/html` type, and the
admin client's shell) get the document policy instead:

```text
default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
img-src 'self' data: blob: <media origins>; media-src (the same); connect-src 'self'; frame-ancestors 'none';
base-uri 'none'; form-action 'self'
```

- `<media origins>` are where your media adapters' files load from (S3: the bucket's URL,
  `endpoint` and `publicUrl`; local storage: an absolute `publicUrl`), so images show.
- `media-src` lists the same places, so videos and audio from your media adapters play.
- The admin shell's `script-src` also has `'unsafe-eval'`: the admin client compiles the
  functions resources send (`visible(record => …)`, column formatters) with `new Function`.
  Views do not get it. What it costs: the policy still blocks injected `<script>` tags,
  inline scripts and scripts from other origins, but a script the page already runs may turn
  a string into code (`eval`, `new Function`, `setTimeout('…')`). An HTML-injection bug in the
  admin client is then easier to turn into script execution. If your resources use no
  functions in the browser, you can take it out with
  `adminCsp: base => base.replace(" 'unsafe-eval'", '')`. Field conditions then use
  [`when`](/forms/overview#conditions-without-code-when) (`.hidden(when.operation('view'))`)
  or a boolean; what still needs `'unsafe-eval'` is a function the admin client runs: a
  field condition (`.hidden(fn)`, `.disabled(fn)`, `.visible(fn)`), a column formatter or
  `.hidden(fn)` on a table column. A function that the policy refuses fails in the browser
  with a CSP error, and its condition counts as absent (the field shows and is enabled; the
  server still refuses to save a field it locks).
- While the Vite dev server serves the admin client or views (any `NODE_ENV` but
  `production`, unset included), `script-src` adds `'unsafe-inline'`, `connect-src` adds
  `ws: wss:` and `worker-src 'self' blob:` is added, for Vite's inline scripts, its HMR
  websocket and its reconnect worker. In production the policy stays strict.
- `form-action 'self'`: forms post to this origin only. OAuth sign-in starts with a link
  (a GET), so it works.

A page that loads scripts, fonts or images from another origin, or calls an API on one, needs
a wider policy. `adminCsp` changes it for every HTML document (views too, despite the name):
it gets the default and returns the policy to send, or `false` for none. `frameOptions:
'SAMEORIGIN'` lets your own site frame the panel (`frame-ancestors` becomes `'self'` in both
policies):

```typescript
panel.http({
	securityHeaders: {
		adminCsp: base => base.replace("img-src 'self'", "img-src 'self' https://cdn.example.com"),
		frameOptions: 'SAMEORIGIN',
		hsts: 'max-age=31536000; includeSubDomains',
		extra: { 'Permissions-Policy': 'camera=()' },
	},
});
panel.http({ securityHeaders: false }); // a proxy or helmet sets them
```

`contentSecurityPolicy` replaces the policy of everything that is not an HTML document, and
`referrerPolicy`, `crossOriginOpenerPolicy` and `frameOptions` take a value or `false`.

One route changes its own answers with the `securityHeaders` route option.
`contentSecurityPolicy` may be a function of the policy the answer would have had (the document
policy for HTML, the API one otherwise):

```typescript
panel.route(
	'get',
	'/embed/:id',
	{
		securityHeaders: {
			frameOptions: 'SAMEORIGIN', // X-Frame-Options and the CSP's frame-ancestors 'self'
			extra: { 'Cross-Origin-Resource-Policy': 'same-site' },
		},
	},
	(req, reply) => reply.view('Embed', { id: req.params.id }),
);
```

Route options change or add headers; they cannot remove one. A header a route sets itself
(`reply.header(...)`) wins, and so do the upload folders' sandbox policies.

On an app you passed to the adapter (`new ExpressAdapter({ app })`, NestJS) they are sent on the
panel's own answers only; your app's own responses keep your policy.

### Rate-limit store

Failed sign-ins are counted (see [Authentication](/authentication/overview#sign-in-attempt-limits)),
and so are sign-in step answers (two-factor codes, see
[Attempt limits](/authentication/extending-login#attempt-limits)) and route rate limits.
The counts live in this process by default. Several instances behind a load balancer must share
them, or each allows the full limit: give the panel a store with `increment`, `get`, `reset` and, optionally, `decrement`
(a sign-in is counted before the password check and a successful one is taken back; without
`decrement` it keeps counting toward its IP's limit until the window ends):

```typescript
import type { Redis } from 'ioredis';
import type { RateLimitStore } from '@maxal_studio/kratosjs';

// Each operation is one Lua script: atomic, and a Redis error throws (the panel then counts
// in memory) instead of reading as a count of 0.
const INCREMENT = `
local count = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
	-- a new window, or a count left without expiry: it must end
	redis.call('PEXPIRE', KEYS[1], ARGV[1])
	ttl = tonumber(ARGV[1])
end
return { count, ttl }`;
const GET = `return { redis.call('GET', KEYS[1]), redis.call('PTTL', KEYS[1]) }`;
// Only above 0: DECR on a missing key would make a count without expiry
const DECREMENT = `
local count = tonumber(redis.call('GET', KEYS[1]))
if count and count > 0 then return redis.call('DECR', KEYS[1]) end
return 0`;

const redisStore = (redis: Redis): RateLimitStore => ({
	async increment(key, windowMs) {
		const [count, ttl] = (await redis.eval(INCREMENT, 1, key, Math.ceil(windowMs))) as [number, number];
		return { count, resetAt: Date.now() + Math.max(ttl, 0) };
	},
	async get(key) {
		const [count, ttl] = (await redis.eval(GET, 1, key)) as [string | null, number];
		return count === null ? null : { count: Number(count), resetAt: Date.now() + Math.max(ttl, 0) };
	},
	async reset(key) {
		await redis.del(key);
	},
	async decrement(key) {
		await redis.eval(DECREMENT, 1, key);
	},
});

panel.http({ rateLimitStore: redisStore(redis) });
```

When the store fails (Redis down, a timeout), the panel logs `Rate-limit store failed` (at
most once a minute) and counts in this process until the store answers again: sign-in,
two-factor and route limits keep working, per instance, instead of every sign-in answering
`500`. Meanwhile each instance counts on its own; once the store answers, what an instance
counted in memory is added to the store's counts until that window ends.
`withMemoryFallback(store, onError)` is that wrapper, for stores you use outside the panel.

Every operation must be atomic in the store: the limits count with `increment`, and the
count it returns decides. Key names start with `login:`, `challenge:`, `rl:` and plugin
prefixes (`2fa-manage:`); give the store its own Redis database or a key prefix (ioredis
`keyPrefix`) if other data shares it.

### Deploying behind a proxy

Behind a load balancer or reverse proxy, the connecting address is the proxy's. Tell the
panel which proxies may set `X-Forwarded-For` and `req.ip` becomes the client's address on
every adapter:

```typescript
panel.http({ trustProxy: 1 }); // exactly one proxy in front (most PaaS / one load balancer)
panel.http({ trustProxy: ['10.0.0.0/8', 'loopback'] }); // proxies by address / CIDR
panel.http({ trustProxy: true }); // every hop (only if no client can reach the app directly)
```

| Value                                                      | `req.ip` is                                                   |
| ---------------------------------------------------------- | ------------------------------------------------------------- |
| unset (default)                                            | the connecting address; `X-Forwarded-For` is ignored          |
| `n` (a number)                                             | the address `n` hops before the socket                        |
| addresses, CIDRs, `loopback` / `linklocal` / `uniquelocal` | the first address (right to left) that is not a trusted proxy |
| `true`                                                     | the left-most `X-Forwarded-For` address                       |

The header is read right to left, so a client cannot choose its address by sending its own
`X-Forwarded-For`. `req.protocol` and `req.host` follow the same rule: `X-Forwarded-Proto` and
`X-Forwarded-Host` are used only when the connecting address is a trusted proxy. Without
`trustProxy` they are ignored (in 3.x they were always honoured, so any client could claim
`https` or another host). Use `req.ip` for rate limits and audit logs. The Express adapter also
sets Express's `trust proxy` (on an app it created), so raw Express handlers agree; on the
other frameworks the native request's own `ip` follows that framework's settings.

### Serving only some clients: `allowIps`

```typescript
panel.http({ allowIps: ['10.0.0.0/8', '203.0.113.7', 'loopback'] });
```

Addresses, CIDRs and the keywords `loopback`, `linklocal` and `uniquelocal`, as an array or a
comma-separated string; an invalid entry throws at `http()`. A client outside the list gets
`403 { "code": "ip_not_allowed" }` on every answer: routes, `/auth/*`, Views, static files, the
admin client, CORS preflights and 404s, on every adapter. On an app you passed to the adapter
only the panel's own answers are checked.

The client is the connecting address, or the one `trustProxy` resolves from
`X-Forwarded-For` (IPv4-mapped IPv6 addresses such as `::ffff:10.0.0.5` count as their IPv4
address). `panel.http()` refuses `allowIps` with `trustProxy: true` or a `/0` range
(`'0.0.0.0/0'`), which would let a client pick its own address: behind a proxy set a hop
count (`trustProxy: 1`) or the proxies' addresses, and make sure clients can reach the app
only through that proxy (with a hop count, a client that connects directly names its own
address). On an app you passed to the adapter, the address is the connecting one resolved
with the panel's `trustProxy`, not your framework's `trust proxy` setting. A VPN, or the proxy's own allow-list, is the stronger fence; `allowIps` is a
second line behind it.

### Static files: caching and precompression

Every adapter serves static files with the same caching rules:

| File                                                                   | `Cache-Control`                       |
| ---------------------------------------------------------------------- | ------------------------------------- |
| admin client assets named by content hash (`assets/index-B1c2D3e4.js`) | `public, max-age=31536000, immutable` |
| the admin client's HTML (the SPA shell, `index.html`)                  | `no-cache`                            |
| views client assets, `panel.useStatic(path, dir, { immutable: true })` | `public, max-age=31536000, immutable` |
| uploads named by a media adapter (`photo-<32 hex>.png`)                | `public, max-age=31536000, immutable` |
| other files                                                            | the framework's default               |

A new build changes the hashed names and the shell (never cached) names the new ones, so
browsers fetch only what changed. An upload's name is new for every upload, so its content
never changes under one name.

When a file has a precompressed sibling (`app.js.br`, `app.js.gz`) and the request accepts
that encoding, the sibling is sent with `Content-Encoding` and `Vary: Accept-Encoding` (Brotli
first). Have your build emit them (for example `vite-plugin-compression`) to save the
compression work and bytes. Upload folders always send files as stored.

### Unknown paths: `panel.notFound()`

A request that no route, static file or admin SPA path answers gets a JSON
`404 { "message": "Cannot GET /x" }` on every adapter. Render your own page instead:

```typescript
panel.notFound((req, reply) => reply.view('errors/NotFound', { path: req.path }));
```

The handler runs like a `panel.route()` handler (request context, `req.publicMetadata`, a
view-capable reply) with the status preset to `404` (`reply.view()` defaults to it too).
Paths under the API base path keep the JSON 404. On an app you passed to the adapter
(`new ExpressAdapter({ app })`) it is installed after the panel's routes; on NestJS it is
ignored (Nest answers unknown paths).

When `panelPath` is non-root, the SPA fallback and its assets are scoped to that path — any
adapter serves the panel only under it, and every other path falls through (404 / your own
routes). No client/Vite config is needed: the server drives the Vite base from `panelPath`.
See [Backend Setup → Admin panel path](/backend-setup#admin-panel-path).

## Framework-neutral handlers

Custom routes and panel middleware use the neutral types — they run unchanged on any
adapter:

```typescript
import type { KratosRequest, KratosReply, KratosMiddleware } from '@maxal_studio/kratosjs';
import { adminRoute } from '@maxal_studio/kratosjs';

// `panel.route()` registers a bare, public, top-level route.
panel.route('get', '/hello/:name', (req: KratosRequest, reply: KratosReply) => {
	reply.json({ hello: req.params.name, locale: req.header('accept-language') });
});

// For an authenticated API endpoint under the panel base path, add `adminRoute(panel)`
// (this is what the deprecated `panel.registerRoute()` did automatically):
panel.route('post', '/reindex', adminRoute(panel), (req, reply) => reply.json({ ok: true }));

const audit: KratosMiddleware = async (req, _reply, next) => {
	req.log.info('audit', { method: req.method, path: req.path, ip: req.ip });
	await next();
};
panel.use(audit); // every request; { scope: 'panel' } or { scope: 'routes' } for one side

// After every response (the response is already sent): metrics, audit trails, …
panel.onResponse((req, reply, { statusCode, durationMs, error }) => {
	metrics.observe(req.path, statusCode, durationMs);
});
```

`panel.use()` middleware runs after the ORM and locale context are set up and before auth.
Scopes: `'all'` (default), `'panel'` (the panel's own API) and `'routes'` (`panel.route()`
routes, plugins' included). `panel.middleware([...])` still sets panel-scope middleware.

`panel.use(mw, { after: 'auth' })` (5.1) runs it after the auth step instead, so it sees
`req.auth`: the user, and the session with its `confirmations`. Use it to guard by session
state. It does not run when auth already refused the request (401); on a route without auth
`req.auth` is unset. On `panel.route()` routes it runs right after the route's auth, before
its `freshAuth`, per-user limits and schema validation.

```typescript
panel.use(
	async (req, reply, next) => {
		if (req.path.startsWith('/admin/api/billing') && !req.auth?.session?.confirmations?.totp) {
			return reply.status(403).json({ message: 'Confirm with your authenticator', code: 'totp_required' });
		}
		await next();
	},
	{ after: 'auth', scope: 'panel' },
);
```

| `KratosRequest`                        | `KratosReply`                                  |
| -------------------------------------- | ---------------------------------------------- |
| `method`, `path`, `url`                | `status(code)` (chainable)                     |
| `params`, `query`, `body`              | `header(name, value)` (chainable)              |
| `headers`, `header(name)`, `cookies`   | `cookie(...)` / `clearCookie(...)` (chainable) |
| `protocol`, `host`, `ip`               | `json(payload)`                                |
| `id` (request id), `log` (its logger)  | `send(string \| Buffer)`, `html(body)`         |
| `authUser`, `panelResource`, `panel`   | `redirect(url)`, `redirectTo(path, data)`      |
| media helpers (`resolveMediaUrl`, ...) | `statusCode`, `getHeader(name)`                |
| `raw` — the native request             | `sent`, `raw` — the native response            |

Route paths use literal segments and `:name` parameters only. `panel.route()` refuses `*`,
`?`, `(…)`, `{…}` and `+`: each framework reads them differently, so a path would match other
URLs (and get other body limits) depending on the adapter. For "anything else under a prefix"
answers, use [`panel.notFound()`](#unknown-paths-panel-notfound).

## Testing without a framework

Core ships a reference adapter built on bare `node:http`, plus the contract test suite —
useful for integration tests that shouldn't depend on Express:

```typescript
import { InMemoryHttpAdapter } from '@maxal_studio/kratosjs/testing';

const adapter = new InMemoryHttpAdapter();
panel.httpAdapter(adapter).adminClient(false);
await panel.start(0); // ephemeral port
const url = `http://127.0.0.1:${adapter.getPort()}`;
```

It listens on `127.0.0.1` only (5.0), unless `panel.http({ host })` names another address: a
test server reached from another container or host needs `panel.http({ host: '0.0.0.0' })`. It
is for tests: serve real traffic with one of the adapters above, which keep their framework's
default (every address).

To sign in and call the API from tests, use `createTestClient(panel)`; see [Testing](/backend/testing).

## Next steps

- [API Routes](/backend/api-routes) — schemas, typed handlers, rate limits, OpenAPI
- [Errors](/backend/errors) — the error shape, codes and `formatError`
- [Deployment](/backend/deployment) — health checks, shutdown, logs, request ids, timeouts
- [NestJS Integration](/backend/nestjs) — mount a panel onto an existing NestJS app
- [Writing an Adapter](/backend/writing-an-adapter) — implement the contract for another framework
- [Backend Setup](/backend-setup) — the day-to-day server configuration
