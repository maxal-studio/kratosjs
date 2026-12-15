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
  adapter instead when the test covers framework middleware.

## Signing in and calling the API

`createTestClient(panel)` keeps the auth cookies like a browser, sends JSON, and sets `Origin`
to the server, so cookie-authenticated writes pass the [cross-site check](/backend/http-adapters#writes-from-other-sites-csrf).
Paths are relative to the panel's API base path:

```typescript
const client = createTestClient(panel);

await client.login({ email: 'admin@example.com', password: 'secret' }); // provider: 'email' by default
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
| `login(credentials)`                         | `POST <basePath>/auth/login`; throws with the status when it fails       |
| `get / post / put / patch / delete(path, …)` | a request; answers `{ status, headers, body, raw }` (`body` parsed JSON) |
| `request(method, path, body?, options?)`     | any method                                                               |
| `{ root: true }`, `{ query }`, `{ headers }` | a path outside the base path, query values, extra headers                |
| `cookie(name)`, `logout()`                   | read the jar, forget the session                                         |
| `baseUrl`, `apiUrl`                          | the server's origin, and the origin + base path                          |

A two-step sign-in (2FA) answers `200` with a challenge instead of the cookies: post the code to
`/auth/challenge` with `client.post` and the session cookies are stored from that answer.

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
