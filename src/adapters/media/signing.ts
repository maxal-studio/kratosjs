import { createHmac, randomBytes, timingSafeEqual } from 'crypto';

/**
 * HMAC-SHA256 signer for media tokens (upload receipts and private-file URLs).
 * Signatures are base64url; verification is constant-time.
 */
export class MediaSigner {
	private readonly key: Buffer;
	/** Keys of previous secrets: still accepted by {@link verify} (secret rotation). */
	private readonly previous: Buffer[];

	constructor(secret: string | Buffer, previous: Array<string | Buffer> = []) {
		const toKey = (value: string | Buffer) => {
			if (!value || (typeof value === 'string' && value.length < 16)) {
				throw new Error('[kratosjs] A media signing secret needs at least 16 characters.');
			}
			return Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8');
		};
		this.key = toKey(secret);
		this.previous = previous.map(toKey);
	}

	/** A signer with a random per-process secret (tokens die with the process). */
	static random(): MediaSigner {
		return new MediaSigner(randomBytes(32));
	}

	/**
	 * Derive a purpose-bound signer from the app secret (`auth({ secret })`, as in 4.x), or from
	 * `[current, ...previous]`: it signs with the current one and verifies with each.
	 */
	static derive(appSecret: string | readonly string[], purpose: string): MediaSigner {
		const secrets = typeof appSecret === 'string' ? [appSecret] : [...appSecret];
		const keys = secrets.map(secret => createHmac('sha256', secret).update(`kratosjs:${purpose}`).digest());
		return new MediaSigner(keys[0], keys.slice(1));
	}

	sign(payload: string): string {
		return MediaSigner.mac(this.key, payload);
	}

	verify(payload: string, signature: string | undefined | null): boolean {
		if (typeof signature !== 'string' || signature.length === 0) return false;
		const given = Buffer.from(signature);
		let ok = false;
		for (const key of [this.key, ...this.previous]) {
			const expected = Buffer.from(MediaSigner.mac(key, payload));
			if (expected.length === given.length && timingSafeEqual(expected, given)) ok = true;
		}
		return ok;
	}

	private static mac(key: Buffer, payload: string): string {
		return createHmac('sha256', key).update(payload).digest('base64url');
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
