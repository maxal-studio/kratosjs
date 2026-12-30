---
title: Database & MikroORM
---

# Database & MikroORM

KratosJs uses [MikroORM](https://mikro-orm.io/) as its mandatory ORM. The same `MikroOrmAdapter` powers both **SQL** (MySQL, SQLite, PostgreSQL) and **NoSQL** (MongoDB) through MikroORM drivers.

## Installation

If you created your app with the [CLI](/getting-started), MikroORM is already installed and configured — no extra steps needed.

```bash
npx @maxal_studio/kratosjs-cli new my-app --driver sqlite
```

The CLI adds `@maxal_studio/kratosjs`, `@mikro-orm/core`, and the driver package for your chosen database (for example `@mikro-orm/mysql` + `@mikro-orm/migrations` for MySQL, or `@mikro-orm/mongodb` for MongoDB). Your generated `src/index.ts` already wires up `panel.orm()` for that driver.

<details>
<summary><strong>Manual installation</strong> — only if you are adding KratosJs to an existing project without the CLI</summary>

Install the core package and the driver(s) your app needs:

```bash
npm install @maxal_studio/kratosjs @mikro-orm/core
```

**MongoDB:**

```bash
npm install @mikro-orm/mongodb
```

**MySQL:**

```bash
npm install @mikro-orm/mysql @mikro-orm/migrations
```

</details>

## Defining Entities

Entities are defined with MikroORM `EntitySchema` (no decorators required). This works identically for SQL and MongoDB:

```typescript
// src/entities/User.ts
import { EntitySchema } from '@mikro-orm/core';

export interface IUser {
	_id: any; // MongoDB ObjectId
	id: string;
	name: string;
	email: string;
	active: boolean;
	createdAt: Date;
}

export const User = new EntitySchema<IUser>({
	name: 'User',
	properties: {
		_id: { type: 'ObjectId', primary: true },
		id: { type: 'string', serializedPrimaryKey: true },
		name: { type: 'string' },
		email: { type: 'string' },
		active: { type: 'boolean', default: true },
		createdAt: { type: 'Date', onCreate: () => new Date() },
	},
});
```

For SQL databases, use a numeric auto-increment primary key instead (and `id: number` in `IUser`, without `_id`):

```typescript
export const User = new EntitySchema<IUser>({
	name: 'User',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		name: { type: 'string' },
		email: { type: 'string' },
		active: { type: 'boolean', default: true },
		createdAt: { type: 'Date', onCreate: () => new Date() },
	},
});
```

Type `EntitySchema<Row>` against the row interface and do not cast `properties` (`as any`):
MikroORM 7 then rejects a misspelt option or a wrong `kind` at compile time. A
self-referencing entity (a `parent` of the same entity) needs an annotation on the constant:
`export const Category: EntitySchema<ICategory> = new EntitySchema<ICategory>({ ... })`.

With UUID keys, `onCreate: () => randomUUID()` fills the key on `em.create()` + `flush()` only;
`em.insert()`, `em.insertMany()` and raw SQL skip it. Give the column a database default as
well (`defaultRaw: 'gen_random_uuid()'` on PostgreSQL; `defaultRaw: '(UUID())'` plus
`ignoreSchemaChanges: ['default']` on MySQL/MariaDB, whose reported default MikroORM never
matches, so each schema diff would alter the column again; what `kratosjs new --id uuid`
writes), or pass the id yourself on native inserts.

### Primary keys

A primary key can have any name and type, also several properties (`primary: true` on each). The panel then puts the parts into
one text, `red~ann`, and takes it back in its addresses, `ids`, actions and relations. `~` and `!` inside a part are written `!t` and `!!`.

### Defining relations

Relations are declared with the `kind` (`m:1`, `1:m`, `m:n`, `1:1`) and `entity` options. As of MikroORM 7, the relation target must be a class or `EntitySchema` reference — pass it as a function (`() => Target`); plain string entity names are no longer supported.

```typescript
// src/entities/Post.ts
import { EntitySchema } from '@mikro-orm/core';
import { User, type IUser } from './User';

export interface IPost {
	id: number;
	title: string;
	author?: IUser | null;
}

export const Post = new EntitySchema<IPost>({
	name: 'Post',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		title: { type: 'string' },
		// many Posts → one User; reference the entity, not the string 'User'
		author: { kind: 'm:1', entity: () => User, nullable: true },
	},
});
```

## Configuring the Panel

Use `panel.orm()` to configure MikroORM. The panel collects entities from all registered resources (and plugins) during `start()`:

```typescript
import { Panel } from '@maxal_studio/kratosjs';
import { MongoDriver } from '@mikro-orm/mongodb';

const panel = Panel.make('admin')
	.orm(
		{
			driver: MongoDriver,
			clientUrl: 'mongodb://localhost:27017',
			dbName: 'kratosjs',
		},
		{ updateSchema: true }, // create collections/indexes on startup (dev)
	)
	.resources([UserResource, PostResource]);

await panel.start(3001);
```

**MySQL example:**

```typescript
import { MySqlDriver } from '@mikro-orm/mysql';
import { Migrator } from '@mikro-orm/migrations';

const panel = Panel.make('admin').orm(
	{
		driver: MySqlDriver,
		host: 'localhost',
		port: 3306,
		user: 'root',
		password: '',
		dbName: 'kratosjs',
		extensions: [Migrator],
	},
	{ migrate: true, updateSchema: true },
);
```

## Migrations for your app

`updateSchema: true` syncs the tables with your entities on every start: handy in
development, but in production the schema should change only through reviewed migrations.
Apps created with `kratosjs new` (SQL drivers) are set up for this:

- `src/mikro-orm.config.ts` is the one ORM config, shared by the app and the MikroORM CLI;
- `npm run migration:create` diffs your entities against the last snapshot and writes
  `src/migrations/Migration<timestamp>.ts`;
- add the new class to `src/migrations/index.ts`; the panel runs that list in order on every
  boot (`panel.registerMigrations(migrations)` with `{ migrate: true }`), skipping those
  already applied;
- `npm run migration:up` / `migration:down` apply or roll back by hand;
- `updateSchema` is on only outside production.

For an existing app, the same in code:

```typescript
import { Migrator } from '@mikro-orm/migrations';
import ormConfig from './mikro-orm.config'; // defineConfig({ ..., extensions: [Migrator], migrations: { pathTs: 'src/migrations' } })
import { migrations } from './migrations'; // export const migrations = [Migration20260101000000, …]

panel
	.orm(ormConfig, { migrate: true, updateSchema: process.env.NODE_ENV !== 'production' })
	.registerMigrations(migrations);
```

Plugins register their own migrations the same way; see
[Entities & Migrations](/plugins/migrations). MongoDB has no schema to migrate: keep
`updateSchema: true` for its indexes.

### The first migration

`npm run migration:create -- --initial` writes the first migration from your entities. Run it
on a database that has never booted the app. The first boot records KratosJs's own migration
(the `kratos_*` tables) and any plugin's in `mikro_orm_migrations`, and from then on MikroORM
refuses `--initial` ("Initial migration cannot be created, as some migrations already exist").
A plain `migration:create` does not help either: with `updateSchema` on, your tables already
exist, so it finds nothing to write.

The order that works:

1. Create the app and its entities.
2. `npm run migration:create -- --initial`, then add the class to `src/migrations/index.ts`.
3. `npm run dev` (or `start`): the boot runs KratosJs's migration, then yours.

If the app has already booted, point the CLI at an empty database for step 2 (with the
template, `DATABASE_NAME=scratch npm run migration:create -- --initial`; for SQLite that is a new
file), or drop the development database (for SQLite, delete the file) and boot again after
step 2. A database that already has the tables (made by `updateSchema`) does not need the
migration run on it: delete it and let the boot recreate it, or insert the migration's name into
`mikro_orm_migrations` by hand.

## Tables KratosJs keeps in your database (5.0)

The 5.0 sign-in state lives in your database, next to your tables, so a restart or a second
instance signs nobody out: `kratos_sessions`, `kratos_access_tokens`, `kratos_identities`,
`kratos_auth_codes` and `kratos_auth_counters` (MongoDB: collections of the same names, with
unique and TTL indexes). How they get there depends on who owns the schema:

- **`panel.orm({ ... })`** (KratosJs builds the ORM): it adds the entities and runs their
  migration at start, before plugin migrations. That needs `@mikro-orm/migrations`; without it,
  start fails and asks for `{ updateSchema: true }`.
- **`panel.orm(existingOrm)`**: KratosJs cannot add entities to your ORM. List them yourself:

    ```typescript
    import { MikroORM } from '@mikro-orm/core';
    import { authEntities } from '@maxal_studio/kratosjs';

    const orm = await MikroORM.init({ ...config, entities: [...appEntities, ...authEntities('sql')] });
    panel.orm(orm);
    ```

    Start fails with that hint when they are missing, and checks the tables exist.

- **You run the migrations** (for example under a separate database owner, with
  `{ migrate: false, updateSchema: false }`): add the auth migration to your list. Start checks
  that every table and column exists and runs **no** DDL:

    ```typescript
    import { authMigrations } from '@maxal_studio/kratosjs';

    migrations: {
    	migrationsList: [
    		...authMigrations('postgresql').map(c => ({ name: c.name, class: c })), // or 'mysql', 'mariadb', 'sqlite'
    		...yourMigrations,
    	],
    }
    ```

    With [`auth({ oauthServer })`](/authentication/oauth-server) add `oauthServerMigrations('postgresql')` in the same way.

    The migration (`Migration20261221000000KratosAuthStore`) creates tables and indexes only
    when missing, so it can run over tables an earlier `updateSchema` made.

- **MySQL / MariaDB**: let the migration create the tables. It makes them `utf8mb4_bin`, so
  token ids, OAuth subjects and rate-limit keys compare exactly; tables made by
  `updateSchema` take the database's default collation, which ignores case and accents.
- **Your migrations in a folder** (`migrations.path` / `pathTs` and no `migrationsList`):
  KratosJs runs its migration at start through a list it sets only for that run (MikroORM
  ignores the folder while a list is set), so your own `orm.migrator` still reads your folder.

- Do **not** list `authEntities()` in the `mikro-orm.config.ts` that `npm run migration:create`
  uses: a migration generated on an empty database would then create the `kratos_*` tables too,
  and fail at the next boot ("table already exists") after KratosJs's own migration made them.
  Keep `migrations: { dropTables: false }` there instead (the CLI template does), so a generated
  migration never drops the `kratos_*` tables.

Expired rows are pruned at start and every 24 hours.

## Linking Resources to Entities

Resources reference entities via the static `entity` property (not `model`):

```typescript
import { User } from '../entities/User';

export class UserResource extends BaseResource {
	static slug = 'users';
	static entity = User; // MikroORM EntitySchema
}
```

## Accessing the ORM

After `panel.start()`:

```typescript
const orm = panel.getOrm(); // MikroORM instance
const em = panel.getEm(); // request-scoped EntityManager inside HTTP handlers
const fork = panel.getOrm().em.fork(); // standalone fork for seeding/scripts
```

Each request gets its own fork, made the first time the request uses the database (a request
that never queries forks nothing). Every use in that request (`ctx.em` in hooks, the `em` of an
action handler, `getRequestContext()?.em`, `panel.getEm()`, the resource adapters) shares it.

## Example Apps

The monorepo includes two reference implementations:

| App           | Path               | Database | Notes                                                 |
| ------------- | ------------------ | -------- | ----------------------------------------------------- |
| Mongo example | `examples/app`     | MongoDB  | Users, Posts, Comments, auth, featured images         |
| SQL example   | `examples/sql-app` | MySQL    | CMS plugin with entities, migrations, and seeded data |

## Next Steps

- [Plugin Entities & Migrations](/plugins/migrations) — ship database tables from plugins
- [Creating Resources](/resources/creating-resources) — wire entities into resources
- [Authentication](/authentication/overview) — auth with MikroORM queries
