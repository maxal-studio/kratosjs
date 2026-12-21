import { hash as bcryptHash, compare as bcryptCompare } from 'bcryptjs';

/**
 * Hash a plaintext password. Produces a bcrypt `$2b$` hash, compatible with the
 * native `bcrypt` package, so hashes stay interchangeable across apps and seeders.
 * A password over 72 bytes is refused (bcrypt would ignore the rest).
 *
 * @param plain - The plaintext password.
 * @param rounds - Cost factor (salt rounds). Defaults to 12.
 */
export async function hashPassword(plain: string, rounds = 12): Promise<string> {
	if (Buffer.byteLength(plain, 'utf8') > 72) {
		throw new Error('[kratosjs] hashPassword: a password over 72 bytes cannot be hashed with bcrypt.');
	}
	return bcryptHash(plain, rounds);
}

/**
 * Verify a plaintext password against a bcrypt hash. Returns false (never throws)
 * when either input is missing or the hash is malformed.
 *
 * @param plain - The plaintext password supplied at login.
 * @param hash - The stored bcrypt hash.
 */
export async function verifyPassword(plain: string, hash: string | undefined | null): Promise<boolean> {
	if (!plain || !hash) {
		return false;
	}
	try {
		return await bcryptCompare(plain, hash);
	} catch {
		return false;
	}
}
