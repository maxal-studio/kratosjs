# Data adapters (`src/adapters/database/*`, `src/orm/*`)

## Purpose

A `DataAdapter` is the per-resource persistence object: CRUD, list (filters, search, query-builder
rules, sort, pagination, populate, grouping), relation lists and global search. The only built-in
implementation is `MikroOrmAdapter`, which serves SQL drivers (MySQL/MariaDB/PostgreSQL/SQLite) and
MongoDB through MikroORM v7. `src/orm/*` holds small MikroORM helpers for plugin entities and
migrations (`idProps`, `primaryKeyWhere`, `sqlSchema`/`sqlDialect`).

The adapter trusts its input. Filter and sort names and values from a request are checked
before they get here, in `src/panel/listQuery.ts` (`sanitizeListQuery`). See `controllers.md`.

## Files

- `src/adapters/database/DataAdapter.ts`: abstract contract (8 abstract methods plus `getPrimaryKeyName()`, which defaults to `'id'`, and `hasCompositeKey()`, `false`).
- `src/adapters/database/MikroOrmAdapter.ts`: the MikroORM implementation (~1340 lines).
- `src/adapters/database/columnValues.ts`: `toColumnValue` makes a form value what its column holds (`''` → null or the default, `'7'` → 7, a relation's key text → its key), in embedded objects and nested rows too, or throws a `ValidationError`. An empty required value is left out on create, so the entity's own `beforeCreate` can fill it. `explainWriteError` turns unique, foreign-key and conversion errors of the driver into 400/409 (the driver's error stays as `cause`); an error that names another entity's table is left alone.
- `src/adapters/database/recordKeys.ts`: a composite key as one text (`joinKeyParts`/`splitKeyParts`: `~` between, `!!` and `!t` inside). A key property that is itself a relation to a composite key counts with all its parts (`keyPartsOf`).
- `src/adapters/database/index.ts`: re-exports both.
- `src/orm/idProps.ts`: primary-key property definitions per driver kind.
- `src/orm/primaryKey.ts`: `primaryKeyWhere(em, entity, id)` builds a `{ pk: value }` lookup with type coercion.
- `src/orm/sqlSchema.ts`: helpers for migrations that can run again (`hasTable`, `hasColumn`, `q`).
- Related, not in this module: `src/panel/OrmManager.ts` (ORM lifecycle, request-scoped fork) and `src/Panel.ts:1985` `createAdapter()`.

## Public API (from `src/index.ts`)

- `DataAdapter` (`index.ts:15`). Abstract methods:
  `create(data)`, `findById(id)` (returns `null` when not found), `findByIds(ids)`, `update(id, data)`,
  `delete(ids) → { deleted }`, `list(params: QueryParams) → QueryResult`,
  `buildFiltersQuery(params) → where`, `listRelated(params: RelationQueryParams)`,
  `globalSearch(query, fields, limit=5)`, plus `getPrimaryKeyName()` and `hasCompositeKey()`; with defaults since 5.6: `recordKey(record)`,
  `toColumnValues(data, operation)`, `explainError(error, 'save' | 'delete', saved?)` (`saved`: what the adapter itself wrote; without it
  an app's handler did, and only an error that names this entity's table is explained). Tests: `test/columnValues.test.ts` (with
  `TEST_POSTGRES_URL`/`TEST_MYSQL_URL` on those too), `test/rowKey.test.ts`.
- `MikroOrmAdapter` (`index.ts:16`): `new MikroOrmAdapter(orm, entity, searchableFields = [])`
  (`MikroOrmAdapter.ts:61`). Extra methods: `getEm()`, `getOrm()`, `getEntityName()`, `setSearchableFields(fields)`.
- `idProps(driver: 'mongo' | 'sql')` (`index.ts:7`, `idProps.ts:22`). Mongo gives `_id: ObjectId` (primary) and `id: string` (serializedPrimaryKey). SQL gives `id: number` (autoincrement).
- `primaryKeyWhere(em, entity, id)` (`index.ts:412`, `primaryKey.ts:16`).
- `sqlDialect(platform)` and `sqlSchema(migration)`, plus the types `SqlDialect`, `SqlSchema` and `SqlMigrationContext` (`index.ts:8-9`).

## How the adapter is built and which EntityManager it uses

- `Panel.createAdapter()` (`src/Panel.ts:1985`) calls `new (panel._adapterClass || MikroOrmAdapter)(orm, ResourceClass.entity, searchableFields)`.
  `searchableFields` is the resource's `getSearchableFields()`, or the panel default when that list is empty.
  To replace the class, use `panel.databaseAdapter(Cls)` (`Panel.ts:786`). It applies to every resource.
- Every call uses `this.orm.em` (`MikroOrmAdapter.ts:76, 94`), the global EM. Inside a panel request, MikroORM's
  RequestContext resolves it to a fork. `OrmManager.contextStep()` (`OrmManager.ts:170`) runs every request
  in `runInLazyContext` (`OrmManager.ts:43`), whose `LazyForkMap` forks **on first use**. The same fork then
  serves the rest of the request.
- The adapter itself never calls `fork()`, `flush` on a fork, or `transactional()`. Each `create` and
  `update` flushes on its own. Two writes in one request are two flushes on the same fork, with no
  transaction around them.

## Write paths

- `create` (`:185`): `pickKnownProps` keeps only keys that are entity properties (`id`/`_id` map to
  the pk; `undefined` is dropped; `null` is kept), then `em.create`, `em.persist`, `em.flush`. **No native
  insert is used anywhere in the adapter.** ORM lifecycle hooks and defaults run.
- `update` (`:250`): `findOne`, or a `NotFoundError` with code `record_not_found`. Then `pickKnownProps`,
  then `delete payload[pk]` (the pk can never change), then `em.assign` and `flush`. The flush is skipped when the payload is empty.
- `delete` (`:273`): **`em.nativeDelete({ pk: { $in } })`**. It loads no entities: no ORM
  lifecycle hooks, no cascade/orphanRemoval. It returns the _input_ ids, whether or not they existed.

## Read paths

- `findById(id, options?)`: `findOne({ pk: coerceId(id) })` ANDed with `options.scope` (the resource's `scope` hooks and a hook's `ctx.scope`,
  see `AdapterReadOptions` in `DataAdapter.ts`); `options.refresh` re-reads past the identity map. An id that
  cannot be a key (`NaN` for a numeric pk, not 24 hex characters for an ObjectId pk) answers `null`; **a database
  error throws** (Gamnoid #44).
- `findByIds(ids, options?)`: with a numeric pk, ids that are not numbers are dropped first. One `$in` query,
  scoped like `findById`. The result follows input order, and missing ids are skipped. No per-id fallback.
- `serialize` (`:143`): `wrap(entity).toObject()`, then `aliasIds`, which recursively (depth ≤ 4) adds `_id`
  wherever `id` exists and `id` wherever `_id` exists.

## Where-clause building (`buildFiltersQuery`, `:792`)

`parts = [filters, queryBuilders, search, params.scope]`, each pushed only when requested (filters with a defined
value, query-builder rules, a non-blank search; the scope whenever it is set), then `mergeWhere(parts)`, then
`resolveRelationFilters(merged)`. Keys are read with `Reflect.ownKeys`: the search fragments are MikroORM `raw()`
symbol keys.

**Fail closed (Gamnoid #40).** The panel normalises the client's list query before the hooks run
(`normalizeFilterValue` in `src/panel/listQuery.ts`: `''`, `null`, `[]`, empty range ends and empty-valued
query-builder rules are dropped). Past that, anything that reaches the adapter filters: a hook that sets a value
gets exactly that condition.

### `buildInternalFiltersQuery(filters)` (`:310`)

For each `[key, value]`:

- **Only `undefined` is skipped.** `null` is `IS NULL`; `''`, `false` and `0` are equality.
- Key: `a->b` is kept as-is (resolved later). Otherwise `mapField` maps `id`/`_id` (and a Mongo
  serialized pk) to the real pk (`:114`).
- **Range**: a plain object whose only keys are `from`/`to` (`isRangeValue`). A truthy `from` gives `$gte: new Date(from)`.
  A truthy `to` gives `$lte: new Date(to)` with `setHours(23,59,59,999)` (end of the day, **in server local time**).
  **When both are empty it throws** (`[kratosjs] Filter "x" on "E" is a range with neither "from" nor "to"`).
- **Array**: `{ $in: value }`, **also when empty**: `[]` matches nothing (MikroORM compiles `$in: []` to `1 = 0`).
- Anything else (string, number, boolean, _or an object without `from`/`to`_) is used as the condition verbatim (`:349`).

### Search (`buildInternalSearchQuery(search, fields, modes)`)

The search string is trimmed and split on whitespace. Fields come from `params.searchFields ?? this.searchableFields`;
Relations and links (5.6): `isPrimaryKey(name)`, `hasProperty(name)`, `readProperty(record, name)`, `isLoadedInLists(name)`
and `relationKeyNames(path)` (names under which a relation's key is reached; `undefined` when the path is no relation) have
defaults in `DataAdapter`; `MikroOrmAdapter` answers from the metadata. `listRelated` filters by `params.parentValue` when set
(converted by `storedType()`; `null` → no rows), else by the parent's id.

`params.searchModes` (from the table's `searchable({ mode })` columns, `searchModesOf` in `listQuery.ts`) says how
each matches (Gamnoid #17):

- `contains` (default) / `prefix` fields: each term becomes `{ $or: fields.map(f => likeWhere(f, mode, term)) }`;
  several terms are ANDed (every term must match some field).
- `exact` fields: `{ field: wholeTrimmedSearch }`.
- Both kinds: `{ $or: [ fuzzyPart, ...exactFields ] }`.

`likeWhere(field, mode, term)` is shared with query-builder `contains`/`startsWith`/`endsWith` and global search:

- **Mongo**: a case-insensitive `RegExp` of the escaped term (`^` / `$` anchored for prefix / suffix).
- **SQL, own column**: a `raw()` fragment built by the exported pure function `searchFragment(dialect, mode, term)`:
  `?? like ? escape '!'` (SQLite, MySQL, MariaDB) or `?? ilike ? escape '!'` (PostgreSQL), with `!`, `%`, `_` in the
  term escaped by `!`. The column is `prop.fieldNames[0]`, bound as an identifier (`??`). `!` and not `\`: MySQL
  reads a backslash in a string literal as an escape itself. Dialect from `sqlDialect(platform)` (`src/orm/sqlSchema.ts`).
- **SQL, relation path (`a->b`, `a.b.c`)**: `columnOf(field)` walks the relations to the last property's column
  and nests the same fragment under them (`{ owner: { [raw]: [] } }`); MikroORM joins the relations and passes
  the join's alias to the fragment. A step that is not a relation, or an unknown property, falls back (below).
- **SQL, formula or non-persisted property** (no column of its own): MikroORM `$like` (`$ilike` on PostgreSQL)
  with backslash escaping (no ESCAPE clause there, so on SQLite such a term with `%`/`_` matches nothing).

### Query-builder rules (`buildInternalQueryBuilderQuery`, `:389`)

- Input is an array or a `Record<filterName, rules[]>`, flattened (`:396-406`).
- `type: 'or'` with `data.groups` produces `{ $or: [group...] }`, recursively. Empty groups are dropped.
- The field comes from `settings.field || type` (`:435`). A rule without it is skipped with a warning. Value coercion
  for non-array operators (`:447-468`): `number` uses `Number` (`NaN` skips the rule), `boolean` treats `'true'`/`'1'` as true,
  and `date` values are handled per operator.
- Operators (`:470-677`): `equals`/`=` (with date: `$gte` start of day to `$lte` end of day, local time),
  `notEquals`/`not_equals`/`!=`, `contains`, `startsWith`/`starts_with`, `endsWith`/`ends_with` (all three skipped when the value is falsy),
  `greaterThan`/`>`, `greaterThanOrEqual`/`>=`, `lessThan`/`<`, `lessThanOrEqual`/`<=` (no empty check),
  `in` (an empty array is `$in: []`: matches nothing) / `notIn` (skipped when empty), `isNull`/`isNotNull`,
  `between`/`notBetween` (date: `{from,to}` or `[a,b]`; number: `[min,max]`, where between also accepts one open bound
  but notBetween needs both; other types: `[a,b]`), `before`/`after` (date: before the start of day, or after the end of day).
  Unknown operators log a warning and are ignored.
- One condition is returned as-is. Several are combined with `{ $and }` (`:684`).

### `mergeWhere` (`:764`)

`undefined`/`null` parts are skipped; **an empty `{}` part becomes "match nothing"** (`matchNothing()` =
`{ [pk]: { $in: [] } }`), so an empty `ctx.scope` hides everything. A top-level key that is already present moves the
later copy into `$and`. A `$and` arriving when `result.$and` is already an array is concatenated.

### `resolveRelationFilters` (`:694`)

- `rel->field` or `rel->nested->field`. **SQL**: becomes a nested condition `{ rel: { field: value } }`, which
  MikroORM joins (`:728-735`). **Mongo**: first `em.find(target, { field: value }, { fields: [pk] })`, then
  `{ rel: { $in: ids } }` (`:737-742`).
- Two filters on the same relation are both applied through `$and` (`add`, `:700`). `$and`/`$or` arrays are resolved recursively.
- An unknown relation or a property that is not a relation **throws** (`... is not a relation`); a Mongo lookup
  error propagates. Nothing is dropped (Gamnoid #40).

## Sorting, pagination, projection

- `buildOrderBy` (`:815`): the sort field goes through `mapField`. An unknown non-dotted field falls back to the pk.
  Dotted paths are passed through unchecked. The default direction is `asc`.
- `list` (`:975`): `perPage || 10`, `page || 1`, `offset = (page-1)*limit`. The page cap lives in
  `listQuery.ts:111-119`, not here. `skipCount` loads `limit+1` rows, and `total` becomes the lower bound `offset+rows`
  with `counted: false` (`:996-1013`). Otherwise it runs `find` then `count`, sequentially on the same EM (`:1017-1018`).
- `populate` goes through `buildPopulate` (`:879`), which skips non-relations with a warning. Results pass through
  `reducePopulated` (`:831`): with `select`, only those fields plus the key are kept. Without `select`, scalar, embedded
  and m:1 properties are kept, minus `hidden`, `lazy` and secret-looking names (`SECRET_PROPERTY`, `:48`).
- `projection` (`:918`): sets `fields` only when `select` is given. It returns `undefined` (all columns) if any
  selected property is computed (`persist: false`), a formula, or embedded.

## Grouping (`listGrouped`, `:1039`)

`params.grouping` (`{ by[], metrics[] }`, metric ops `count|sum|avg|min|max|first|last|countDistinct|ratio`).
SQL uses the query builder with `raw()` selects and `groupBy` (`:1107`). Mongo uses a `$group`/`$project` pipeline, preceded by
an id pre-match (`:1199`). `ratio` is computed afterwards (a zero denominator becomes 1, `precision ?? 2`). **Sorting and
pagination of groups happen in memory** after every group has been loaded (`:1064-1083`).

## Config

- Constructor `searchableFields = []` (`:61`).
- `list` defaults: `perPage` 10, `page` 1 and `sortDirection` `'asc'` (`:981-985`). `listGrouped` uses the same defaults (`:1080-1081`).
- `globalSearch` limit 5 (`:1328`).
- `primaryKeyWhere` numeric types: `primaryKey.ts:3`. The adapter's own list is `MikroOrmAdapter.ts:27-38`.

## Extension points & hooks

- Replace the adapter class with `panel.databaseAdapter(Cls)` (`Panel.ts:786`). The constructor signature must be `(orm, entity, searchableFields)`.
- Widgets and hooks reuse list filters with `ctx.databaseAdapter?.buildFiltersQuery(ctx.listParams)` (`DataAdapter.ts:67-72`).
- The adapter fires no hooks. Resource hooks wrap it in `src/Resource.ts` (see `resource.md`).

## Gotchas

1. **`delete` is a native delete** (`:275`). MikroORM entity hooks, cascades and orphan removal do not run, and the
   result echoes the input ids even if nothing was deleted.
2. **`findById` throws database errors** and answers `null` only for a missing row or an id that cannot be a key.
   Callers that relied on `null` for a broken query now get the error (a 500 at the HTTP layer).
3. **`coerceId` treats `bigint` as numeric** (`NUMERIC_TYPES` includes `bigint`, `:33`, used at `:128-137`).
   Large ids lose precision. `primaryKeyWhere` deliberately keeps bigint ids as strings (`primaryKey.ts:3, 25`).
   The two helpers disagree. Also `Number('')` is `0`, so an empty id string looks up pk 0.
4. **Search on a formula / non-persisted property still uses MikroORM `$like`/`$ilike`** without `ESCAPE`: on
   SQLite a term with `%` or `_` matches nothing there. Columns (own or through relations) use `searchFragment`.
   No PostgreSQL/MySQL server runs in the tests: the fragments are unit-tested (`test/searchModes.test.ts`); the 5.0
   review ran the adapter's search against MySQL 9.6 (`%`, `_`, `!`, `\`, quotes, a relation path) and checked the
   PostgreSQL 17 `ilike … escape '!'` semantics by hand.
5. **The grouped SQL path hard-codes backtick identifiers** in `raw()` (`:1114-1161`), and `metric.name` and
   `grouping.by` are interpolated unescaped. Backticks look incompatible with PostgreSQL, and no Postgres test exists.
   Never build `grouping` from request data.
6. **Dates are interpreted in server local time.** Range `to`, date `equals` and `before`/`after` call
   `setHours(...)` (`:334, 475, 654, 666`), while `new Date('YYYY-MM-DD')` parses as UTC midnight. On a server that
   is not on UTC, the day boundaries shift.
7. **Any `{from|to}` object becomes a _date_ range** (`:322-340`). A numeric range filter sent as `{from, to}`
   is converted to `Date`s. Use query-builder `between` with `dataType: 'number'` instead.
8. **A relation filter on an unknown relation throws.** On Mongo, a relation filter loads every matching target id
   with no limit. Grouping on Mongo pre-loads every matching pk too.
9. **An empty array filter matches nothing** (`$in: []`), and so does `in` with `[]` in a query-builder rule. The
   panel drops a client's empty array before the hooks; a hook that wants "no filter" must delete the key.
10. `aliasIds` (`:148`) adds `_id`/`id` to _every_ nested object that has one of them, JSON columns included.
11. `pickKnownProps` silently drops unknown keys on create and update (`:170-180`). A typo in a field name is not an error.
12. `isMongo()` is detected by `driver.constructor.name === 'MongoDriver'` (`:107`). `OrmManager.getDriverKind()` uses
    `.includes('Mongo')` (`OrmManager.ts:104`). A subclassed driver can be classified differently by each.
13. Outside a request (scripts, cron, `plugin.boot`), `this.orm.em` is the global EM. MikroORM refuses it unless
    `allowGlobalContext` is set, which the tests set (`test/MikroOrmAdapter.sqlite.test.ts`). Run such code inside
    `RequestContext.create(orm.em, …)` or pass a fork. `Panel.ts:1917` and `Panel.ts:2254` show how the panel forks.
14. `sqlSchema` accepts only plain identifiers (`/^[A-Za-z_][A-Za-z0-9_]*$/`, `sqlSchema.ts:57`). `sqlDialect`
    throws on Mongo and other platforms (`sqlSchema.ts:35`). Checks run immediately. `addSql` runs after `up()` returns.

## Tests

- `npx vitest run test/searchModes.test.ts` (fragments per dialect, modes on SQLite and Mongo, requireSearch,
  globallySearchable), `test/failClosedFilters.test.ts`, `test/scopeChannel.test.ts`, `test/findManyErrors.test.ts`.
- `test/adapterSuite.ts`: the shared suite (create, find, update, delete, list, filters, search, query builder,
  grouping, `buildFiltersQuery`, `listRelated`), run by
  `npx vitest run test/MikroOrmAdapter.sqlite.test.ts` and `npx vitest run test/MikroOrmAdapter.mongo.test.ts`.
- `npx vitest run test/findManyIds.test.ts`, `test/perfRelationFilters.test.ts`, `test/perfListProjection.test.ts`,
  `test/perfTableWidgets.test.ts`, `test/relationSearchAccess.test.ts`.
- `npx vitest run test/primaryKeyWhere.test.ts`, `test/sqlSchema.test.ts`, `test/authUserPrimaryKey.test.ts`.
