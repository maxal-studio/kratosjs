---
title: Migrating to v4
---

# Migrating from v3 to v4

v4 is a **hardening release**. It closes security gaps found while running KratosJs in
production (path traversal in local media, predictable file names, permissive CORS, a 50mb
body limit on every route) and makes the HTTP options behave the same on every adapter.
A few defaults change, so read the checklist below before you upgrade.

## 1. Bump the packages

Every `@maxal_studio/kratosjs*` package moves to `4.0.0` in lockstep (core, the HTTP
adapters, `-react`, the CLI, the skill). Official plugins move to `4.0.0` too.

```bash
npm install @maxal_studio/kratosjs@^4 @maxal_studio/kratosjs-express@^4 @maxal_studio/kratosjs-react@^4
```

## 2. Checklist

| You…                                                                       | Do this                                                                           |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| call the API from **another origin** (separate SPA, mobile web view)       | add `panel.http({ cors: { origin: [...], credentials: true } })`                  |
| accept JSON bodies **over 1mb** on your own routes                         | add `{ bodyLimit: '10mb' }` to those routes, or raise `panel.http({ bodyLimit })` |
| set `new FastifyAdapter({ bodyLimit })` / `new HapiAdapter({ bodyLimit })` | move it to `panel.http({ bodyLimit })` (the adapter option is deprecated)         |
| call `POST …/media/delete` **yourself**                                    | send the `receipt` from the upload answer, or register a delete hook              |
| serve uploads and rely on HTML/SVG rendering inline                        | nothing to do for images; HTML/XML now download (by design)                       |
| depend on the raw message of unexpected 500 errors                         | read the server log; set `NODE_ENV=development` to see messages locally           |

## 3. CORS is off by default

v3 reflected **any** origin with credentials (`{ origin: true, credentials: true }`), so any
website could make authenticated requests with your users' cookies. v4 sends **no CORS
headers** unless you configure them. The admin client, Views pages and the Vite dev server are
same-origin, so most apps need nothing.

```typescript
// A client on another origin
panel.http({ cors: { origin: ['https://app.example.com'], credentials: true } });
```

`origin: true` still works; with `credentials: true` the panel warns in production.

## 4. Body limits: 1mb by default, per route when needed

v3 accepted 50mb JSON bodies on **every** route (on Fastify and Hapi the panel option was
ignored altogether). v4:

- `panel.http({ bodyLimit })` — default `'1mb'`, honoured by every adapter;
- `panel.http({ uploadBodyLimit })` — default `'50mb'`, the panel's media upload routes;
- `panel.route(method, path, { bodyLimit: '10mb' }, handler)` — one route;
- a bigger body answers a JSON `413` (`{ "message": "Payload too large" }`).

`new FastifyAdapter({ bodyLimit })` and `new HapiAdapter({ bodyLimit })` still work (they
replace the panel default) but log a deprecation warning.

## 5. Media: contained paths, random names, receipts, private files

- **Path containment.** Local media refuses keys and upload paths outside `uploadPath`
  (`..`, absolute paths, backslashes) with a `400`. S3 deletes refuse the same keys.
- **Random names.** Stored names are `<clean-base>-<32 hex>.<ext>` (128 random bits) on every
  adapter, instead of a timestamp and 8 random characters. Existing files keep their keys.
- **Upload receipts.** Upload answers now carry `bucket` and a signed `receipt`. Deleting
  through `POST …/media/delete` needs that receipt (sent by the admin client automatically)
  unless you registered `registerMediaDeleteAccessCheckHook`, which now **decides alone** and
  sees `ctx.receiptValid`. In v3 any signed-in user could delete any key.
- **Untrusted uploads.** Upload folders are served with `nosniff`; SVGs get a sandbox CSP;
  HTML, XML, JavaScript and other active types download instead of rendering.
- **Private local files.** `visibility: 'private'` is now honoured by `LocalMediaAdapter`:
  files go to `privateUploadPath` (default `<uploadPath>-private`) and are served through a
  short-lived signed link. In v3 they landed in the public folder.

### Uploading from your own code

If you copied `MediaController` or called `adapter.upload()` yourself, switch to
`req.uploadMedia(file, options)` (for the signed-in user) or `panel.uploadMedia(file, options)`
(jobs, seeders). They return `{ key, url, bucket, receipt }` and run your media hooks. See
[Uploading from your own routes](/media/overview#uploading-from-your-own-routes).

## 6. Errors

- Unexpected errors answer `500 { "message": "Internal server error" }`; the error is logged.
  With `NODE_ENV=development` the original message is returned, as before.
- New typed errors: `HttpError`, `BadRequestError`, `UnauthorizedError`, `ForbiddenError`,
  `NotFoundError`, `ConflictError`, `PayloadTooLargeError`. Throw them from hooks and routes
  to answer that status with your message.

## 7. Dependencies

- `@maxal_studio/kratosjs-fastify` uses `@fastify/static` 11 and `fastify` ≥ 5.12.9.
- The framework's release checks run `npm audit --omit=dev`. Run it in your app after
  upgrading too.
