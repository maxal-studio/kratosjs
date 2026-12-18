import { SqliteDriver } from '@mikro-orm/sqlite';
import { EntitySchema } from '@mikro-orm/core';
import { Migration, Migrator } from '@mikro-orm/migrations';
import { describe, expect, it } from 'vitest';
import { OrmManager } from '../src/panel/OrmManager';

/**
 * An app may list a plugin's migrations itself (its migration scripts run without the panel)
 * and start the panel, which adds the plugin's migrations too. Each runs once.
 */
const Note = new EntitySchema({ name: 'Note', properties: { id: { type: 'number', primary: true } } });

class Migration20990101000000Shared extends Migration {
	async up(): Promise<void> {
		this.addSql('create table `shared_table` (`id` integer not null primary key);');
	}
}
class Migration20990101000001PluginOnly extends Migration {
	async up(): Promise<void> {
		this.addSql('create table `plugin_table` (`id` integer not null primary key);');
	}
}

describe('plugin migrations merged into the app list', () => {
	it('runs a migration listed by the app and the plugin once', async () => {
		const manager = new OrmManager();
		manager.configure(
			{
				driver: SqliteDriver,
				dbName: ':memory:',
				entities: [Note],
				extensions: [Migrator],
				allowGlobalContext: true,
				migrations: {
					snapshot: false,
					migrationsList: [
						{ name: Migration20990101000000Shared.name, class: Migration20990101000000Shared },
					],
				},
			},
			{ migrate: true },
		);
		manager.registerMigrations([Migration20990101000000Shared, Migration20990101000001PluginOnly]);
		await manager.initialize([]);
		try {
			const executed = await manager.getOrm().migrator.getExecuted();
			expect(executed.map(m => m.name)).toEqual([
				Migration20990101000000Shared.name,
				Migration20990101000001PluginOnly.name,
			]);
		} finally {
			await manager.getOrm().close(true);
		}
	});
});
