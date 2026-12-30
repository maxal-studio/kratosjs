# Errors

Every error answer KratosJs sends has the same shape, on every HTTP adapter: the panel's
resource and auth routes, errors thrown in your `panel.route()` handlers and hooks, unknown
paths, bodies that are too large or not valid JSON, and large-body routes asked without
credentials.

```json
{ "message": "Order is locked", "code": "order_locked", "details": { "orderId": 42 } }
```

| Field                                   | When                                                                        |
| --------------------------------------- | --------------------------------------------------------------------------- |
| `message`                               | always: text for people (a generic one for unexpected errors in production) |
| `code`                                  | always: a stable, machine-readable code (see below)                         |
| `details`                               | when the error has some (`new HttpError(…, { details })`)                   |
| `field`, `rule`, `messageKey`, `params` | validation errors (`code: 'validation_failed'`)                             |
| `requestId`                             | the request's id (see [Request ids](./deployment#request-ids))              |
| `error`                                 | auth routes only: a copy of `message` (their 3.x field, removed in 5.0)     |

## Throwing errors

Throw an `HttpError` (or a subclass) anywhere a request runs — a route handler, a resource
hook, an action, a plugin — and the panel answers with its status, code and headers:

```typescript
import { ConflictError, HttpError, TooManyRequestsError } from '@maxal_studio/kratosjs';

throw new ConflictError('Order is locked', { code: 'order_locked', details: { orderId: 42 } });
throw new TooManyRequestsError('Slow down', { retryAfter: 30 }); // Retry-After: 30
throw new HttpError(402, 'Upgrade your plan', { code: 'plan_required', headers: { 'X-Plan': 'pro' } });
```

| Thrown                                       | Status | Default `code`           |
| -------------------------------------------- | ------ | ------------------------ |
| `ValidationError` (from the validator)       | 400    | `validation_failed`      |
| `BadRequestError`                            | 400    | `bad_request`            |
| `UnauthorizedError`                          | 401    | `unauthorized`           |
| `ForbiddenError`                             | 403    | `forbidden`              |
| `NotFoundError`                              | 404    | `not_found`              |
| `ConflictError`                              | 409    | `conflict`               |
| `PayloadTooLargeError`                       | 413    | `payload_too_large`      |
| `TooManyRequestsError` (`{ retryAfter }`)    | 429    | `too_many_requests`      |
| `ServiceUnavailableError` (`{ retryAfter }`) | 503    | `service_unavailable`    |
| `new HttpError(status, message, options)`    | any    | the status's name        |
| anything else (`Error`, a driver error, …)   | 500    | `internal_error`, logged |

A `code` you pass wins over the default. The status is never guessed from a message: a plain
`Error('… not found')` is a 500. Unexpected errors are logged and answered with
`Internal server error`; with `NODE_ENV=development` the original message is sent instead.

Errors the framework raises itself use these codes:

| Code                  | Status | Raised by                                                |
| --------------------- | ------ | -------------------------------------------------------- |
| `not_found`           | 404    | a path no route, static file or admin page matches       |
| `resource_not_found`  | 404    | `/:resource/…` with an unknown resource                  |
| `validation_failed`   | 400    | a value a rule refuses, or one its column can't hold     |
| `record_in_use`       | 409    | deleting a record that others still point to             |
| `payload_too_large`   | 413    | a body over the route's limit                            |
| `invalid_json`        | 400    | a body that is not valid JSON                            |
| `bad_address`         | 400    | an address with a `%` that starts no character           |
| `address_too_long`    | 414    | Fastify: a part of the address over 2000 characters      |
| `missing_credentials` | 401    | a large-body route asked without a token or cookie       |
| `invalid_token`       | 401    | an expired or forged token                               |
| `cross_site_request`  | 403    | a cookie-authenticated write from another site           |
| `too_many_attempts`   | 429    | sign-in or two-factor attempts over the limit (wait)     |
| `challenge_locked`    | 429    | too many wrong answers on one sign-in step (sign in)     |
| `challenge_expired`   | 401    | an expired or unknown sign-in step token                 |
| `auth_not_configured` | 401    | `{ auth: 'required' }` on a panel without `panel.auth()` |

### Values the database refuses

After the rules have passed, each value is made what its column holds: `""` in a number, date or relation becomes `null` (or the
column's default when a record is created), and `"7"` becomes a number. What can't be made to fit answers `400 validation_failed` with
the `field`: text in a number, a date that does not exist, a value already taken in a unique column, a related record that is gone. This holds for
the rows of a `Repeater` too. The driver's own message is never sent.

A database error in your own hook or handler that is not about the record being saved stays a `500`, and is logged.

## Your own error shape

Give `panel.http({ formatError })` a function to answer in your API's own format. It gets
everything known about the error and returns the body; the status and headers stay the
error's:

```typescript
panel.http({
	formatError: (error, req) => ({
		error: { code: error.code, message: error.message, details: error.details },
		requestId: error.requestId,
	}),
});
```

| `error` field                           | Content                                                        |
| --------------------------------------- | -------------------------------------------------------------- |
| `status`                                | the HTTP status                                                |
| `message`, `code`                       | as in the default body                                         |
| `details`, `headers`                    | from the `HttpError`                                           |
| `field`, `rule`, `messageKey`, `params` | validation errors                                              |
| `requestId`                             | the request's id, if any                                       |
| `unexpected`                            | `true` for a 500 the framework did not expect (already logged) |
| `error`                                 | the original error: never send it as is                        |

The admin client reads `message` (and `code`): keep both if the admin panel uses the same
API. A formatter that throws, or returns a body that cannot be sent as JSON (the request or
the original error, which are circular), is logged and the default body is sent.

The panel's own API answers refusals this way too: a missing record, a refused operation, an
unknown action or page all come with a `code` and go through `formatError`.

In your own code, answer an error the same way with `sendError(reply, error)` or build the
answer with `panel.errorResponse(error, req)` (`{ status, headers, body }`). With `req`, the
answer carries the request id in the body (`requestId`) and the `X-Request-Id` header; the
errors adapters answer before a route runs (body too large, invalid JSON, missing
credentials) do too.
