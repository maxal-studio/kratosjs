// Media Adapter exports
export { MediaAdapter, isSafeMediaKey, normalizeMediaPath } from './MediaAdapter';
export type {
	MediaUploadResult,
	MediaUploadOptions,
	MediaDeleteOptions,
	MediaUrlOptions,
	ResolveMediaOptions,
	MediaFormatContext,
	ResolvedMediaValue,
} from './MediaAdapter';

export { S3MediaAdapter } from './S3MediaAdapter';
export type { S3MediaAdapterConfig, S3ClientLike } from './S3MediaAdapter';

export { LocalMediaAdapter, LOCAL_PRIVATE_PREFIX } from './LocalMediaAdapter';
export type { LocalMediaAdapterConfig } from './LocalMediaAdapter';

export { MediaSigner, issueUploadReceipt, verifyUploadReceipt, UPLOAD_RECEIPT_TTL_SECONDS } from './signing';
