# Entities

Entities are MikroORM `EntitySchema` definitions paired with a TypeScript interface. One entity per resource.

```ts
// src/entities/Product.ts
import { EntitySchema } from '@mikro-orm/core';
import { Brand, type IBrand } from './Brand';
import { Category, type ICategory } from './Category';

export interface IProduct {
	id: number;
	name: string;
	slug: string;
	price: number;
	quantity: number;
	image?: { key: string; bucket: string } | null;
	brand?: IBrand | null;
	category?: ICategory | null;
	createdAt: Date;
}

export const Product = new EntitySchema<IProduct>({
	name: 'Product',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		name: { type: 'string' },
		slug: { type: 'string', unique: true },
		price: { type: 'float', default: 0 },
		quantity: { type: 'number', default: 0 },
		image: { type: 'json', nullable: true }, // media JSON: { key, bucket } (URL computed on read)
		brand: { kind: 'm:1', entity: () => Brand, nullable: true },
		category: { kind: 'm:1', entity: () => Category, nullable: true },
		createdAt: { type: 'Date', onCreate: () => new Date() },
	},
});
```

```ts
// src/entities/Brand.ts
import { EntitySchema } from '@mikro-orm/core';

export interface IBrand {
	id: number;
	name: string;
}

export const Brand = new EntitySchema<IBrand>({
	name: 'Brand',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		name: { type: 'string' },
	},
});
```

**Type `EntitySchema<Row>` against the row interface, and never cast `properties` (`as any`):**
MikroORM 7 checks every property against the interface, so a misspelt option (`nulable`) or
a wrong `kind` is a compile error; a cast hides it until runtime.

**A self-referencing entity** (a tree: `parent` points at the same entity) needs a type
annotation on the constant, or TypeScript reports "implicitly has type 'any' because it is
referenced directly or indirectly in its own initializer":

```ts
// src/entities/Category.ts
import { EntitySchema } from '@mikro-orm/core';

export interface ICategory {
	id: number;
	name: string;
	parent?: ICategory | null;
}

export const Category: EntitySchema<ICategory> = new EntitySchema<ICategory>({
	name: 'Category',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		name: { type: 'string' },
		parent: { kind: 'm:1', entity: () => Category, nullable: true },
	},
});
```

## Primary keys per driver

- **SQL** (mysql, postgresql, mariadb, sqlite):
    ```ts
    id: { type: 'number', primary: true, autoincrement: true }
    ```
- **SQL with UUID keys** (`kratosjs new --id uuid` / `make resource --id uuid`):
    ```ts
    id: { type: 'uuid', primary: true, defaultRaw: 'gen_random_uuid()', onCreate: () => randomUUID() } // postgresql
    id: { type: 'uuid', primary: true, defaultRaw: '(UUID())', ignoreSchemaChanges: ['default'], onCreate: () => randomUUID() } // mysql, mariadb
    id: { type: 'uuid', primary: true, onCreate: () => randomUUID() } // sqlite
    ```
    `onCreate` runs only on `em.create()` + `flush()` (every KratosJs write path uses it).
    **`em.insert()`, `em.insertMany()` and raw SQL skip `onCreate`**: without a column default
    the key is `NULL` (Postgres answers `23502`, not-null violation). The `defaultRaw` covers
    them on PostgreSQL, MySQL and MariaDB; on SQLite pass `id: randomUUID()` yourself. On
    MySQL/MariaDB keep `ignoreSchemaChanges: ['default']`: the database reports the default as
    `'uuid()'`, which MikroORM never matches, so every `migration:create` would re-alter the column.
- **MongoDB**:
    ```ts
    _id: { type: 'ObjectId', primary: true },
    id: { type: 'string', serializedPrimaryKey: true }
    ```

The CLI injects the right shape for your chosen driver.

### Driver-agnostic entities (plugins) — `idProps(driver)`

A **plugin** doesn't know the host's driver at import time, so build its entities as a
**factory** using `idProps(driver)`, and assign the built entity onto the resource in
`register()`:

```ts
import { EntitySchema, idProps, type DriverKind } from '@maxal_studio/kratosjs';

export function createPostEntity(driver: DriverKind, category: EntitySchema) {
	// No `<Row>` generic here: the id keys come from idProps(driver) at runtime, so the row
	// type is inferred from the properties instead (still no cast).
	return new EntitySchema({
		name: 'CmsPost',
		tableName: 'cms_post',
		properties: {
			...idProps(driver), // SQL autoincrement id, or Mongo _id + serialized id
			title: { type: 'string' },
			slug: { type: 'string', unique: true },
			category: { kind: 'm:1', entity: () => category, nullable: true }, // pass the built related entity
		},
	});
}

// In the Plugin's register(panel):
const driver = panel.getDriverKind(); // 'sql' | 'mongo'
const Category = createCategoryEntity(driver);
const Post = createPostEntity(driver, Category); // build related entity first, pass it in
PostResource.entity = Post; // declare `static entity!: EntitySchema<IPost>` on the resource
panel.registerEntities([Category, Post]);
panel.resources([PostResource, CategoryResource]);
if (driver === 'sql') panel.registerMigrations([CreateCmsTables]); // Mongo: rely on updateSchema
```

Plugin SQL migrations run on whatever database the app uses (MySQL, MariaDB, PostgreSQL, SQLite): write each statement per dialect from `sqlSchema(this).dialect` (`'mysql'` also for MariaDB, `'postgresql'`, `'sqlite'`; import `sqlSchema` from `@maxal_studio/kratosjs`), quote names with `sqlSchema(this).q(name)`, and test `up()`/`down()` on each (see the official plugins' `src/migrations/sql/migrations.test.ts`). MySQL-only SQL (backticks, `auto_increment`, `engine = InnoDB`) fails on PostgreSQL. Make every migration safe to run again (MySQL keeps the changes of a run that failed half-way): `create table if not exists`, and before each `alter`, `if (await sqlSchema(this).hasColumn(table, column))` / `hasTable(table)`, one change per statement.

Published examples of this pattern: `@maxal_studio/kratosjs-plugin-logging` (`src/entities/Log.ts`) and `@maxal_studio/kratosjs-plugin-2fa` (`src/entities/UserTwoFactor.ts`). For a relation between two
factory-built entities, **pass the built related `EntitySchema` into the other factory**
and reference it with `entity: () => category` (a plain string entity name does not
resolve during metadata discovery here).

## Relations

Declared with `kind` on the property:

```ts
brand:    { kind: 'm:1', entity: () => Brand, nullable: true },          // many products → one brand
items:    { kind: '1:m', entity: () => OrderItem, mappedBy: 'order' },   // one order → many items
parent:   { kind: 'm:1', entity: () => Category, nullable: true },       // self-reference (tree)
```

- Use a **lazy `entity: () => X`** to avoid circular-import issues.
- A `m:1` owns the foreign key column; the inverse `1:m` uses `mappedBy`.
- **Many-to-many is modeled with an explicit join entity** (e.g. `OrderItem` linking `Order` and `Product`), not `kind: 'm:n'` — this gives the join its own resource, form, and extra columns (quantity, unit price). See `references/relations.md`.

## Media fields

Store uploaded files as a `json` column holding `{ key, bucket }` (never the URL: it is computed on every read, so a private file gets a fresh signed URL and a moved bucket keeps working). The resource's `FileUpload` input writes this shape; render it via `await panel.resolveMediaUrl(record.image)` (see `references/media.md` and `references/cells.md`).

## Registering

Import the entity into its resource (`static entity = Product`). MikroORM discovers entities through the resources you register on the panel — you don't maintain a separate entity list. With `{ updateSchema: true }` the schema auto-syncs on boot in dev; for production use migrations (`npx mikro-orm migration:create`).
