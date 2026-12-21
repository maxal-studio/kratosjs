/**
 * `MemoryAuthStore`: the auth store in this process's memory, for tests and local development
 * only (`start()` refuses it unless `NODE_ENV` is `development` or `test`: a restart would sign
 * everyone out, and a second instance would not see the first one's sessions). It passes the
 * same contract as the MikroORM store (`runAuthStoreContract`) and keeps its documented
 * semantics: `rotate` claims a session once and merges confirmations, `codes.put` keeps the
 * failures of an unexpired code, counter keys over 255 characters are kept as `sha256:<hex>`,
 * and `sessions.find` returns a row whatever its expiry (the guard checks it).
 */
import { createHash } from 'node:crypto';
import { MemoryRateLimitStore, type RateLimitEntry, type RateLimitStore } from '../../http/rateLimit.js';
import type { AuthStore, CodeResult, StoredIdentity, StoredSession, StoredToken } from './types.js';

const MINUTE = 60_000;
const HASHED_KEY_PREFIX = 'sha256:';
const MAX_KEY_LENGTH = 255;

interface StoredCode {
	purpose: string;
	keyHash: string;
	codeHash: string;
	expiresAt: Date;
	maxAttempts: number;
	failures: number;
}

const copySession = (s: StoredSession): StoredSession => {
	const copy: StoredSession = {
		...s,
		createdAt: new Date(s.createdAt),
		lastSeenAt: new Date(s.lastSeenAt),
		expiresAt: new Date(s.expiresAt),
		absoluteExpiresAt: new Date(s.absoluteExpiresAt),
		confirmations: { ...s.confirmations },
		data: structuredClone(s.data ?? {}),
	};
	if (s.rotatedAt) copy.rotatedAt = new Date(s.rotatedAt);
	else delete copy.rotatedAt;
	if (s.ip === undefined) delete copy.ip;
	if (s.userAgent === undefined) delete copy.userAgent;
	return copy;
};

const copyToken = (t: StoredToken): StoredToken => ({
	...t,
	abilities: [...t.abilities],
	createdAt: new Date(t.createdAt),
	lastUsedAt: t.lastUsedAt ? new Date(t.lastUsedAt) : null,
	expiresAt: t.expiresAt ? new Date(t.expiresAt) : null,
});

const copyIdentity = (i: StoredIdentity): StoredIdentity => ({ ...i, createdAt: new Date(i.createdAt) });

/** Counter keys as the MikroORM store keeps them (no two keys share an entry). */
function counterKey(key: string): string {
	if (key.length <= MAX_KEY_LENGTH && !key.startsWith(HASHED_KEY_PREFIX)) return key;
	return `${HASHED_KEY_PREFIX}${createHash('sha256').update(key).digest('hex')}`;
}

/** The counters: a {@link MemoryRateLimitStore} over hashed long keys, that can prune. */
class MemoryCounters implements RateLimitStore {
	readonly inner = new MemoryRateLimitStore();
	readonly keys = new Map<string, number>(); // stored key -> resetAt

	async increment(key: string, windowMs: number): Promise<RateLimitEntry> {
		const stored = counterKey(key);
		const entry = await this.inner.increment(stored, windowMs);
		this.keys.set(stored, entry.resetAt);
		return entry;
	}

	async get(key: string): Promise<RateLimitEntry | null> {
		return this.inner.get(counterKey(key));
	}

	async reset(key: string): Promise<void> {
		const stored = counterKey(key);
		this.keys.delete(stored);
		await this.inner.reset(stored);
	}

	async decrement(key: string): Promise<void> {
		const stored = counterKey(key);
		await this.inner.decrement(stored);
		if (!(await this.inner.get(stored))) this.keys.delete(stored);
	}

	async prune(now: Date): Promise<number> {
		let removed = 0;
		for (const [key, resetAt] of this.keys) {
			if (resetAt <= now.getTime()) {
				this.keys.delete(key);
				await this.inner.reset(key);
				removed++;
			}
		}
		return removed;
	}
}

/** An {@link AuthStore} in memory. Tests and local development only. */
export class MemoryAuthStore implements AuthStore {
	private readonly sessionRows = new Map<string, StoredSession>();
	private readonly tokenRows = new Map<string, StoredToken>();
	private readonly identityRows = new Map<string, StoredIdentity>();
	private readonly codeRows = new Map<string, StoredCode>();
	private readonly counterStore = new MemoryCounters();

	/** The stored counter keys (long keys appear hashed). For tests. */
	counterKeys(): string[] {
		return [...this.counterStore.keys.keys()];
	}

	readonly sessions: AuthStore['sessions'] = {
		create: async s => {
			if (this.sessionRows.has(s.idHash)) throw new Error('[kratosjs] A session with this id already exists.');
			const row = copySession(s);
			delete row.rotatedAt;
			this.sessionRows.set(s.idHash, row);
		},
		find: async idHash => {
			const row = this.sessionRows.get(idHash);
			return row ? copySession(row) : null;
		},
		touch: async (idHash, now, expiresAt) => {
			const row = this.sessionRows.get(idHash);
			if (!row || row.rotatedAt) return;
			if (row.lastSeenAt.getTime() >= now.getTime() - MINUTE) return;
			row.lastSeenAt = new Date(now);
			row.expiresAt = new Date(expiresAt);
		},
		update: async (idHash, patch) => {
			const row = this.sessionRows.get(idHash);
			if (!row) return;
			const next = copySession({ ...row, ...patch, idHash: row.idHash, rotatedAt: row.rotatedAt });
			this.sessionRows.set(idHash, next);
		},
		rotate: async (oldIdHash, next, graceMs) => {
			// Synchronous from here on: one rotation of a session claims it, the others see it claimed
			const old = this.sessionRows.get(oldIdHash);
			if (!old || old.rotatedAt) {
				throw new Error('[kratosjs] The session to rotate does not exist or was already rotated.');
			}
			if (this.sessionRows.has(next.idHash)) throw new Error('[kratosjs] A session with this id already exists.');
			const confirmations = { ...old.confirmations };
			for (const [method, at] of Object.entries(next.confirmations ?? {})) {
				confirmations[method] = Math.max(confirmations[method] ?? 0, at);
			}
			const successor = copySession({ ...next, absoluteExpiresAt: old.absoluteExpiresAt, confirmations });
			delete successor.rotatedAt;
			const now = Date.now();
			if (graceMs <= 0) {
				this.sessionRows.delete(oldIdHash);
			} else {
				old.rotatedAt = new Date(now);
				old.expiresAt = new Date(Math.min(old.expiresAt.getTime(), now + graceMs));
			}
			this.sessionRows.set(successor.idHash, successor);
		},
		delete: async idHash => {
			this.sessionRows.delete(idHash);
		},
		deleteForUser: async (userSource, userId, opts = {}) => {
			let removed = 0;
			for (const [key, row] of this.sessionRows) {
				if (row.userSource !== userSource || row.userId !== userId) continue;
				if (opts.guard !== undefined && row.guard !== opts.guard) continue;
				if (opts.exceptIdHash !== undefined && key === opts.exceptIdHash) continue;
				this.sessionRows.delete(key);
				removed++;
			}
			return removed;
		},
		listForUser: async (userSource, userId) =>
			[...this.sessionRows.values()]
				.filter(row => row.userSource === userSource && row.userId === userId)
				.map(copySession),
	};

	readonly tokens: AuthStore['tokens'] = {
		create: async t => {
			if (this.tokenRows.has(t.id)) throw new Error('[kratosjs] A token with this id already exists.');
			this.tokenRows.set(t.id, copyToken(t));
		},
		find: async id => {
			const row = this.tokenRows.get(id);
			return row ? copyToken(row) : null;
		},
		touch: async (id, now) => {
			const row = this.tokenRows.get(id);
			if (!row) return;
			if (row.lastUsedAt && row.lastUsedAt.getTime() >= now.getTime() - MINUTE) return;
			row.lastUsedAt = new Date(now);
		},
		delete: async id => {
			this.tokenRows.delete(id);
		},
		deleteForUser: async (userSource, userId, opts = {}) => {
			let removed = 0;
			for (const [key, row] of this.tokenRows) {
				if (row.userSource !== userSource || row.userId !== userId) continue;
				if (opts.guard !== undefined && row.guard !== opts.guard) continue;
				this.tokenRows.delete(key);
				removed++;
			}
			return removed;
		},
		listForUser: async (userSource, userId) =>
			[...this.tokenRows.values()]
				.filter(row => row.userSource === userSource && row.userId === userId)
				.map(copyToken),
		countForUser: async (userSource, userId) =>
			[...this.tokenRows.values()].filter(row => row.userSource === userSource && row.userId === userId).length,
	};

	readonly identities: AuthStore['identities'] = {
		find: async (userSource, provider, subject) => {
			const row = this.identityRows.get(JSON.stringify([userSource, provider, subject]));
			return row ? copyIdentity(row) : null;
		},
		create: async i => {
			const key = JSON.stringify([i.userSource, i.provider, i.subject]);
			if (this.identityRows.has(key)) throw new Error('[kratosjs] This identity is already linked.');
			this.identityRows.set(key, copyIdentity(i));
		},
		listForUser: async (userSource, userId) =>
			[...this.identityRows.values()]
				.filter(row => row.userSource === userSource && row.userId === userId)
				.map(copyIdentity),
		delete: async (userSource, provider, subject) => {
			this.identityRows.delete(JSON.stringify([userSource, provider, subject]));
		},
		deleteForUser: async (userSource, userId) => {
			let removed = 0;
			for (const [key, row] of this.identityRows) {
				if (row.userSource === userSource && row.userId === userId) {
					this.identityRows.delete(key);
					removed++;
				}
			}
			return removed;
		},
	};

	readonly codes: AuthStore['codes'] = {
		put: async c => {
			const key = JSON.stringify([c.purpose, c.keyHash]);
			const existing = this.codeRows.get(key);
			// A new code buys no new guesses while the one it replaces has not expired
			const failures = existing && existing.expiresAt.getTime() > Date.now() ? existing.failures : 0;
			this.codeRows.set(key, { ...c, expiresAt: new Date(c.expiresAt), failures });
		},
		consume: async (purpose, keyHash, codeHash, now): Promise<CodeResult> => {
			const key = JSON.stringify([purpose, keyHash]);
			const row = this.codeRows.get(key);
			if (!row) return 'missing';
			if (row.failures >= row.maxAttempts) return 'locked';
			if (row.expiresAt.getTime() <= now.getTime()) return 'expired';
			if (row.codeHash === codeHash) {
				this.codeRows.delete(key);
				return 'ok';
			}
			row.failures += 1;
			return 'wrong';
		},
	};

	get counters(): RateLimitStore {
		return this.counterStore;
	}

	async prune(now: Date): Promise<{ sessions: number; tokens: number; codes: number; counters: number }> {
		const at = now.getTime();
		let sessions = 0;
		for (const [key, row] of this.sessionRows) {
			if (row.expiresAt.getTime() <= at || row.absoluteExpiresAt.getTime() <= at) {
				this.sessionRows.delete(key);
				sessions++;
			}
		}
		let tokens = 0;
		for (const [key, row] of this.tokenRows) {
			if (row.expiresAt && row.expiresAt.getTime() <= at) {
				this.tokenRows.delete(key);
				tokens++;
			}
		}
		let codes = 0;
		for (const [key, row] of this.codeRows) {
			if (row.expiresAt.getTime() <= at) {
				this.codeRows.delete(key);
				codes++;
			}
		}
		const counters = await this.counterStore.prune(now);
		return { sessions, tokens, codes, counters };
	}
}
