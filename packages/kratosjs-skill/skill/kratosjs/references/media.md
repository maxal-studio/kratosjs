# Media

Uploaded files are handled by **media adapters** registered on the panel. A `FileUpload` form field stores a media JSON object (`{ key, bucket }`, plus `variants` for images) on the entity; the URL is computed when the record is read (`panel.resolveMediaUrl`), never stored. Adapters serve the bytes.

## Local storage

```ts
import { LocalMediaAdapter } from '@maxal_studio/kratosjs';
import path from 'path';

.mediaAdapters([
	new LocalMediaAdapter({
		name: 'local-uploads',
		uploadPath: path.join(process.cwd(), 'uploads'), // files live here on disk
		publicUrl: `http://localhost:${PORT}/uploads`,    // served at this URL
		createDirectories: true,
		isDefault: true,
	}),
])
```

Files are written under `uploadPath` and served from `publicUrl`. A stored media object's `url` = `publicUrl + '/' + key`. **The stored `key` is the source of truth** — if you seed images, copy the files under `uploadPath/<key>` or they won't resolve.

Security (v4):

- Keys and upload paths that would leave `uploadPath` (`..`, absolute, backslash) are refused with a 400.
- Stored names are `<clean-base>-<32 hex>.<ext>` (128 random bits) — never predictable.
- The upload folder is served as **untrusted**: `nosniff`, a sandbox CSP for SVG, HTML/XML/JS as sandboxed downloads. Use `panel.useStatic(path, dir, { untrusted: true })` for your own upload folders. Uploads named by the adapter (`-<32 hex>` suffix) are served `Cache-Control: public, max-age=31536000, immutable`.
- `visibility: 'private'` (`FileUpload.make('x').visibility('private')` or adapter `defaultVisibility: 'private'`) stores the file in `privateUploadPath` (default `<uploadPath>-private`), key prefixed `~private/`, URL = short-lived signed link `{basePath}/media/file/<bucket>/<token>?expires=&signature=` (`signedUrlExpiration`, default 3600 s). The panel re-signs on every read. The signing key derives from the app secret (`auth({ secret })`; a random per-process key when the panel has no auth): with several instances and no shared secret, set `signingSecret` (≥16 chars) on the adapter so every instance accepts the others' links. **Don't use `private` for images embedded in rich text**: the HTML stores the URL, which expires; keep those public.

## S3

Install the AWS SDK in the app first: `npm install @aws-sdk/client-s3 @aws-sdk/s3-request-presigner` (optional peers since 5.0; KratosJs loads them on the adapter's first use, and that use fails naming them when they are missing).

```ts
import { S3MediaAdapter } from '@maxal_studio/kratosjs';

new S3MediaAdapter({
	name: 's3',
	bucket: process.env.S3_BUCKET!,
	region: process.env.S3_REGION!,
	accessKeyId: process.env.S3_ACCESS_KEY_ID!,
	secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,
	// publicUrl / endpoint as needed
	isDefault: true,
});
```

Signed URLs (private files) are reused for half their lifetime (`signedUrlCacheSize`, default 1000; `0` = sign every time). For other S3 operations, `const client = await adapter.getClient<S3Client>()` (async since 5.0; typed as KratosJs's structural `S3ClientLike` without the generic, so KratosJs's types need no SDK).

**List rows** (every adapter) carry a URL for the value and its `thumbnail` variant only — other variants come as `{ key, bucket }` with no `url`; forms/record views resolve every variant. A table cell that shows another variant must resolve it on the server: `.formatStateUsing(async (_, row) => panel.resolveMediaUrl(row.image?.variants?.medium))`.

Register multiple adapters and target one from a `FileUpload` field with `.disk('s3')`. Exactly one adapter should be `isDefault: true`. The name must match a registered adapter: `start()` fails on a `disk()` no adapter answers to, and saving such a field answers 400.

## Resolving URLs

Always resolve a media object through the panel rather than building URLs by hand:

```ts
const url = await panel.resolveMediaUrl(record.image); // returns stored .url, else derives from key
```

This is what identity cells use (`references/cells.md`).

## Uploading from your own code

Never call `adapter.upload()` directly — use the pipeline (hooks, containment, random names, receipts):

```ts
// In a route, for the signed-in user (runs the upload access-check hook)
panel.route('post', '/receipts/photo', adminRoute(panel), { bodyLimit: '15mb' }, async (req, reply) => {
	const photo = await req.uploadMedia(Buffer.from(req.body.photo, 'base64'), {
		bucket: 'photos',
		path: 'receipts',
		filename: req.body.name,
		contentType: 'image/jpeg',
	});
	reply.status(201).json({ data: { key: photo.key, bucket: photo.bucket, url: photo.url } });
});

// Outside a request (jobs, seeders): access-check hook skipped unless checkAccess: true
const { key, bucket, url, receipt } = await panel.uploadMedia(buffer, { filename: 'a.png', user });
```

Store `{ key, bucket }` on the entity. Request helpers on every route: `req.uploadMedia`, `req.formatMediaKey(key, bucket?)`, `req.resolveMediaUrl(value)`, `req.transformMediaFieldsForStorage(data, form, stored?)` — there is no `attachMediaHelpers()` (removed in v2).

## Saving file fields: receipts

When a record is saved through the panel (create, update, relation create) or through `req.transformMediaFieldsForStorage()`, a file key the record does **not already hold** must arrive as `{ key, receipt }` — the receipt of the **same user's** upload to the **field's bucket** — or the save is **400** (`Upload the file again…`). Keys already stored are kept (pass the stored values as `stored` when your own route edits existing data). A bucket sent by the client is ignored; `FileUpload.disk('name')` decides (since 4.0 it is honoured, so `name` must be a registered adapter). The admin client sends `{ key, bucket, receipt }` itself. Server code — `panel.transformMediaFieldsForStorage(data, form)` with no options, seeders, jobs — is trusted and stores any key.

## Media routes, receipts and hooks

`POST {basePath}/media/upload|delete` (global) and `{basePath}/:resource/media/upload|delete` (per resource, needs create-or-edit access) all require a signed-in user; a request with no credentials at all gets **401 before its body is read**. On the per-resource route the form field named by `fieldName` decides bucket (`disk()`), folder (`directory()`) and visibility — client values count only on the global route and for custom fields. S3: keys outside the adapter's `uploadPath` are refused, and `Content-Type` comes from the extension.

- Upload answers `{ data: { key, url, bucket, receipt } }`. The **receipt** (HMAC of user + bucket + key, 24 h) is what authorizes deleting that file: `POST .../media/delete { key, bucket, receipt }`. Without a valid receipt a delete is **403** — a user can remove what they just uploaded, never an arbitrary key. The admin client sends it automatically.
- `panel.registerMediaUploadAccessCheckHook(ctx => boolean)` — unset = any signed-in user may upload.
- `panel.registerMediaDeleteAccessCheckHook(ctx => boolean)` — when set, **it decides** instead of the receipt check; `ctx.receiptValid` tells it whether the receipt was valid. Keep the default with `return ctx.receiptValid || await myOwnerCheck(ctx)`.
- Lifecycle hooks via `panel.registerMediaHooks({ beforeMediaUpload, afterMediaUpload, beforeMediaDelete, afterMediaDelete, onMediaError })` (arrays, run in order) — transform bytes, rename, log. The logging plugin records `media.*` events.
- Files of saved records are removed by the framework on update/delete (`panel.deleteMediaFiles`), with no access check.
- Throw an `HttpError` (`BadRequestError`, `ForbiddenError`, …) from a hook to answer that status; any other error is a generic 500.
