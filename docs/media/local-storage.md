---
title: Local Storage
---

# Local Storage

Local storage adapter stores files on the local filesystem.

## Configuration

```typescript
import { LocalMediaAdapter } from '@maxal_studio/kratosjs';
import path from 'path';

const adminPanel = Panel.make('admin').mediaAdapters([
	new LocalMediaAdapter({
		name: 'local-uploads',
		uploadPath: path.join(process.cwd(), 'uploads'),
		publicUrl: `http://localhost:${PORT}/`,
		createDirectories: true,
		isDefault: true,
	}),
]);
```

## Adapter Options

- **`name`**: Unique name for the adapter
- **`uploadPath`**: Directory path where files will be stored
- **`publicUrl`**: Base URL for accessing uploaded files
- **`createDirectories`**: Automatically create directories if they don't exist
- **`isDefault`**: Set as the default adapter (used when no disk is specified)
- **`defaultVisibility`**: `'public'` (default) or `'private'` — used when an upload does not ask for one
- **`privateUploadPath`**: Directory of private files (default: `uploadPath` + `-private`, e.g. `uploads-private`). Must not be inside `uploadPath`, which is served publicly
- **`signedUrlExpiration`**: Lifetime in seconds of private-file URLs (default `3600`)
- **`signingSecret`**: Secret for private-file URLs (at least 16 characters). Optional: by default a key is derived from your app secret (`auth({ secret })`)

## Security

- **Keys stay inside the root.** Upload paths, delete keys and file lookups that would leave
  `uploadPath` (`..`, absolute paths, backslashes) are refused with a `400`.
- **Unguessable names.** Stored names keep a cleaned base name and add 128 random bits:
  `photo-3f9c2a…e1.png`. Only plain alphanumeric extensions are kept.
- **Safe serving.** The upload folder is mounted as untrusted: every file gets
  `X-Content-Type-Options: nosniff`, SVGs a sandbox CSP, and active types (HTML, XML, …) are
  sent as sandboxed downloads.

## Private files

Files uploaded with visibility `'private'` (`FileUpload.make('statement').visibility('private')`,
or `defaultVisibility: 'private'` on the adapter) are stored in `privateUploadPath`, outside the
public mount. Their key starts with `~private/` and their URL is a short-lived signed link
served by the panel:

```
/kratosjs/api/media/file/<bucket>/<token>?expires=1797291576&signature=…
```

The panel signs a fresh link each time it returns a record, so tables and forms always show a
working link. A link with a wrong signature or past its expiry answers `403`. Like an S3
presigned URL, the link itself is the credential: anyone who has it can read the file until
it expires, so keep `signedUrlExpiration` short.

## Serving Static Files

The panel serves the upload directory statically for you: registering a
`LocalMediaAdapter` automatically mounts its `uploadPath` at the path derived from
`publicUrl`. For any extra static directories use `useStatic()`:

```typescript
adminPanel.useStatic('/files', path.join(process.cwd(), 'files'));
```

Uploaded files are served with `Cache-Control: public, max-age=31536000, immutable`: each upload
gets a new random name, so the content under a name never changes. Files you put in the folder
yourself (without that `-<32 hex>` suffix) keep the server's default caching. A folder of
content-hashed build files can be marked `useStatic(path, dir, { immutable: true })`.

## Complete Example

```typescript
import path from 'path';
import { Panel, LocalMediaAdapter } from '@maxal_studio/kratosjs';
import { ExpressAdapter } from '@maxal_studio/kratosjs-express';

const PORT = 3001;
const uploadsPath = path.join(process.cwd(), 'uploads');

// Create panel with local storage (the /uploads static mount is set up automatically)
const adminPanel = Panel.make('admin')
	.httpAdapter(new ExpressAdapter())
	.mediaAdapters([
		new LocalMediaAdapter({
			name: 'local-uploads',
			uploadPath: uploadsPath,
			publicUrl: `http://localhost:${PORT}/uploads`,
			createDirectories: true,
			isDefault: true,
		}),
	]);
```

## File Structure

Files will be stored in the specified `uploadPath` directory:

```
uploads/                      # public, mounted at publicUrl
  ├── avatars/
  │   └── photo-3f9c2a7d0b1e4c6f8a9b0c1d2e3f4a5b.png
  └── ...
uploads-private/              # private, served only through signed links
  └── statement-9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d.pdf
```

## Using in Forms

```typescript
FileUpload.make('avatar').image().disk('local-uploads'); // Optional: specify adapter name
```
