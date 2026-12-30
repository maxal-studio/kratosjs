---
title: File Upload
---

# File Upload

The file upload field allows users to upload files.

## Basic Usage

```typescript
import { FileUpload } from '@maxal_studio/kratosjs';

FileUpload.make('avatar');
```

## Image Upload

For image uploads:

```typescript
FileUpload.make('profileImage').image();
```

## Multiple Files

Allow multiple file uploads:

```typescript
FileUpload.make('gallery').image().multiple().maxFiles(5);
```

## Accepted File Types

```typescript
FileUpload.make('document').acceptedFileTypes(['.pdf', '.doc', '.docx']);
```

## File Size Limits

Both are in kilobytes (KB):

```typescript
FileUpload.make('avatar')
	.image()
	.maxSize(5 * 1024) // 5 MB
	.minSize(1); // 1 KB
```

The form refuses other files. The server does not check these two: it limits the size of the whole upload request,
`panel.http({ uploadBodyLimit: '50mb' })` (the default). A file is sent as Base64, which makes it about a third larger.

## Storage Disk

Specify which storage adapter to use:

```typescript
FileUpload.make('avatar').image().disk('s3-bucket');
```

## Default Value

```typescript
FileUpload.make('avatar').image().default('https://example.com/default-avatar.png');
```

## Complete Example

```typescript
FileUpload.make('profileImage')
	.label('Profile Image')
	.image()
	.maxSize(5 * 1024) // KB
	.hint('Upload your profile image (max 5MB)')
	.hintIcon('Image');
```
