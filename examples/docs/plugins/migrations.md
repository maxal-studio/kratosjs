---
title: Plugin Entities & Migrations
---

# Plugin Entities & Migrations

Plugins can register their own MikroORM entities and migrations with the panel. This lets a plugin ship its own database tables, seed data, and admin resources as a self-contained module.

See also [Driver-Agnostic Entities](./creating-plugins.md#driver-agnostic-entities) in Creating Plugins for the `idProps(driver)` pattern.

## Registering Entities

In your plugin's `register()` method, call `panel.registerEntities()` during the plugin registration phase (before `panel.start()` runs):

```typescript
import { Plugin, Panel } from '@maxal_studio/kratosjs';
import { createCmsEntities } from './entities';
import { PostResource } from './resources/PostResource';

export class CmsPlugin extends Plugin {
	getName(): string {
		return 'cms';
	}

	register(panel: Panel): void {
		const driver = panel.getDriverKind(); // 'sql' | 'mongo'
		const { Category, Post, Comment } = createCmsEntities(driver);

		panel.registerEntities([Category, Post, Comment]);

		PostResource.entity = Post;
		panel.registerResource(PostResource);
	}
}
```

Entities registered here are merged into the MikroORM configuration alongside app-level resource entities.

## Registering Migrations

Register migration classes with `panel.registerMigrations()`. They run automatically during `panel.start()` via `migrator.up()`.

Register SQL migrations only when the active driver is SQL — MongoDB apps rely on `updateSchema: true` instead:

```typescript
import { Migration20250101000000CreateCmsTables } from './migrations/sql/Migration20250101000000CreateCmsTables';
import { Migration20250102000000AddFeaturedImageAndComments } from './migrations/sql/Migration20250102000000AddFeaturedImageAndComments';

register(panel: Panel): void {
	const driver = panel.getDriverKind();
	const { Category, Post, Comment } = createCmsEntities(driver);

	panel.registerEntities([Category, Post, Comment]);

	if (driver === 'sql') {
		panel.registerMigrations([
			Migration20250101000000CreateCmsTables,
			Migration20250102000000AddFeaturedImageAndComments,
		]);
	}
}
```

Store SQL migrations under `src/migrations/sql/` inside the plugin package, and export them
from the package. An app whose migration scripts run without the panel (`mikro-orm
migration:up`, its own script) lists them in its `migrationsList` as well; the panel then runs
each name once, at the place the app gave it.

### Writing a Migration

Migrations extend MikroORM's `Migration` class and use raw SQL. An app may run on MySQL,
MariaDB, PostgreSQL or SQLite, and their SQL differs (auto-increment, quoting, JSON and
date types), so write each statement per database. `sqlSchema(this)` from
`@maxal_studio/kratosjs` names the database (`dialect`: `'mysql'` for MySQL and MariaDB,
`'postgresql'` or `'sqlite'`; any other database throws) and quotes names for it (`q()`):

```typescript
// src/migrations/sql/Migration20250101000000CreateCmsTables.ts
import { Migration } from '@mikro-orm/migrations';
import { sqlSchema } from '@maxal_studio/kratosjs';

export class Migration20250101000000CreateCmsTables extends Migration {
	async up(): Promise<void> {
		const { dialect } = sqlSchema(this);
		const sql = {
			mysql: `create table if not exists \`category\` (
				\`id\` int unsigned not null auto_increment primary key,
				\`name\` varchar(255) not null,
				\`created_at\` datetime not null
			) default character set utf8mb4 engine = InnoDB;`,
			postgresql: `create table if not exists "category" (
				"id" serial primary key,
				"name" varchar(255) not null,
				"created_at" timestamptz not null
			);`,
			sqlite: `create table if not exists \`category\` (
				\`id\` integer not null primary key autoincrement,
				\`name\` text not null,
				\`created_at\` datetime not null
			);`,
		};
		this.addSql(sql[dialect]);
	}

	async down(): Promise<void> {
		const { q } = sqlSchema(this);
		this.addSql(`drop table if exists ${q('category')};`);
	}
}
```

### Migrations that can run again

MySQL and MariaDB commit every schema change (`create`, `alter`, `drop`) at once, outside
the migration's transaction. A migration that fails half-way (a lost connection, a
statement that fails on the database's version) keeps the changes it made but is not
recorded as run, and the next start runs it again, which then fails on what is already there
(`Duplicate column name`). PostgreSQL and SQLite undo the failed migration's schema changes.

So write each change so a rerun finishes the job:

- create tables with `create table if not exists`, with their indexes in the same statement
  on MySQL (`index ... (...)` inside the table);
- before an `alter`, check the schema with `sqlSchema(this)`, one change per statement:

```typescript
import { Migration } from '@mikro-orm/migrations';
import { sqlSchema } from '@maxal_studio/kratosjs';

export class Migration20250201000000AddCategorySlug extends Migration {
	async up(): Promise<void> {
		const schema = sqlSchema(this);
		for (const column of ['slug', 'description']) {
			if (await schema.hasColumn('category', column)) continue;
			this.addSql(`alter table ${schema.q('category')} add column ${schema.q(column)} varchar(255) null;`);
		}
	}

	async down(): Promise<void> {
		const schema = sqlSchema(this);
		for (const column of ['description', 'slug']) {
			if (!(await schema.hasColumn('category', column))) continue;
			this.addSql(`alter table ${schema.q('category')} drop column ${schema.q(column)};`);
		}
	}
}
```

`hasTable(table)` and `hasColumn(table, column)` query the database at once, in the
migration's transaction (in the current database on MySQL, the current schema on
PostgreSQL); `this.addSql()` statements run after `up()` returns. `q()` accepts plain names
only (letters, digits, `_`) and throws on anything else. The checks also let a migration run
on a table that `updateSchema` already changed in development.

Test the migrations on every database you support: run `up()`, write and read a row through
the plugin's entity, then `down()`; and run them again after a change they make is already
there, as a failed MySQL run leaves it. The official plugins (2fa, logging, permissions) do this in
`src/migrations/sql/migrations.test.ts` on SQLite always, and on PostgreSQL and MySQL when
`TEST_POSTGRES_URL` / `TEST_MYSQL_URL` are set.

## Boot Hook (Idempotent Seeding)

Plugins can implement an optional `boot(em, panel)` hook that runs after migrations. Use it for idempotent seeding — especially on MongoDB where SQL migrations are not registered:

```typescript
import type { EntityManager } from '@mikro-orm/core';

async boot(em: EntityManager): Promise<void> {
	const count = await em.count('Category', {});
	if (count > 0) return;

	em.create('Category', { name: 'News', slug: 'news' });
	await em.flush();
}
```

The panel calls `boot()` with a forked `EntityManager`, so it is safe to use outside HTTP request context.

## Complete Example

See [Creating Plugins](./creating-plugins.md) for a full walkthrough of building a plugin with entities, migrations, resources, and optional client components.

## MongoDB Note

For MongoDB apps, use `updateSchema: true` in `panel.orm()` options instead of SQL migrations. Collections and indexes are created automatically on startup:

```typescript
panel.orm({ driver: MongoDriver, clientUrl: '...', dbName: 'kratosjs' }, { updateSchema: true });
```

Use the `boot()` hook for idempotent sample data on MongoDB. Standalone MongoDB instances do not support transactions, so MikroORM's MongoDB migrator runs with `transactional: false` automatically.

## App-Level Migrations

Apps scaffolded with the CLI include a `src/migrations/` folder. In development the schema
follows the entities (`updateSchema`); in production it changes only through migrations.
Create the first one before the first production start, then one per change:

```bash
npm run migration:create -- --initial   # the first: every table
npm run migration:create                # each change after that
```

List each new class in `src/migrations/index.ts` (the app's `test/migrations.test.ts` fails
until you do). The advice above applies to app migrations too: on MySQL, check with
`sqlSchema(this)` before each `alter` you write by hand.
