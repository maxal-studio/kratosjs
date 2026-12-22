# Testing

Integration tests start the real panel on a free port and call it over HTTP, the way the admin
client does. `@maxal_studio/kratosjs/testing` has what they need.

## A test panel

Build the panel the way your app does, with three changes:

```typescript
import { createTestClient, InMemoryHttpAdapter } from '@maxal_studio/kratosjs/testing';

const panel = createPanel() // your app's panel factory
	.httpAdapter(new InMemoryHttpAdapter()) // or your real adapter
	.adminClient(false) // don't serve or build the React admin
	.views(false) // don't start Vite for views pages
	.logger(false); // keep the test output clean (optional)

await panel.start(0); // port 0: the system picks a free port
// ...
await panel.stop({ closeDatabase: true });
```

- `start(0)` listens on a free port; `panel.getHttpAdapter()?.getPort()` tells which.
- Use a throw-away database (SQLite `:memory:`, or a test schema) with
  `{ migrate: false, updateSchema: true }`, or run your migrations.
- `InMemoryHttpAdapter` is a framework-free adapter built on `node:http`; use your app's own
  adapter instead when the test covers framework middleware. It listens on `127.0.0.1` unless
  `panel.http({ host })` says otherwise (5.0; it used every address, and on macOS another test
  server on `127.0.0.1` and the same port could answer its requests). With your own adapter,
  set `panel.http({ host: '127.0.0.1' })` in tests for the same reason.

## Signing in and calling the API

`createTestClient(panel)` keeps the session cookie like a browser (its `Secure` and `__Host-`
cookies too, over http), sends JSON, sets `Origin` to the server and sends the session's CSRF
token on writes, so cookie-authenticated writes pass the
[CSRF checks](/backend/http-adapters#writes-from-other-sites-csrf). Paths are relative to the
panel's API base path:

```typescript
const client = createTestClient(panel);

await client.login({ email: 'admin@example.com', password: 'secret' }); // provider: 'password' by default
const created = await client.post('/products', { name: 'Desk', price: 120 });
expect(created.status).toBe(201);
expect(created.body).toMatchObject({ data: { name: 'Desk' } });

const list = await client.post('/products/list', { page: 1, perPage: 20 });
expect(list.body.data).toHaveLength(1);

// Your own routes: a server-relative path
const health = await client.get('/healthz', { root: true });
```

| Member                                       | Does                                                                     |
| -------------------------------------------- | ------------------------------------------------------------------------ |
| `login(credentials)`                         | `POST <basePath>/auth/login` (CSRF token first); throws when it fails    |
| `actingAs({ id }, { guard? })`               | signed in as that user without a password or challenges                  |
| `withToken(token)`                           | a client that sends `Authorization: Bearer` (no cookies, no CSRF token)  |
| `csrfToken()`                                | the CSRF token it sends; `{ csrf: false }` on a request leaves it out    |
| `get / post / put / patch / delete(path, …)` | a request; answers `{ status, headers, body, raw }` (`body` parsed JSON) |
| `request(method, path, body?, options?)`     | any method                                                               |
| `{ root: true }`, `{ query }`, `{ headers }` | a path outside the base path, query values, extra headers                |
| `cookie(name)`, `logout()`                   | read the jar, forget the session                                         |
| `baseUrl`, `apiUrl`                          | the server's origin, and the origin + base path                          |

A two-step sign-in (2FA) answers with a challenge instead of a session (`session.challenge`):
post the code to `/auth/challenge` with `client.post` and the session cookie is stored from
that answer. The client keeps the pending sign-in's CSRF token for `/auth/challenge`, so other
calls in between (`GET /auth/me`, which answers `401` with a sign-in token) don't make the
answer fail with `419` (5.0).

```typescript
// Skip the sign-in form: a session row is created for the user directly
await client.actingAs({ id: 1 });

// An API token for a route with { guard: 'api', abilities: ['scores:write'] }
const token = await panel.auth().tokens.create({
	guard: 'api',
	user: { id: 1 },
	name: 'test',
	abilities: ['scores:write'],
	expiresIn: '1d',
});
const res = await client.withToken(token.plainText).post('/api/scores', { points: 3 }, { root: true });
```

## Tests without a database

For a test of your routes or a plugin that needs no entities, keep users in memory and the
sessions in a memory store (both from the testing subpath; `start()` accepts the memory store
only when `NODE_ENV` is `development` or `test`, which vitest sets):

```typescript
import { Panel } from '@maxal_studio/kratosjs';
import { createTestClient, InMemoryHttpAdapter, memoryUsers, MemoryAuthStore } from '@maxal_studio/kratosjs/testing';

const panel = Panel.make('test')
	.httpAdapter(new InMemoryHttpAdapter())
	.adminClient(false)
	.views(false)
	.auth({
		secret: 'test-only-secret-of-at-least-32-characters',
		store: new MemoryAuthStore(),
		users: { default: memoryUsers([{ id: 1, email: 'ada@example.com', password: 'secret' }]) },
	});
panel.route('get', '/hello', { auth: 'required' }, (req, reply) => reply.json({ hi: req.authUser!.email }));
await panel.start(0);

const client = createTestClient(panel);
await client.login({ email: 'ada@example.com', password: 'secret' });
```

`memoryUsers` hashes with the cheapest bcrypt cost, so tests stay fast.

## What the answers look like

- A record: `POST /:slug` (201) and `POST /:slug/update/:id` answer
  `{ data: record, message, metadata }`; `GET /:slug/:id` answers `{ data: record, metadata }`.
- A list: `POST /:slug/list` answers `{ data: rows, pagination }`; table widgets come from
  `POST /:slug/widgets`.
- An error: `{ message, code, requestId, details? }`. The request id differs on every request,
  so compare with `toMatchObject`, not `toEqual`. See [Errors](/backend/errors).

## Unit-testing resources and hooks

Form, table and hook code are plain functions of their input: call `Resource.form()` /
`table()` and check the schema, or run a hook with a `HookContext` you build. For anything that
reads the request context (`getRequestContext()`, `ctx.user`), go through the HTTP client above
instead of faking the context.

## Next steps

- [Security](/backend/security): what to check before going live
- [Deployment](/backend/deployment): proxy, health checks, shutdown, logs
