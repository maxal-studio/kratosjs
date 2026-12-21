# Media (`src/adapters/media/*`, `MediaManager`, `MediaController`, `mediaUpload`)

## Purpose

Media covers file storage behind named "buckets". Each bucket is a `MediaAdapter` (local disk or S3).
A record stores only `{ key, bucket, variants? }`. The panel turns that into URLs on read, which are
signed for private files. Uploads and deletes have one code path each, with access-check hooks,
lifecycle hooks, and HMAC "upload receipts". A receipt lets a user delete a file they just uploaded,
and stops a client from pointing a record at someone else's key.

## Files

- `src/adapters/media/MediaAdapter.ts`: abstract adapter, `isSafeMediaKey`, `normalizeMediaPath`, filename generation, `resolveFieldUrls`.
- `src/adapters/media/LocalMediaAdapter.ts`: disk storage, public and private roots, signed private-file URLs.
- `src/adapters/media/S3MediaAdapter.ts`: S3 and S3-compatible storage, presigned URLs with a reuse cache.
- `src/adapters/media/signing.ts`: `MediaSigner` (HMAC-SHA256) and the upload-receipt functions.
- `src/adapters/media/index.ts`: barrel.
- `src/panel/MediaManager.ts`: adapter registry and default bucket, field transforms (storage, update, URLs), `deleteFiles`.
- `src/panel/mediaUpload.ts`: `uploadMedia()`, the single upload pipeline.
- `src/panel/controllers/MediaController.ts`: the upload, delete and private-file route handlers.
- `src/utils/mediaHelpers.ts`: pure helpers on stored values (`extractMediaKeys`, `extractMediaFilesWithStorage`, `getStorageForMediaKey`, `findExistingMediaByKey`).
- `src/utils/panelHelpers.ts`: `getFileUploadFields`, `getMediaFieldsFromTableSchema`, `detectDeletedMediaFiles`, `collectMediaFilesFromRecords`, `mergeMediaHooks`. See `utils-scaffold.md`.
- Panel glue in `src/Panel.ts`: `mediaAdapters()` (2012), `getMediaSigner()` (2028), `_getPrivateFileSigner()` and `configureLocalPrivateFiles()` (2037-2058), `transformMediaFieldsForStorage()` (2098), the hook registrars (2732-2780), `uploadMedia()` (2812), `deleteMediaFiles()` (2816), `assertMediaBucketsExist()` (1929).

## Public API (`src/index.ts:154-176`, `:5`, `:426-429`)

- Classes: `MediaAdapter`, `LocalMediaAdapter`, `S3MediaAdapter`, `MediaSigner`.
- Constants and functions: `LOCAL_PRIVATE_PREFIX` (`'~private/'`), `isSafeMediaKey`, `normalizeMediaPath`, `issueUploadReceipt`, `verifyUploadReceipt`, `UPLOAD_RECEIPT_TTL_SECONDS` (86400).
- Types: `MediaUploadResult`, `MediaUploadOptions`, `MediaDeleteOptions`, `MediaUrlOptions`, `ResolveMediaOptions`, `MediaFormatContext`, `ResolvedMediaValue`, `S3MediaAdapterConfig`, `LocalMediaAdapterConfig`, `UploadMediaOptions`, `UploadMediaResult`, `MediaHookContext`, `MediaAccessCheckHook`, `MediaHooks`, `MediaHookHandler`.
- `MediaAdapter` contract (`MediaAdapter.ts:130`):
    - Abstract methods: `getName()`, `upload(file, opts)`, `delete(key)`, `getUrl(key, opts)`, `getProviderName()`.
    - Overridable: `formatData(result)`, which returns `{key, bucket: getName(), variants?}` (`:190`), and `resolveFieldUrls(value, field, lookup, {variants})` (`:208`).
    - Protected helpers: `generateUniqueFilename` (sanitized base of at most 50 chars, plus `-` and 32 hex characters from `randomBytes(16)`, plus an alphanumeric extension of 1-12 chars; `:298`), `assertSafeKey` (`:316`), `buildStorageKey` (`:328`).
- Panel methods: `panel.mediaAdapters([...])`, `panel.media` (`MediaManager`), `panel.uploadMedia(file, opts)`, `panel.deleteMediaFiles(files, ctx)`, `panel.formatMediaKey`, `panel.resolveMediaUrl`.
- Request helpers (`src/http/request.ts:83-94`): `req.uploadMedia` (sets `user`, `resourceSlug` and `checkAccess: true` by default), and `req.transformMediaFieldsForStorage` (checks receipts for the signed-in user).

## Routes (`src/http/pipeline.ts:287-298, 332-340`)

All paths are under the panel `basePath`.

| Method | Path                                             | Auth                                             | Handler             |
| ------ | ------------------------------------------------ | ------------------------------------------------ | ------------------- |
| POST   | `/media/upload`                                  | `auth: 'required'`, body limit `uploadBodyLimit` | `handleUpload`      |
| POST   | `/media/delete`                                  | `auth: 'required'`                               | `handleDelete`      |
| GET    | `/media/file/:bucket/:token?expires=&signature=` | `auth: 'none'` (the signature is the credential) | `handlePrivateFile` |
| POST   | `/:resource/media/upload`                        | required + `requiresResource`, `uploadBodyLimit` | `handleUpload`      |
| POST   | `/:resource/media/delete`                        | required + `requiresResource`                    | `handleDelete`      |

- Per-resource routes also require `canCreate || canEdit` on the resource (`MediaController.ts:74-87`), and answer 403 otherwise.
- `uploadBodyLimit` defaults to `'50mb'` (`src/http/bodyLimits.ts:8`, read at `Panel.ts:1006`).
- **Upload body**: JSON `{ file: <base64>, filename, contentType, fieldName, isArray, existingValue, path, visibility, bucket }`.
  On a resource route, if `fieldName` is a `fileUpload` field of the form, **the field's `disk()`, `directory()` and
  `visibility` win** and the client values are ignored. A `richEditor` field uses the default bucket (`:49-64`, `:110-116`).
  The answer is `{ data: { key, url, bucket, receipt } }`.
- **Delete body**: `{ key | {key,bucket}, bucket?, fieldName?, receipt? }` (`:142-218`).
- **Private file**: `adapter.verifyPrivateRequest`. A bucket that is not local answers 404. A bad or expired link answers 403.
  On success it sends the file with `Content-Type` from the extension, `Cache-Control: private, max-age=300`, and
  `untrustedFileHeaders` (`:240-266`).

## Upload pipeline (`uploadMedia`, `mediaUpload.ts:53`)

1. The file must be a `Uint8Array`, or the call fails with 400 `file_required`.
2. A mutable `MediaHookContext` is built (`:62-76`).
3. **`mediaUploadAccessCheck`** runs only when `checkAccess` is true (`:78`). Routes and `req.uploadMedia` set it;
   `panel.uploadMedia` defaults to false. A false answer throws 403 `media_upload_forbidden`.
   This happens _before_ the try block, so `onMediaError` does not fire.
4. **`beforeMediaUpload`** hooks may change `file`, `filename`, `contentType`, `path`, `bucket` and `metadata`.
5. The adapter is `context.bucket`, else the default, else the lazily created `local` adapter. An unknown bucket gives 400 `media_adapter_not_found`.
6. `adapter.upload(...)` runs. `visibility` comes from **`options.visibility`**; hooks cannot change it (`:100`).
7. `context.result = {key, url, bucket}`, then **`afterMediaUpload`** runs.
8. A receipt is issued (`issueUploadReceipt`, TTL 24 h).
   On any throw in steps 4-8, **`onMediaError`** runs with `ctx.error`. Errors from the hook itself are logged and
   swallowed, and the original error is rethrown (`:115-123`).

## Delete paths

- **HTTP** (`handleDelete`): the adapter is resolved, then `receiptValid` is computed (`:182-188`). Then:
    - If **`mediaDeleteAccessCheck`** is registered, its answer decides. Otherwise `receiptValid` decides.
    - A refusal answers 403. `onMediaError` does not fire.
    - Then `beforeMediaDelete`, `adapter.delete(actualKey)`, `afterMediaDelete`. Errors run `onMediaError`.
- **Record side effects** (`Panel.deleteMediaFiles`, `Panel.ts:2816`): called by CRUD update for removed or replaced files
  (`CrudController.ts:549`, after a successful update) and by CRUD delete (`CrudController.ts:632`, after the rows are deleted).
  Per file: `beforeMediaDelete`, `MediaManager.deleteFiles([file])`, `afterMediaDelete`. **No access-check hook runs**,
  because the record-level authorization already happened.

## Field transforms (`MediaManager`)

- `transformFieldsForStorage(data, formSchema, check?, existing?)` (`:284`) and `transformFieldsForUpdate(...)` (`:331`).
  Each incoming value is a key string or `{ key, receipt? }`. A key already in the stored record keeps its stored
  bucket. With `check` set (request data), any new key needs a valid receipt for `(user, field bucket, key)`; the
  bucket the client sends is ignored. Without `check` (trusted server code), any key is accepted (`resolveIncomingMedia`, `:245-277`).
  The field bucket is `fieldConfig.bucket`, else the default; an unknown bucket gives 400 (`fieldAdapter`, `:130`).
  On update, `undefined` deletes the key from the payload (no change), and `null` is kept (field cleared).
- `transformFieldsToUrls(data, schema, 'form'|'table')` (`:369`): resolves `{key,bucket}` to `{key,bucket,url,variants}`.
  In tables only the `thumbnail` variant gets a URL (`TABLE_MEDIA_VARIANTS`, `:32`); a form signs every variant.

## URL signing and visibility

- `MediaSigner` (`signing.ts:7`): HMAC-SHA256, base64url output, `timingSafeEqual` verification. The secret must be at least 16 chars when it is a string.
  `MediaSigner.derive(appSecret, purpose)` uses `HMAC(appSecret, 'kratosjs:' + purpose)`. `MediaSigner.random()` uses 32 random bytes per process.
- **Receipts** (`signing.ts:56-78`): the format is `"<expires>.<sig>"` over `upload-receipt\n<userId>\n<bucket>\n<key>\n<expires>`. The TTL is 86400 s.
  The signer is `panel.getMediaSigner()` (`Panel.ts:2028`), derived from the auth secret(s) with purpose `'media-receipts'` (5.0: previous secrets in `auth({ secret: [current, ...previous] })` still verify), or random when there is no `auth()`.
- **Local private URLs** (`LocalMediaAdapter.ts:226-237`): the URL is
  `${basePath}/media/file/<bucket>/<base64url(key)>?expires=<unix>&signature=<hmac>`, signed over `private-file\n<bucket>\n<key>\n<expires>`.
  `expiresIn` falls back to `signedUrlExpiration`, then **3600 s**. The signer is `config.signingSecret`, else the panel's
  `MediaSigner.derive(authSecrets, 'media-private-files')`, else a random one (`Panel.ts:2037-2044`). It is wired in `start()` (`Panel.ts:1709`).
- **Local visibility**: `options.visibility ?? config.defaultVisibility ?? 'public'` (`:150`). Private keys get the `~private/` prefix
  and live under `privateUploadPath`, which defaults to `<uploadPath>-private`. It must not be inside `uploadPath`, or the constructor throws (`:91`).
  Public URLs are `publicUrl/<encoded segments>`, with `.` and `..` segments dropped (`:218-223`).
- **S3 visibility**: `options.visibility || config.defaultVisibility || 'private'` (`:154`), sent as ACL `public-read` or `private`.
  `getUrl` (`:235`) works as follows:
    - `publicUrl` set: always `publicUrl/key`, unsigned.
    - `visibility: 'public'`: a direct URL (`endpoint`, or `https://<bucket>.s3.<region>.amazonaws.com/<key>`).
    - Otherwise: `getSignedUrl` with `expiresIn || signedUrlExpiration || 3600`, cached by `key|expiresIn`. Cached URLs are reused for half of
      min(expiry, credential expiry). The cache holds `signedUrlCacheSize ?? 1000` entries with FIFO eviction; `0` disables it (`:257-288`).
    - S3 keys are `uploadPath/<path>/<file>`. Delete and signing refuse keys outside `uploadPath/` (`assertOwnKey`, `:207`).
    - The stored `ContentType` comes from the key's extension, never from the client. Active types get a `Content-Disposition` (`:171-176`).
- **The AWS SDK is loaded lazily** (5.0, Gamnoid #26): `S3MediaAdapter.ts` has only `import type` from `@aws-sdk/*`; `loadS3Sdk()`
  `await import()`s both packages once per process on the first upload, delete or signed URL (a public URL needs no SDK). Without
  them it rejects with an error naming both packages (and retries on the next call). The client is created on first use too, so
  `getClient()` is async. It is declared `getClient<TClient = S3ClientLike>(): Promise<TClient>` (the value is the SDK's
  `S3Client`; `S3ClientLike` is a local structural interface, exported) so no `.d.ts` of core names an `@aws-sdk/*` module
  and apps without the SDK type-check with `skipLibCheck: false`; internal code uses the private `sdkClient()`. Both packages are optional peers only (and devDependencies for the repo's own tests),
  no longer `dependencies`. Never add a static value import of `@aws-sdk/*`: the core barrel re-exports the adapter
  (`src/index.ts`) and must load without the SDK (`test/optionalPeers.test.ts`: the barrel with both packages mocked as missing, `dist/index.js` in a child Node with a
  resolve hook that makes `@aws-sdk/*` unresolvable, and the emitted `.d.ts` naming no `@aws-sdk` module). Tests that stub
  the client use `(await s3.getClient()).send = …`.

## Config

- `LocalMediaAdapterConfig` (`LocalMediaAdapter.ts:18-48`):
    - Required: `name`, `uploadPath`, `publicUrl`.
    - `createDirectories` (default `true`, `:79`).
    - `isDefault`.
    - `defaultVisibility` (default `'public'`).
    - `privateUploadPath` (default `<uploadPath>-private`).
    - `signingSecret`.
    - `signedUrlExpiration` (default 3600).
- `S3MediaAdapterConfig` (`S3MediaAdapter.ts:22-54`):
    - Required: `name`, `bucket`, `region`, `uploadPath`.
    - Optional: `accessKeyId`/`secretAccessKey` (both or neither), `endpoint`, `publicUrl`, `forcePathStyle`, `defaultVisibility` (default `'private'`),
      `signedUrlExpiration` (default 3600), `signedUrlCacheSize` (default 1000), `isDefault`.
- Default bucket (`MediaManager.register`, `:45-85`): the first adapter with `isDefault()`, else the first registered one.
  With no adapters, `getOrCreateDefaultAdapter()` (`:148`) creates `local` at `cwd/uploads` with `publicUrl` `/uploads`.
- `panel.mediaAdapters()` mounts every `LocalMediaAdapter` `uploadPath` statically at the path of `publicUrl`, with `{ untrusted: true }` (`Panel.ts:2012-2020`).
- At `start()`, `assertMediaBucketsExist()` (`Panel.ts:1929`) throws when a form or column `disk()` names a bucket that no adapter has.
  `'local'` is allowed when no adapters are registered.

## Extension points & hooks

- `panel.registerMediaUploadAccessCheckHook(fn)` (`Panel.ts:2732`) sets `hooks.mediaUploadAccessCheck`. It is a single slot; the last registration wins.
  For the global upload route it is the only gate beyond authentication.
- `panel.registerMediaDeleteAccessCheckHook(fn)` (`Panel.ts:2744`) sets `hooks.mediaDeleteAccessCheck`. It is a single slot and sees `ctx.receiptValid`.
- `panel.registerMediaHooks({ beforeMediaUpload, afterMediaUpload, beforeMediaDelete, afterMediaDelete, onMediaError })`
  (`Panel.ts:2760`, types in `PanelHooks.ts:98-109`). Arrays are concatenated (`mergeMediaHooks`, `panelHelpers.ts:31`) and run
  sequentially in registration order (`executeMediaHooks`, `Panel.ts:2770`). Throwing in a `before*` hook aborts the operation.
- `MediaHookContext` (`PanelHooks.ts:50-83`). `user`, `resourceSlug` and the delete `key` are server-trusted.
  `fieldName`, `isArray` and `existingValue` on upload are **client hints that can be forged**. There is no record id.
- Custom storage: extend `MediaAdapter`. Override `formatData` or `resolveFieldUrls` to change the stored or resolved shape.
  Call `assertSafeKey` on every key that comes from a request.

## Gotchas

1. **The lazily created fallback `local` adapter is never served statically.** `getOrCreateDefaultAdapter()`
   (`MediaManager.ts:148-167`) builds it with `publicUrl: '/uploads'`, but static mounts are only made by
   `panel.mediaAdapters()` (`Panel.ts:2013-2018`), and `mountDefaultAssetsIfNeeded` mounts only `/assets`
   (`Panel.ts:1036`). Its public URLs 404 unless the app mounts `/uploads` itself.
2. **S3: the stored value does not remember visibility.** `formatData` stores only `{key,bucket,variants}`
   (`MediaAdapter.ts:190`), and `resolveSingleValue` calls `getUrl(key)` with no visibility (`MediaAdapter.ts:247`). Public S3
   files therefore get _signed_ URLs on read unless `publicUrl` is set.
3. **S3 `publicUrl` disables signing for every file**, private ones included, and skips `assertOwnKey` and key encoding
   (`S3MediaAdapter.ts:237-239`).
4. S3 public URL with a custom `endpoint` and no `forcePathStyle` is `${endpoint}/${key}`, which **omits the bucket**
   (`S3MediaAdapter.ts:249`).
5. **`MediaManager.deleteFiles` swallows adapter errors** (`MediaManager.ts:427-436`). In `Panel.deleteMediaFiles`
   (`Panel.ts:2820-2822`) a failed storage delete still fires `afterMediaDelete`, and `onMediaError` never fires for it.
6. With no adapter registered, `transformFieldsToUrls` uses `getAdapter()`, not `getOrCreateDefaultAdapter()`
   (`MediaManager.ts:397, 406`). Media fields come back as raw `{key,bucket}` without `url`.
   A stored value whose bucket is unknown resolves to `null` (`MediaAdapter.ts:242-245`).
7. A stored object missing `key` or `bucket` falls through to the "bare key" branch and becomes the key
   `"[object Object]"` (`MediaAdapter.ts:238, 283`). A variant whose bucket is unknown is silently dropped (`:266-274`).
8. Receipts and private URLs signed with a **random** key (no `auth()` and no `signingSecret`) die on restart and do not work
   across instances (`Panel.ts:2028-2034, 2037-2044`). `panel.auth()` resets both signers (`Panel.ts:2204-2206`).
9. `req.uploadMedia(file, { checkAccess: false })` skips the access check, because `...options` is spread after the default
   (`src/http/request.ts:88-94`).
10. `handleDelete` destructures `req.body` without `?? {}` (`MediaController.ts:145`), unlike upload (`:96`). An empty
    body throws a TypeError and answers 500, not 400.
11. A `fileUpload` inside a Repeater is collected as a _top-level_ field name, because `getFileUploadFields` uses
    `traverseComponent`, which ignores `childScope: 'array'` (`panelHelpers.ts:46-58`). Repeater item files are not
    receipt-checked, URL-resolved or cleaned up by these transforms.
12. Local uploads buffer the whole stream in memory (`LocalMediaAdapter.ts:178-192`), and so do private-file reads
    (`MediaController.ts:253`). Uploads arrive as base64 JSON (about 33% larger, capped by the 50 MB body limit).
    `S3MediaAdapter.ts:158` is a no-op ternary, so streams are passed to `PutObject` as they are.
13. `MediaManager.register` maps a `publicUrl` whose path is `/` (for example a CDN origin) to the static mount `/uploads`
    (`MediaManager.ts:73`). `register()` clears every adapter, but a cached `_defaultLocalAdapter` survives (`:46-47, 154`).
14. `formatData` is called with `url: await adapter.getUrl(key)` while storing (`MediaManager.ts:227, 276`). For S3
    private files that signs a URL nobody uses. For a local private key before `start()` it throws (`LocalMediaAdapter.ts:227`).

## Tests

`npx vitest run test/<name>.test.ts` with:

- `mediaController`: routes, hooks, receipts.
- `mediaSecurity`: keys, traversal, private URLs, signer.
- `mediaFieldReceipts`
- `mediaUpdateSafety`
- `panelUploadMedia`
- `fileUploadBucket`: `disk()` and `assertMediaBucketsExist`.
- `s3KeyContainment`
- `optionalPeers`: the core barrel loads with both `@aws-sdk/*` packages missing; the adapter rejects on use, naming them.
- `perfS3SignedUrls`: the URL cache and table variants.
- `perfStaticCaching` and the HTTP contract suite (`src/http/testing/contractSuite.ts:142`) cover static serving, `/uploads` included.
