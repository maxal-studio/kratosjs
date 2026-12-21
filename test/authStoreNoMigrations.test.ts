import { SqliteDriver } from '@mikro-orm/sqlite';
import { describe, expect, it, vi } from 'vitest';
import { registerAuthStore } from '../src/auth/store';
import { migrationsPackageAvailable, OrmManager } from '../src/panel/OrmManager';

// An app without the optional peer @mikro-orm/migrations: KratosJs cannot run the auth
// migrations, so start needs updateSchema and says so (plan section 3, G1a).
vi.mock('@mikro-orm/migrations', () => {
	const error = new Error("Cannot find package '@mikro-orm/migrations'") as Error & { code: string };
	error.code = 'ERR_MODULE_NOT_FOUND';
	throw error;
});

describe('auth store without @mikro-orm/migrations', () => {
	it('is detected, and start asks for updateSchema', async () => {
		expect(await migrationsPackageAvailable()).toBe(false);
		const manager = new OrmManager();
		manager.configure({ driver: SqliteDriver, dbName: ':memory:', allowGlobalContext: true });
		registerAuthStore(manager);
		await expect(manager.initialize([])).rejects.toThrow(
			/@mikro-orm\/migrations is not installed.*Install @mikro-orm\/migrations, or start with panel\.orm\(config, \{ updateSchema: true \}\)/,
		);
	});
});
