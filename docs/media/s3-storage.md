---
title: S3 Storage
---

# S3 Storage

S3 storage adapter stores files on AWS S3 (and S3-compatible services: MinIO, DigitalOcean Spaces).

## Installation

The AWS SDK is an optional peer of KratosJs: install it in the app that uses S3 (since 5.0
KratosJs no longer installs it for every app).

```bash
npm install @aws-sdk/client-s3 @aws-sdk/s3-request-presigner
```

The SDK loads on the adapter's first upload, delete or signed URL, so an app without S3 never
loads it. Without the two packages that first use fails with an error naming them.

## Configuration

```typescript
import { S3MediaAdapter } from '@maxal_studio/kratosjs';

const adminPanel = Panel.make('admin').mediaAdapters([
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

## Adapter Options

- **`name`**: Unique name for the adapter
- **`bucket`**: S3 bucket name
- **`region`**: AWS region (e.g., 'us-east-1')
- **`uploadPath`**: Prefix path for uploaded files
- **`accessKeyId`**: AWS access key ID
- **`secretAccessKey`**: AWS secret access key
- **`publicUrl`**: Base URL for accessing uploaded files (e.g., CloudFront URL)
- **`signedUrlExpiration`**: Lifetime in seconds of the signed URLs of private files (default `3600`)
- **`signedUrlCacheSize`**: How many signed URLs to keep for reuse (default `1000`, `0` signs
  every time)
- **`isDefault`**: Set as the default adapter

## The S3 client

`adapter.getClient()` returns the SDK's `S3Client` for operations KratosJs does not cover. It is
async since 5.0, because the SDK is loaded on first use:

```typescript
import { ListObjectsV2Command, type S3Client } from '@aws-sdk/client-s3';

const client = await s3Adapter.getClient<S3Client>();
await client.send(new ListObjectsV2Command({ Bucket: s3Adapter.getBucket() }));
```

Without the type argument the client is typed as KratosJs's `S3ClientLike` (`send`, `config`,
`destroy`, loosely typed). KratosJs's own type declarations do not import the SDK, so an app
without it type-checks even with `skipLibCheck: false`.

## Signed URLs

Private files are served through signed URLs. The adapter reuses a signed URL for half of its
lifetime (and at most half of the remaining life of temporary credentials, such as an IAM
role's), so a URL handed out is always valid for at least half of `signedUrlExpiration`. A list
that refreshes keeps the same image URLs, and the browser can cache the images. The cache holds
`signedUrlCacheSize` URLs (oldest dropped first); deleting a file drops its URL.

List rows get a URL for a media value and its `thumbnail` variant only (what a table cell
shows); the other variants come with their `key` and `bucket`. A record's form and view get a
URL for every variant.

## Environment Variables

```env
AWS_BUCKET_NAME=my-bucket
AWS_REGION=us-east-1
AWS_ACCESS_KEY_ID=your_access_key
AWS_SECRET_ACCESS_KEY=your_secret_key
AWS_PUBLIC_URL=https://d1234567890.cloudfront.net
```

## Multiple S3 Adapters

You can configure multiple S3 adapters for different buckets:

```typescript
const adminPanel = Panel.make('admin').mediaAdapters([
	new S3MediaAdapter({
		name: 'production-bucket',
		bucket: process.env.AWS_BUCKET_NAME,
		region: process.env.AWS_REGION,
		uploadPath: 'uploads-prod/',
		accessKeyId: process.env.AWS_ACCESS_KEY_ID,
		secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
		publicUrl: process.env.AWS_PUBLIC_URL,
		isDefault: false,
	}),
	new S3MediaAdapter({
		name: 'staging-bucket',
		bucket: process.env.AWS_STAGING_BUCKET_NAME,
		region: process.env.AWS_STAGING_REGION,
		uploadPath: 'uploads-staging/',
		accessKeyId: process.env.AWS_STAGING_ACCESS_KEY_ID,
		secretAccessKey: process.env.AWS_STAGING_SECRET_ACCESS_KEY,
		publicUrl: process.env.AWS_STAGING_PUBLIC_URL,
		isDefault: true,
	}),
]);
```

## Using in Forms

```typescript
FileUpload.make('avatar').image().disk('s3-bucket'); // Specify adapter name
```

## S3 Bucket Permissions

Make sure your S3 bucket has the following permissions:

```json
{
	"Version": "2012-10-17",
	"Statement": [
		{
			"Effect": "Allow",
			"Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"],
			"Resource": "arn:aws:s3:::your-bucket/*"
		}
	]
}
```

## Complete Example

```typescript
import { Panel, S3MediaAdapter } from '@maxal_studio/kratosjs';

const adminPanel = Panel.make('admin').mediaAdapters([
	new S3MediaAdapter({
		name: 's3-bucket',
		bucket: process.env.AWS_BUCKET_NAME as string,
		region: process.env.AWS_REGION as string,
		uploadPath: 'uploads-test/live/',
		accessKeyId: process.env.AWS_ACCESS_KEY_ID,
		secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
		publicUrl: process.env.AWS_PUBLIC_URL as string,
		isDefault: true,
	}),
]);
```
