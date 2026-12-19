# API Routes

`panel.route()` serves your own API next to the admin panel, on every HTTP adapter. Route
options add what an API needs: input validation with typed handlers, checked responses,
rate limits and an OpenAPI document.

```typescript
import { z } from 'zod';

const Order = z.object({ id: z.uuid(), total: z.number().int() });

panel.route(
	'post',
	'/v1/orders',
	{
		auth: 'required',
		rateLimit: { limit: 30, windowSeconds: 60, by: 'user' },
		schema: {
			body: z.object({ items: z.array(z.object({ sku: z.string(), qty: z.number().int().positive() })).min(1) }),
			response: { 201: Order },
		},
		openapi: { operationId: 'createOrder', tags: ['orders'], summary: 'Place an order' },
	},
	async (req, reply) => {
		const order = await orders.place(req.authUser!.id, req.body.items); // req.body is typed
		reply.status(201).json(order); // only Order's fields are sent
	},
);
```

Routes are public until you add `auth` (see [Views → Routes](/backend/views)). Paths use
literal segments and `:name` parameters.

## Schemas

`schema` takes any [Standard Schema](https://standardschema.dev) library: zod (3.24+ and 4),
valibot, arktype, effect schema. KratosJs does not depend on one.

| Key        | What happens                                                                                   |
| ---------- | ---------------------------------------------------------------------------------------------- |
| `params`   | the path parameters are validated; `req.params` becomes the parsed value                       |
| `query`    | the query string is validated; `req.query` becomes the parsed value (defaults, coercion)       |
| `body`     | the JSON body is validated; `req.body` becomes the parsed value (unknown keys stripped by zod) |
| `response` | `{ [status]: schema \| null }`: the success answers. `null` means no body (`204`)              |

The handler's `req.params`, `req.query` and `req.body` are typed from the schemas. Path and
query values arrive as strings: use `z.coerce.number()` for numbers.

Invalid input never reaches the handler. The answer lists every issue:

```json
{
	"message": "The request is not valid",
	"code": "validation_failed",
	"details": { "issues": [{ "in": "body", "path": "items.0.qty", "message": "Too small: expected number to be >0" }] }
}
```

### Checked responses

With `response`, a 2xx `reply.json()` answer is validated against the schema for its status
and only the parsed value is sent, so fields the schema doesn't declare (a password hash, an
internal flag) never leave. A body that doesn't match, or a 2xx status the route doesn't
declare, is logged and answered with a `500 internal_error`: the client never receives what the
contract doesn't promise. Error answers (thrown errors, 4xx) are not checked.

## Rate limits

```typescript
panel.route('post', '/v1/auth/login', { rateLimit: { limit: 5, windowSeconds: 60 } }, handler);

panel.route(
	'post',
	'/v1/reports',
	{
		auth: 'required',
		rateLimit: [
			{ limit: 10, windowSeconds: 60, by: 'user' },
			{ limit: 1000, windowSeconds: 86_400, by: req => req.header('x-tenant-id'), name: 'reports-per-tenant' },
		],
	},
	handler,
);
```

| Option          | Meaning                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------ |
| `limit`         | requests allowed per window                                                                |
| `windowSeconds` | window length                                                                              |
| `by`            | `'ip'` (default), `'user'` (the signed-in user; the IP when signed out), or `(req) => key` |
| `name`          | the counter's name (default: the route); rules with one name share counts across routes    |

IP limits run before auth, user and function limits after it. Every answer gets
`RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset`; past the limit the answer is
`429 too_many_requests` with `Retry-After`. Counts live in `panel.http({ rateLimitStore })`:
memory by default, a shared store (Redis) with several instances. If the store fails, the
panel logs it and counts in this process until the store answers again, so a Redis outage
neither locks everyone out nor turns the limits off.

Set `trustProxy` behind a load balancer, or every client shares the balancer's IP.

The same limit as middleware, for many routes or inside a chain, and as a function for keys
known only in the handler:

```typescript
import { hitRateLimit, rateLimit } from '@maxal_studio/kratosjs';

panel.use(rateLimit({ name: 'api', limit: 600, windowSeconds: 60 }), { scope: 'routes' });

// e.g. per e-mail address, after reading the body
await hitRateLimit(req, reply, { name: 'login-email', limit: 5, windowSeconds: 900 }, req.body.email);
```

## OpenAPI

```typescript
panel.openapi({
	info: { title: 'Shop API', version: '1.0.0' },
	servers: [{ url: 'https://api.example.com' }],
});
```

The document is served at `/openapi.json` (`path` changes it; `false` serves nothing) and lists
every route with a `schema` or an `openapi` option:

- path and query parameters, the request body and the responses come from the schemas;
- with an `operationId`, bodies become named components (`CreateOrderRequest`,
  `CreateOrderResponse`); schemas named with zod's `.meta({ id: 'Money' })` become shared ones;
- `auth: 'required'` adds `security: [{ bearerAuth: [] }]` and a `401`; a schema adds `400`, a
  rate limit `429`; every route gets a `default` error answer (`components.schemas.Error`);
- `openapi: { operationId, summary, description, tags, deprecated, security, errors, hidden }`
  completes the route.

| Option            | Default                       | Meaning                                                            |
| ----------------- | ----------------------------- | ------------------------------------------------------------------ |
| `version`         | `'3.1'`                       | `'3.0'` for client generators that need OpenAPI 3.0                |
| `include`         | routes with schema or openapi | `(route) => boolean`                                               |
| `toJSONSchema`    | the schema's own converter    | `(schema, 'input' \| 'output') => jsonSchema`, for other libraries |
| `errorSchema`     | the default error body        | your error body, with `panel.http({ formatError })`                |
| `securitySchemes` | `bearerAuth` when needed      | more schemes (an API key, OAuth)                                   |

The document is built from the schemas with Standard JSON Schema (zod 4.2+). For a library
without it, pass `toJSONSchema`. Write it to a file in a build script (for a client generator or
a contract check) with `panel.openApiDocument()` after registering the routes.
