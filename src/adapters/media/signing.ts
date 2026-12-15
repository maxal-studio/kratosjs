import { createHmac, randomBytes, timingSafeEqual } from 'crypto';

/**
 * HMAC-SHA256 signer for media tokens (upload receipts and private-file URLs).
 * Signatures are base64url; verification is constant-time.
 */
export class MediaSigner {
	private readonly key: Buffer;

	constructor(secret: string | Buffer) {
		if (!secret || (typeof secret === 'string' && secret.length < 16)) {
			throw new Error('[kratosjs] A media signing secret needs at least 16 characters.');
		}
		this.key = Buffer.isBuffer(secret) ? secret : Buffer.from(secret, 'utf8');
	}

	/** A signer with a random per-process secret (tokens die with the process). */
	static random(): MediaSigner {
		return new MediaSigner(randomBytes(32));
	}

	/** Derive a purpose-bound signer from an app secret (e.g. the JWT secret). */
	static derive(appSecret: string, purpose: string): MediaSigner {
		return new MediaSigner(createHmac('sha256', appSecret).update(`kratosjs:${purpose}`).digest());
	}

	sign(payload: string): string {
		return createHmac('sha256', this.key).update(payload).digest('base64url');
	}

	verify(payload: string, signature: string | undefined | null): boolean {
		if (typeof signature !== 'string' || signature.length === 0) return false;
		const expected = Buffer.from(this.sign(payload));
		const given = Buffer.from(signature);
		return expected.length === given.length && timingSafeEqual(expected, given);
	}
}

/** Seconds since the epoch. */
export function nowSeconds(): number {
	return Math.floor(Date.now() / 1000);
}

/** Default lifetime of an upload receipt: long enough for a long edit session. */
export const UPLOAD_RECEIPT_TTL_SECONDS = 24 * 60 * 60;

function receiptPayload(userId: string, bucket: string, key: string, expires: number): string {
	return ['upload-receipt', userId, bucket, key, String(expires)].join('\n');
}

/**
 * Issue an upload receipt: proof that `userId` uploaded `key` to `bucket`. The media
 * delete routes accept a delete without an access-check hook only with a valid receipt,
 * so a signed-in user can remove a file they just uploaded, but not arbitrary keys.
 */
export function issueUploadReceipt(
	signer: MediaSigner,
	input: { userId?: string | number | null; bucket: string; key: string; ttlSeconds?: number },
): string {
	const expires = nowSeconds() + (input.ttlSeconds ?? UPLOAD_RECEIPT_TTL_SECONDS);
	const userId = input.userId == null ? '' : String(input.userId);
	return `${expires}.${signer.sign(receiptPayload(userId, input.bucket, input.key, expires))}`;
}

/** Check an upload receipt for this user, bucket and key. */
export function verifyUploadReceipt(
	signer: MediaSigner,
	receipt: unknown,
	input: { userId?: string | number | null; bucket: string; key: string },
): boolean {
	if (typeof receipt !== 'string') return false;
	const dot = receipt.indexOf('.');
	if (dot <= 0) return false;
	const expires = Number(receipt.slice(0, dot));
	if (!Number.isInteger(expires) || expires < nowSeconds()) return false;
	const userId = input.userId == null ? '' : String(input.userId);
	return signer.verify(receiptPayload(userId, input.bucket, input.key, expires), receipt.slice(dot + 1));
}
