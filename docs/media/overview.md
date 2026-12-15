---
title: Overview
---

# Media Management

KratosJs provides flexible media management with support for multiple storage adapters.

## Storage Adapters

KratosJs supports different storage adapters:

- [Local Storage](/media/local-storage) - Store files on the local filesystem
- [S3 Storage](/media/s3-storage) - Store files on AWS S3

## Configuration

Configure media adapters when creating the panel:

```typescript
import { LocalMediaAdapter, S3MediaAdapter } from '@maxal_studio/kratosjs';

const adminPanel = Panel.make('admin').mediaAdapters([
	new LocalMediaAdapter({
		name: 'local-uploads',
		uploadPath: path.join(process.cwd(), 'uploads'),
		publicUrl: `http://localhost:${PORT}/`,
		createDirectories: true,
		isDefault: true,
	}),
	new S3MediaAdapter({
		name: 's3-bucket',
		bucket: process.env.AWS_BUCKET_NAME,
		region: process.env.AWS_REGION,
		uploadPath: 'uploads/',
		accessKeyId: process.env.AWS_ACCESS_KEY_ID,
		secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
		publicUrl: process.env.AWS_PUBLIC_URL,
		isDefault: false,
	}),
]);
```

## Media Helpers

Every request handled by the panel carries media helpers — no middleware to attach. Use them
in any `panel.route()` handler:

```typescript
import { adminRoute } from '@maxal_studio/kratosjs';

panel.route('post', '/banners', adminRoute(panel), async (req, reply) => {
	// Turn a storage key into the stored { key, bucket } shape (default bucket when omitted)
	const image = await req.formatMediaKey(req.body.imageKey, 's3-bucket');
	// → { key: 'banners/hero-3f9c….png', bucket: 's3-bucket' }

	// Resolve any stored media value to a URL (a signed URL for private files)
	const url = await req.resolveMediaUrl(image);

	reply.json({ image, url });
});
```

| Helper                                           | What it does                                                                                          |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `req.uploadMedia(file, options?)`                | Upload for the signed-in user (see [Uploading from your own routes](#uploading-from-your-own-routes)) |
| `req.formatMediaKey(key, bucket?)`               | `{ key, bucket }` for a key (the default adapter when `bucket` is omitted)                            |
| `req.resolveMediaUrl(value)`                     | URL of a stored value (`{ key, bucket }`, `{ url }` or a plain string)                                |
| `req.transformMediaFieldsForStorage(data, form)` | Convert a form's media fields from URLs/keys to `{ key, bucket }` in place                            |

The same functions exist on the panel (`panel.uploadMedia`, `panel.formatMediaKey`,
`panel.resolveMediaUrl`) for code that runs outside a request, such as jobs and seeders.

## Uploading from your own routes

Use `req.uploadMedia()` (or `panel.uploadMedia()`) instead of calling an adapter directly. It
runs the **same pipeline** as the admin upload routes: your `beforeMediaUpload` hooks (compress,
rename, reroute), path containment and a 128-bit random name, `afterMediaUpload` hooks, and
`onMediaError` hooks on failure.

```typescript
import { adminRoute, BadRequestError } from '@maxal_studio/kratosjs';

// A photo endpoint for the signed-in user (body: { photo: '<base64>', name: 'receipt.jpg' })
panel.route('post', '/receipts/photo', adminRoute(panel), { bodyLimit: '15mb' }, async (req, reply) => {
	if (typeof req.body?.photo !== 'string') throw new BadRequestError('photo is required');

	const photo = await req.uploadMedia(Buffer.from(req.body.photo, 'base64'), {
		bucket: 'photos', // default: the panel's default adapter
		path: 'receipts', // a folder inside the bucket (never outside it)
		filename: req.body.name, // the stored name adds random bits
		contentType: 'image/jpeg',
		visibility: 'private', // optional: signed URLs for local files
	});

	// Store { key, bucket }; `url` is for display, `receipt` lets this user delete it
	reply.status(201).json({ data: { key: photo.key, bucket: photo.bucket, url: photo.url } });
});
```

`panel.uploadMedia(file, options)` takes the same options plus `user` (seen by hooks; binds the
delete receipt) and returns `{ key, url, bucket, receipt }`.

**The upload access-check hook on programmatic calls.** The hook registered with
`registerMediaUploadAccessCheckHook` is a policy for uploads that **users** ask for:

- the panel's upload routes and `req.uploadMedia()` run it (`checkAccess: true` by default);
- `panel.uploadMedia()` does **not** run it unless you pass `checkAccess: true` — your own code
  (a job, a seeder, a route that already checked access) has decided already.

When the hook answers `false`, a `ForbiddenError` is thrown, which the route answers with `403`.
Lifecycle hooks (`beforeMediaUpload`, `afterMediaUpload`, `onMediaError`) always run.

Remember the body limit: base64 is about 4/3 of the file size, and routes default to `1mb`
— give upload routes their own `bodyLimit` as above.

## Media Upload Endpoint

KratosJs provides generic media upload/delete endpoints. They come in a global form and a per-resource form:

```typescript
// Global (used by non-resource uploads — page builder, settings, etc.)
// POST /kratosjs/api/media/upload
// POST /kratosjs/api/media/delete

// Per-resource (used by FileUpload fields inside a resource form)
// POST /kratosjs/api/:resource/media/upload
// POST /kratosjs/api/:resource/media/delete
```

## Authorization & Hooks

All media endpoints require authentication. On top of that:

- **Per-resource routes** require **write access** to the resource — the user must be able to
  create _or_ edit it. Deleting media here means "remove/replace a file while editing a record",
  so it does **not** require the record `delete` permission (an editor who cannot delete records
  can still replace an image). This reuses the same capability pipeline as CRUD, so the
  [permissions plugin](/plugins/overview) governs it automatically.
- **Global routes** have no resource context (they back page/block/settings uploads), so they are
  authenticated by default and authorized through the media hooks below.

### Upload receipts (who may delete what)

Every upload answer carries a signed **receipt**:

```json
{ "data": { "key": "photo-3f9c…e1.png", "url": "/uploads/photo-3f9c…e1.png", "bucket": "local", "receipt": "1797…" } }
```

The receipt binds the user, the bucket and the key, and is valid for 24 hours. A delete
request (`{ key, bucket?, receipt }`) without a valid receipt answers `403`, so a signed-in
user can remove a file they just uploaded — what the admin client does when you replace or
remove a file before saving — but never an arbitrary key. Files that belong to saved records
are removed by the framework itself when the record is updated or deleted (no receipt needed).

Receipts are signed with a key derived from your `auth({ jwt: { secret } })`, so they survive
restarts and work across instances. Without auth they use a random per-process key.

### Authorization hooks

Two single-handler hooks gate uploads and deletes. Each is optional. Returning `false`
yields a `403`.

- **Uploads**: when the hook is unset, any signed-in user may upload (subject to the
  per-resource write check above). Names are random (128 bits) and adapters refuse paths
  outside their root.
- **Deletes**: when the hook is unset, a delete needs a valid upload receipt. When you
  register a hook, **it decides** — `ctx.receiptValid` tells it whether the request carried a
  valid receipt, so `return ctx.receiptValid || (await isOwner(ctx.key, ctx.user))` keeps the
  default and adds your own rule.

```typescript
register(panel: Panel): void {
  // Authorize / validate an upload. Returning false yields a 403.
  panel.registerMediaUploadAccessCheckHook(async (ctx) => {
    // ctx: { operation, user, resourceSlug?, fieldName?, filename?, contentType?, ... }
    return ctx.user?.role === 'editor';
  });

  // Authorize a deletion. ctx.receiptValid = the request carried this user's upload receipt.
  panel.registerMediaDeleteAccessCheckHook(async (ctx) => {
    return ctx.receiptValid || (await mediaIsOwnedBy(ctx.key, ctx.user?.id));
  });
}
```

### Lifecycle hooks

To **transform** the uploaded bytes (compress, crop, rename), **link** a file to its owner,
**log**, or **audit** failures, register array-based lifecycle hooks — the media analog of
[resource hooks](/resources/hooks). Multiple plugins can stack handlers, and `before*` hooks
mutate the file before it is stored:

```typescript
panel.registerMediaHooks({
	// Transform the bytes before they're stored
	beforeMediaUpload: [
		async ctx => {
			ctx.file = await compress(ctx.file);
		},
	],
	// Observe stored/removed files (track by storage key)
	afterMediaUpload: [async ctx => db.media.track(ctx.result.key)],
	afterMediaDelete: [async ctx => db.media.untrack(ctx.key)],
});
```

See **[Media Hooks](/media/hooks)** for the full lifecycle, the `MediaHookContext` fields, and
worked examples (image compression, key tracking, error auditing).

### Untrusted files

Uploaded files are served with `X-Content-Type-Options: nosniff`. SVG files also get a
sandbox `Content-Security-Policy`, and active types (HTML, XML, JavaScript and anything else
that is not an image, video, audio, PDF or plain text) are sent as sandboxed downloads
(`Content-Disposition: attachment`), so an uploaded file cannot run script on your domain.
Your own `panel.useStatic(path, dir, { untrusted: true })` mounts get the same headers.

## Resolving Media URLs

Use `resolveMediaUrl()` to turn a stored media value into a URL:

```typescript
const url = await panel.resolveMediaUrl({
	key: 'uploads/file.png',
	bucket: 'default',
});
// In a route handler: await req.resolveMediaUrl(record.image)
```

## File Upload Fields

Use the `FileUpload` field in forms:

```typescript
FileUpload.make('avatar').image().disk('s3-bucket'); // Specify storage adapter
```

## Next Steps

- [Local Storage](/media/local-storage) - Configure local file storage
- [S3 Storage](/media/s3-storage) - Configure AWS S3 storage
