import { randomBytes } from 'node:crypto';

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'; // Crockford base32, lower case

/**
 * A job id: 26 characters, 10 of time (milliseconds) then 16 random, so ids sort by
 * creation time and never collide across processes.
 */
export function newJobId(now = Date.now()): string {
	let time = '';
	let t = now;
	for (let i = 0; i < 10; i++) {
		time = ALPHABET[t % 32] + time;
		t = Math.floor(t / 32);
	}
	const bytes = randomBytes(16);
	let rand = '';
	for (let i = 0; i < 16; i++) rand += ALPHABET[bytes[i] % 32];
	return time + rand;
}

/** A random token that fences a claim: writes by an older claim of the same job match nothing. */
export function newClaimToken(): string {
	return randomBytes(12).toString('base64url');
}
