/**
 * The auth store contract (KratosJs 5.0 guards). Implemented by the MikroORM store
 * (`./mikroOrm/`) and by `MemoryAuthStore` (tests only). Design and rules:
 * docs/plans/2026-12-21-issues-plan.md, section 3. Every user is addressed as
 * `(userSource, userId)`: two user sources may hold the same id.
 *
 * Hashes are keyed (HMAC with a key derived from the panel secret), never plain sha256,
 * so a database write alone cannot mint a session or a token.
 */
import type { RateLimitStore } from '../../http/rateLimit.js';

export type SessionStage = 'active' | 'pending' | 'flow'; // pending = challenge; flow = OAuth/link

export interface StoredSession {
	idHash: string; // HMAC(deriveKey('auth:sessions'), id)
	guard: string;
	userSource: string;
	userId: string | null; // null for an OAuth sign-in flow
	stage: SessionStage;
	createdAt: Date;
	lastSeenAt: Date;
	expiresAt: Date;
	absoluteExpiresAt: Date;
	confirmations: Record<string, number>; // method -> epoch ms of the last fresh-auth
	ip?: string;
	userAgent?: string;
	data: Record<string, unknown>; // pending challenges, afterAuthenticate output, flow state
	/**
	 * Set by `sessions.rotate()` on the old row (absent otherwise): the old id works only until
	 * its shortened `expiresAt` (the grace), and the store never rotates or touches it again.
	 */
	rotatedAt?: Date;
}

export interface StoredToken {
	id: string; // random, public part of the token
	guard: string;
	userSource: string;
	userId: string;
	name: string;
	secretHash: string; // HMAC(deriveKey('auth:tokens'), secret)
	abilities: string[]; // default []
	createdAt: Date;
	lastUsedAt: Date | null;
	expiresAt: Date | null;
}

export interface StoredIdentity {
	userSource: string;
	provider: string;
	subject: string; // unique (userSource, provider, subject)
	userId: string;
	emailAtLink: string | null;
	createdAt: Date;
}

export type CodeResult = 'ok' | 'wrong' | 'expired' | 'locked' | 'missing';

export interface AuthStore {
	sessions: {
		create(s: StoredSession): Promise<void>;
		find(idHash: string): Promise<StoredSession | null>;
		touch(idHash: string, now: Date, expiresAt: Date): Promise<void>; // conditional: only if lastSeenAt < now - 60s and not rotated
		update(idHash: string, patch: Partial<StoredSession>): Promise<void>;
		// keeps absoluteExpiresAt, confirmations; atomic: of parallel rotations of one session one
		// succeeds, the others throw (a rotated or missing session is refused)
		rotate(oldIdHash: string, next: StoredSession, graceMs: number): Promise<void>;
		delete(idHash: string): Promise<void>;
		deleteForUser(
			userSource: string,
			userId: string,
			opts?: { guard?: string; exceptIdHash?: string },
		): Promise<number>;
		listForUser(userSource: string, userId: string): Promise<StoredSession[]>;
	};
	tokens: {
		create(t: StoredToken): Promise<void>;
		find(id: string): Promise<StoredToken | null>;
		touch(id: string, now: Date): Promise<void>; // conditional, at most once a minute
		delete(id: string): Promise<void>;
		deleteForUser(userSource: string, userId: string, opts?: { guard?: string }): Promise<number>;
		listForUser(userSource: string, userId: string): Promise<StoredToken[]>;
		countForUser(userSource: string, userId: string): Promise<number>;
	};
	identities: {
		find(userSource: string, provider: string, subject: string): Promise<StoredIdentity | null>;
		create(i: StoredIdentity): Promise<void>; // throws on duplicate
		listForUser(userSource: string, userId: string): Promise<StoredIdentity[]>;
		delete(userSource: string, provider: string, subject: string): Promise<void>;
		deleteForUser(userSource: string, userId: string): Promise<number>;
	};
	codes: {
		put(c: {
			purpose: string;
			keyHash: string;
			codeHash: string;
			expiresAt: Date;
			maxAttempts: number;
		}): Promise<void>; // replaces, keeps the cumulative failure count
		consume(purpose: string, keyHash: string, codeHash: string, now: Date): Promise<CodeResult>; // atomic
	};
	counters: RateLimitStore; // database-backed: auth-critical limits survive restarts and instances
	/**
	 * Delete everything of a user (sessions of every stage, tokens, identities) in one call:
	 * one transaction on SQL, sessions first on MongoDB (no transactions), so a failure never
	 * leaves a token or an identity of a user whose sessions are gone half done (G2).
	 */
	deleteUser(userSource: string, userId: string): Promise<{ sessions: number; tokens: number; identities: number }>;
	prune(now: Date): Promise<{ sessions: number; tokens: number; codes: number }>;
}
