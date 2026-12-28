/**
 * The auth store on the app's database, through MikroORM (SQL and MongoDB). Every call works on
 * its own fork of the EntityManager (no identity map shared with the request), and the
 * operations that must not race are single conditional statements:
 *
 * - `sessions.touch` / `tokens.touch`: `update … where last_seen_at < now - 60 s` (never a rotated session);
 * - `codes.consume`: the right code is a conditional `delete` (one caller gets `ok`), a wrong
 *   one a conditional increment of `failures` (never past `maxAttempts`);
 * - `counters.increment`: an atomic `hits = hits + 1` (`$inc` on MongoDB);
 * - `sessions.rotate`: the old row is claimed by a conditional update (`rotated_at is null`), so
 *   of parallel rotations of one session exactly one makes a successor.
 *
 * Lookups compare the keys again in JavaScript: a MySQL table made by `updateSchema` (not by
 * the auth migration, which makes them `utf8mb4_bin`) compares strings without case or accents.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { raw, UniqueConstraintViolationException, type EntityManager, type MikroORM } from '@mikro-orm/core';
import type { RateLimitEntry, RateLimitStore } from '../../../http/rateLimit.js';
import type { AuthStore, CodeResult, StoredIdentity, StoredSession, StoredToken } from '../types.js';
import { AUTH_TABLE } from './schema.js';

export interface MikroOrmAuthStoreOptions {
	/** Rows `prune()` deletes per statement. Default 5000. */
	pruneBatchSize?: number;
}

/** What `prune()` removed. `counters` is in addition to the `AuthStore` contract. */
export interface AuthStorePruneResult {
	sessions: number;
	tokens: number;
	codes: number;
	counters: number;
}

type EntityName = keyof typeof AUTH_TABLE;

/** At most one write a minute for `touch`. */
/** A read replica can lag: a session or token that just ended must not look alive. */
const FROM_PRIMARY = { connectionType: 'write' } as const;
const TOUCH_INTERVAL_MS = 60_000;
/** Retries of an operation that lost a race (another instance changed the row in between). */
const RACE_RETRIES = 10;
/** Counter keys longer than the column are stored by their hash. */
const MAX_KEY_LENGTH = AUTH_TABLE.KratosAuthCounter.columns[0].length!;
const HASHED_KEY_PREFIX = 'sha256:';

const json = (value: unknown): string => JSON.stringify(value ?? {});
const parse = <T>(value: unknown, fallback: T): T => {
	if (typeof value !== 'string') return (value as T) ?? fallback;
	try {
		return JSON.parse(value) as T;
	} catch {
		return fallback;
	}
};
const date = (value: unknown): Date => (value instanceof Date ? value : new Date(value as any));
const optionalDate = (value: unknown): Date | null => (value === null || value === undefined ? null : date(value));

function sameHash(a: string, b: string): boolean {
	const left = Buffer.from(a);
	const right = Buffer.from(b);
	return left.length === right.length && timingSafeEqual(left, right);
}

export class MikroOrmAuthStore implements AuthStore {
	private readonly getOrm: () => MikroORM;
	private readonly batchSize: number;
	private resolved?: { orm: MikroORM; classes: Record<EntityName, any>; mongo: boolean };

	/**
	 * @param orm - The MikroORM instance, or a function that returns it (the panel's ORM is
	 *   built at `start()`, after the store).
	 */
	constructor(orm: MikroORM | (() => MikroORM), options: MikroOrmAuthStoreOptions = {}) {
		this.getOrm = typeof orm === 'function' ? (orm as () => MikroORM) : () => orm;
		const batch = options.pruneBatchSize ?? 5000;
		if (!Number.isInteger(batch) || batch < 1) {
			throw new Error('[kratosjs] MikroOrmAuthStore: pruneBatchSize must be a positive integer.');
		}
		this.batchSize = batch;
	}

	/** The entity classes of the current ORM (looked up by name: the app may have built it). */
	private context() {
		const orm = this.getOrm();
		if (this.resolved?.orm !== orm) {
			const classes = {} as Record<EntityName, any>;
			const metadata = [...orm.getMetadata()];
			for (const name of Object.keys(AUTH_TABLE) as EntityName[]) {
				const meta = metadata.find(m => m.className === name);
				if (!meta) {
					throw new Error(
						`[kratosjs] The ORM has no ${name} entity: add authEntities() to its entities (see docs/modules/auth-store.md).`,
					);
				}
				classes[name] = meta.class;
			}
			const mongo = orm.config.getDriver().constructor.name.includes('Mongo');
			this.resolved = { orm, classes, mongo };
		}
		return this.resolved;
	}

	private em(): EntityManager {
		return this.context().orm.em.fork({ clear: true, useContext: false });
	}

	private entity(name: EntityName): any {
		return this.context().classes[name];
	}

	/** `field = field + 1` for an update (`$inc` on MongoDB). */
	private increment(em: EntityManager, field: 'hits' | 'failures', by = 1): Record<string, unknown> {
		if (this.context().mongo) return { $inc: { [field]: by } };
		const column = (em.getPlatform() as any).quoteIdentifier(field);
		return { [field]: raw(`${column} ${by < 0 ? '-' : '+'} ${Math.abs(by)}`) };
	}

	private async deleteInBatches(name: EntityName, where: Record<string, unknown>): Promise<number> {
		const entity = this.entity(name);
		const pk = this.context().mongo ? '_id' : AUTH_TABLE[name].primary === 'auto' ? 'id' : AUTH_TABLE[name].primary;
		let total = 0;
		for (;;) {
			const em = this.em();
			const rows: any[] = await em.find(entity, where, { fields: [pk] as any, limit: this.batchSize });
			if (rows.length === 0) break;
			// Delete by key AND still expired: a row renewed since the select (a counter whose
			// window restarted, a code put again) stays
			total += await em.nativeDelete(entity, { $and: [{ [pk]: { $in: rows.map(row => row[pk]) } }, where] });
			if (rows.length < this.batchSize) break;
		}
		return total;
	}

	// ---------------------------------------------------------------- sessions

	private toSession(row: any): StoredSession {
		const session: StoredSession = {
			idHash: row.idHash,
			guard: row.guard,
			userSource: row.userSource,
			userId: row.userId ?? null,
			stage: row.stage,
			createdAt: date(row.createdAt),
			lastSeenAt: date(row.lastSeenAt),
			expiresAt: date(row.expiresAt),
			absoluteExpiresAt: date(row.absoluteExpiresAt),
			confirmations: parse(row.confirmations, {}),
			data: parse(row.data, {}),
		};
		if (row.ip !== null && row.ip !== undefined) session.ip = row.ip;
		if (row.userAgent !== null && row.userAgent !== undefined) session.userAgent = row.userAgent;
		if (row.rotatedAt !== null && row.rotatedAt !== undefined) session.rotatedAt = date(row.rotatedAt);
		return session;
	}

	private sessionRow(s: Partial<StoredSession>): Record<string, unknown> {
		const row: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(s)) {
			if (value === undefined) continue;
			row[key] = key === 'confirmations' || key === 'data' ? json(value) : value;
		}
		if ('ip' in s && s.ip === undefined) row.ip = null;
		if ('userAgent' in s && s.userAgent === undefined) row.userAgent = null;
		if ('rotatedAt' in s && s.rotatedAt === undefined) row.rotatedAt = null;
		return row;
	}

	readonly sessions: AuthStore['sessions'] = {
		create: async s => {
			await this.em().insert(this.entity('KratosSession'), {
				ip: null,
				userAgent: null,
				rotatedAt: null,
				...this.sessionRow(s),
			});
		},
		find: async idHash => {
			const row: any = await this.em().findOne(this.entity('KratosSession'), { idHash }, FROM_PRIMARY);
			return row && row.idHash === idHash ? this.toSession(row) : null;
		},
		touch: async (idHash, now, expiresAt) => {
			// A rotated row keeps the end of its grace: a touch must not make the old id live again
			await this.em().nativeUpdate(
				this.entity('KratosSession'),
				{ idHash, rotatedAt: null, lastSeenAt: { $lt: new Date(now.getTime() - TOUCH_INTERVAL_MS) } },
				{ lastSeenAt: now, expiresAt },
			);
		},
		update: async (idHash, patch) => {
			const { idHash: _ignored, ...rest } = patch;
			const row = this.sessionRow(rest);
			if (Object.keys(row).length === 0) return;
			await this.em().nativeUpdate(this.entity('KratosSession'), { idHash }, row);
		},
		rotate: async (oldIdHash, next, graceMs) => {
			const entity = this.entity('KratosSession');
			const refused = () =>
				new Error('[kratosjs] sessions.rotate: the session does not exist or was already rotated.');
			const read = async (em: EntityManager): Promise<StoredSession> => {
				const old: any = await em.findOne(entity, { idHash: oldIdHash }, FROM_PRIMARY);
				if (!old || old.idHash !== oldIdHash || (old.rotatedAt !== null && old.rotatedAt !== undefined)) {
					throw refused();
				}
				return this.toSession(old);
			};
			const successor = (current: StoredSession) => {
				const confirmations = { ...current.confirmations };
				for (const [method, at] of Object.entries(next.confirmations ?? {})) {
					confirmations[method] = Math.max(confirmations[method] ?? 0, at);
				}
				return {
					ip: null,
					userAgent: null,
					...this.sessionRow({ ...next, absoluteExpiresAt: current.absoluteExpiresAt, confirmations }),
					rotatedAt: null,
				};
			};
			// One conditional statement claims the old row: of parallel rotations, one wins
			const claim = async (em: EntityManager, current: StoredSession): Promise<boolean> => {
				const unrotated = { idHash: oldIdHash, rotatedAt: null };
				if (graceMs <= 0) return (await em.nativeDelete(entity, unrotated)) === 1;
				const at = new Date();
				const until = new Date(Math.min(current.expiresAt.getTime(), at.getTime() + graceMs));
				// The old id keeps working for parallel requests until the grace ends
				return (await em.nativeUpdate(entity, unrotated, { rotatedAt: at, expiresAt: until })) === 1;
			};
			if (this.context().mongo) {
				// MongoDB without a replica set has no transactions: the new row is written first
				// and taken back when the claim fails, so a failure leaves the old session as it was
				const em = this.em();
				const current = await read(em);
				await em.insert(entity, successor(current));
				if (!(await claim(em, current))) {
					await em.nativeDelete(entity, { idHash: next.idHash });
					throw refused();
				}
				return;
			}
			// SQL: the claim locks the old row first; a parallel rotation waits for this
			// transaction, then finds the row rotated (or gone) and rolls back
			await this.em().transactional(async em => {
				const current = await read(em);
				if (!(await claim(em, current))) throw refused();
				await em.insert(entity, successor(current));
			});
		},
		delete: async idHash => {
			await this.em().nativeDelete(this.entity('KratosSession'), { idHash });
		},
		deleteForUser: async (userSource, userId, opts = {}) => {
			const where: Record<string, unknown> = { userSource, userId };
			if (opts.guard !== undefined) where.guard = opts.guard;
			if (opts.exceptIdHash !== undefined) where.idHash = { $ne: opts.exceptIdHash };
			return this.em().nativeDelete(this.entity('KratosSession'), where);
		},
		listForUser: async (userSource, userId) => {
			const rows = await this.em().find(
				this.entity('KratosSession'),
				{ userSource, userId },
				{ orderBy: { createdAt: 'asc' } as any },
			);
			return rows
				.filter((row: any) => row.userSource === userSource && row.userId === userId)
				.map(row => this.toSession(row));
		},
	};

	// ---------------------------------------------------------------- tokens

	private toToken(row: any): StoredToken {
		return {
			id: row.tokenId,
			guard: row.guard,
			userSource: row.userSource,
			userId: row.userId,
			name: row.name,
			secretHash: row.secretHash,
			abilities: parse(row.abilities, []),
			createdAt: date(row.createdAt),
			lastUsedAt: optionalDate(row.lastUsedAt),
			expiresAt: optionalDate(row.expiresAt),
		};
	}

	readonly tokens: AuthStore['tokens'] = {
		create: async t => {
			const { id, abilities, ...rest } = t;
			await this.em().insert(this.entity('KratosAccessToken'), {
				...rest,
				tokenId: id,
				abilities: JSON.stringify(abilities ?? []),
				lastUsedAt: t.lastUsedAt ?? null,
				expiresAt: t.expiresAt ?? null,
			});
		},
		find: async id => {
			const row: any = await this.em().findOne(this.entity('KratosAccessToken'), { tokenId: id }, FROM_PRIMARY);
			return row && row.tokenId === id ? this.toToken(row) : null;
		},
		touch: async (id, now) => {
			await this.em().nativeUpdate(
				this.entity('KratosAccessToken'),
				{
					tokenId: id,
					$or: [{ lastUsedAt: null }, { lastUsedAt: { $lt: new Date(now.getTime() - TOUCH_INTERVAL_MS) } }],
				},
				{ lastUsedAt: now },
			);
		},
		delete: async id => {
			await this.em().nativeDelete(this.entity('KratosAccessToken'), { tokenId: id });
		},
		deleteForUser: async (userSource, userId, opts = {}) => {
			const where: Record<string, unknown> = { userSource, userId };
			if (opts.guard !== undefined) where.guard = opts.guard;
			return this.em().nativeDelete(this.entity('KratosAccessToken'), where);
		},
		listForUser: async (userSource, userId) => {
			const rows = await this.em().find(
				this.entity('KratosAccessToken'),
				{ userSource, userId },
				{ orderBy: { createdAt: 'asc' } as any },
			);
			return rows
				.filter((row: any) => row.userSource === userSource && row.userId === userId)
				.map(row => this.toToken(row));
		},
		countForUser: async (userSource, userId) => {
			return this.em().count(this.entity('KratosAccessToken'), { userSource, userId }, FROM_PRIMARY);
		},
	};

	// ---------------------------------------------------------------- identities

	private toIdentity(row: any): StoredIdentity {
		return {
			userSource: row.userSource,
			provider: row.provider,
			subject: row.subject,
			userId: row.userId,
			emailAtLink: row.emailAtLink ?? null,
			createdAt: date(row.createdAt),
		};
	}

	readonly identities: AuthStore['identities'] = {
		find: async (userSource, provider, subject) => {
			const row: any = await this.em().findOne(
				this.entity('KratosIdentity'),
				{ userSource, provider, subject },
				FROM_PRIMARY,
			);
			const same = row && row.userSource === userSource && row.provider === provider && row.subject === subject;
			return same ? this.toIdentity(row) : null;
		},
		create: async i => {
			// A duplicate (userSource, provider, subject) throws the ORM's unique-constraint error
			await this.em().insert(this.entity('KratosIdentity'), { ...i, emailAtLink: i.emailAtLink ?? null });
		},
		listForUser: async (userSource, userId) => {
			const rows = await this.em().find(
				this.entity('KratosIdentity'),
				{ userSource, userId },
				{ orderBy: { createdAt: 'asc' } as any },
			);
			return rows
				.filter((row: any) => row.userSource === userSource && row.userId === userId)
				.map(row => this.toIdentity(row));
		},
		delete: async (userSource, provider, subject) => {
			await this.em().nativeDelete(this.entity('KratosIdentity'), { userSource, provider, subject });
		},
		deleteForUser: async (userSource, userId) => {
			return this.em().nativeDelete(this.entity('KratosIdentity'), { userSource, userId });
		},
	};

	// ---------------------------------------------------------------- a user's rows at once

	/**
	 * Delete a user's sessions, tokens and identities. SQL: one transaction (all or nothing).
	 * MongoDB (no transactions without a replica set): sessions first, then tokens, then
	 * identities, so a failure part way never leaves a live session behind.
	 */
	async deleteUser(
		userSource: string,
		userId: string,
	): Promise<{ sessions: number; tokens: number; identities: number }> {
		const where = { userSource, userId };
		const run = async (em: EntityManager) => ({
			sessions: await em.nativeDelete(this.entity('KratosSession'), where),
			tokens: await em.nativeDelete(this.entity('KratosAccessToken'), where),
			identities: await em.nativeDelete(this.entity('KratosIdentity'), where),
		});
		if (this.context().mongo) return run(this.em());
		return this.em().transactional(em => run(em));
	}

	// ---------------------------------------------------------------- one-time codes

	readonly codes: AuthStore['codes'] = {
		put: async c => {
			const entity = this.entity('KratosAuthCode');
			const key = { purpose: c.purpose, keyHash: c.keyHash };
			for (let attempt = 0; attempt < RACE_RETRIES; attempt++) {
				const em = this.em();
				const row: any = await em.findOne(entity, key, FROM_PRIMARY);
				if (!row) {
					try {
						await em.insert(entity, { ...c, failures: 0 });
						return;
					} catch (error) {
						if (error instanceof UniqueConstraintViolationException) continue; // put at the same time
						throw error;
					}
				}
				// The failures of a code that is still valid stay (a new code does not buy new
				// guesses); a code that expired starts over
				const failures = date(row.expiresAt).getTime() > Date.now() ? row.failures : 0;
				const changed = await em.nativeUpdate(
					entity,
					{ ...key, failures: row.failures },
					{ codeHash: c.codeHash, expiresAt: c.expiresAt, maxAttempts: c.maxAttempts, failures },
				);
				if (changed === 1) return;
			}
			throw new Error('[kratosjs] codes.put: the code kept changing under this write; try again.');
		},
		consume: async (purpose, keyHash, codeHash, now): Promise<CodeResult> => {
			const entity = this.entity('KratosAuthCode');
			const key = { purpose, keyHash };
			for (let attempt = 0; attempt < RACE_RETRIES; attempt++) {
				const em = this.em();
				const row: any = await em.findOne(entity, key, FROM_PRIMARY);
				if (!row || row.purpose !== purpose || row.keyHash !== keyHash) return 'missing';
				if (row.failures >= row.maxAttempts) return 'locked';
				if (date(row.expiresAt).getTime() <= now.getTime()) return 'expired';
				// The row as read: a code replaced in between is looked at again, not counted against
				const live = {
					...key,
					codeHash: row.codeHash,
					expiresAt: { $gt: now },
					failures: { $lt: row.maxAttempts },
				};
				if (sameHash(row.codeHash, codeHash)) {
					// One caller deletes the row: the others find it gone ('missing')
					const deleted = await em.nativeDelete(entity, live);
					if (deleted === 1) return 'ok';
				} else {
					const counted = await em.nativeUpdate(entity, live, this.increment(em, 'failures') as any);
					if (counted === 1) return 'wrong';
				}
				// The row changed in between (consumed, locked, replaced): look again
			}
			throw new Error('[kratosjs] codes.consume: the code kept changing under this check; try again.');
		},
	};

	// ---------------------------------------------------------------- counters

	/**
	 * The stored key: a key longer than the column, or one that could pass for a hashed key
	 * (`sha256:…`), is stored as `sha256:<hex>` of it, so no two keys share a row.
	 */
	private counterKey(key: string): string {
		if (key.length <= MAX_KEY_LENGTH && !key.startsWith(HASHED_KEY_PREFIX)) return key;
		return `${HASHED_KEY_PREFIX}${createHash('sha256').update(key).digest('hex')}`;
	}

	readonly counters: RateLimitStore = {
		increment: async (rawKey, windowMs): Promise<RateLimitEntry> => {
			const entity = this.entity('KratosAuthCounter');
			const key = this.counterKey(rawKey);
			for (let attempt = 0; attempt < RACE_RETRIES; attempt++) {
				const em = this.em();
				const now = new Date();
				// An open window: one more hit
				const counted = await em.nativeUpdate(
					entity,
					{ key, expiresAt: { $gt: now } },
					this.increment(em, 'hits') as any,
				);
				if (counted === 1) {
					const row: any = await this.em().findOne(entity, { key }, FROM_PRIMARY);
					if (row) return { count: row.hits, resetAt: date(row.expiresAt).getTime() };
					continue; // reset in between
				}
				const resetAt = new Date(now.getTime() + windowMs);
				// A closed window: start a new one (one caller wins, the others count in it)
				const restarted = await em.nativeUpdate(
					entity,
					{ key, expiresAt: { $lte: now } },
					{ hits: 1, expiresAt: resetAt },
				);
				if (restarted === 1) return { count: 1, resetAt: resetAt.getTime() };
				try {
					await em.insert(entity, { key, hits: 1, expiresAt: resetAt });
					return { count: 1, resetAt: resetAt.getTime() };
				} catch (error) {
					if (!(error instanceof UniqueConstraintViolationException)) throw error;
					// Another request made the window first: count in it
				}
			}
			throw new Error('[kratosjs] counters.increment: the counter kept changing under this write; try again.');
		},
		get: async rawKey => {
			const where = { key: this.counterKey(rawKey) };
			const row: any = await this.em().findOne(this.entity('KratosAuthCounter'), where, FROM_PRIMARY);
			if (!row) return null;
			const resetAt = date(row.expiresAt).getTime();
			if (resetAt <= Date.now() || row.hits <= 0) return null;
			return { count: row.hits, resetAt };
		},
		reset: async rawKey => {
			await this.em().nativeDelete(this.entity('KratosAuthCounter'), { key: this.counterKey(rawKey) });
		},
		decrement: async rawKey => {
			const entity = this.entity('KratosAuthCounter');
			const key = this.counterKey(rawKey);
			const em = this.em();
			await em.nativeUpdate(
				entity,
				{ key, expiresAt: { $gt: new Date() }, hits: { $gt: 0 } },
				this.increment(em, 'hits', -1) as any,
			);
			await em.nativeDelete(entity, { key, hits: { $lte: 0 } });
		},
	};

	// ---------------------------------------------------------------- prune

	/** Delete what expired by `now`: sessions (any stage), tokens, codes and counters, in batches. */
	async prune(now: Date): Promise<AuthStorePruneResult> {
		const sessions = await this.deleteInBatches('KratosSession', {
			$or: [{ expiresAt: { $lte: now } }, { absoluteExpiresAt: { $lte: now } }],
		});
		const tokens = await this.deleteInBatches('KratosAccessToken', { expiresAt: { $ne: null, $lte: now } });
		const codes = await this.deleteInBatches('KratosAuthCode', { expiresAt: { $lte: now } });
		const counters = await this.deleteInBatches('KratosAuthCounter', { expiresAt: { $lte: now } });
		return { sessions, tokens, codes, counters };
	}
}
