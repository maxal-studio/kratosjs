/**
 * The OAuth server's store in this process's memory, for tests and local development only
 * (`start()` refuses it elsewhere, like `MemoryAuthStore`).
 */
import type { OAuthGrantPatch, OAuthServerStore, StoredOAuthGrant } from './store.js';

const TOUCH_INTERVAL_MS = 60_000;

export class MemoryOAuthServerStore implements OAuthServerStore {
	private readonly grants = new Map<string, StoredOAuthGrant>();

	async create(grant: StoredOAuthGrant): Promise<void> {
		if (this.grants.has(grant.id)) throw new Error('[kratosjs] A grant with this id exists.');
		this.grants.set(grant.id, structuredClone(grant));
	}

	async find(id: string): Promise<StoredOAuthGrant | null> {
		return structuredClone(this.grants.get(id) ?? null);
	}

	async advance(id: string, version: number, patch: OAuthGrantPatch): Promise<boolean> {
		const grant = this.grants.get(id);
		if (!grant || grant.version !== version) return false;
		this.grants.set(id, { ...grant, ...structuredClone(patch), version: version + 1 });
		return true;
	}

	async touch(id: string, now: Date): Promise<void> {
		const grant = this.grants.get(id);
		if (!grant) return;
		if (!grant.lastUsedAt || grant.lastUsedAt.getTime() < now.getTime() - TOUCH_INTERVAL_MS) {
			grant.lastUsedAt = new Date(now);
		}
	}

	async delete(id: string, version?: number): Promise<boolean> {
		if (version !== undefined && this.grants.get(id)?.version !== version) return false;
		return this.grants.delete(id);
	}

	async listForUser(userSource: string, userId: string): Promise<StoredOAuthGrant[]> {
		return [...this.grants.values()]
			.filter(grant => grant.userSource === userSource && grant.userId === userId)
			.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
			.map(grant => structuredClone(grant));
	}

	async deleteForUser(userSource: string, userId: string): Promise<number> {
		return this.deleteWhere(grant => grant.userSource === userSource && grant.userId === userId);
	}

	async prune(now: Date): Promise<number> {
		return this.deleteWhere(grant => grant.expiresAt.getTime() <= now.getTime());
	}

	private deleteWhere(matches: (grant: StoredOAuthGrant) => boolean): number {
		let count = 0;
		for (const [id, grant] of this.grants) {
			if (matches(grant) && this.grants.delete(id)) count++;
		}
		return count;
	}
}
