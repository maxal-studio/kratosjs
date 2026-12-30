# plugin-permissions — `@maxal_studio/kratosjs-plugin-permissions`

Repo: `/Users/dajanvulaj/Sites/kratosjs-plugin-permissions` (its own git repo, a sibling of this one). Version 5.2.2 (unreleased; npm has 5.2.1). A list follows the role's columns, the record page its fields (form and `view()`). Paths are relative to that repo unless prefixed "core".

## Purpose

Role-based access control for a KratosJs panel. Roles are `AdminPermissions` rows; the plugin attaches a nullable `role` **m:1 relation** (`User → AdminPermissions`) to the app's user entity, so users reference a role by **id** (`patchUserEntity`, `src/PermissionsPlugin.ts:632-662`), and puts the role id on the signed-in user (`addRoleToUsers`, `:583-625`). It filters metadata, form/table schemas, page blocks, records, capabilities and actions through core's panel filter hooks, and ships a super-admin-only Permissions editor page.

## Location & layout

| Path                                                                  | Role                                                                                                                                                                                                                                                                                             |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/index.ts`                                                        | Barrel                                                                                                                                                                                                                                                                                           |
| `src/PermissionsPlugin.ts`                                            | Plugin: options, user-entity patch, role on the user, all filter hooks, widget 403, `/permissions/*` routes, fresh-auth step, `superAdminOnly`, `roleAssignmentHooks`                                                                                                                            |
| `src/permissionsHelper.ts`                                            | The rules: `isSuperAdmin`, `isSuperAdminRole`, `getPermissionsForRole`, `normalizeFieldPermission`, `hasResourceAccess`, `hasPageAccess`, `canRunAction`, `exportActionNames`, `grantedWidgets`, `filterFormSchema`, `filterTableSchema`, `blockIdentifier`, `filterPageBlocks`, `filterRecords` |
| `src/permissionsController.ts`                                        | Route handlers `getPermissions`, `savePermissions`, `getAllRoles`, `getStructure`, `editorUrl` + (de)normalisation                                                                                                                                                                               |
| `src/structureHelper.ts`                                              | `getPanelStructureData(panel)`: every resource's fields/columns/actions (export actions left out, `exportable` flag)/widgets/tabs and every page's block keys, for the editor                                                                                                                    |
| `src/AdminPermissionsResource.ts`                                     | Resource `admin-roles` (CRUD of roles + `editPermissions` row action)                                                                                                                                                                                                                            |
| `src/adminPermissionsHooks.ts`                                        | `admin-roles` hooks: slug at create only, fixed roles, delete guards, editor payload carry (`EDITOR_PERMISSIONS`)                                                                                                                                                                                |
| `src/entities/AdminPermissions.ts`                                    | Entity + `ResourcePermission` / `PagePermission` / `FieldPermissions` / `FieldLevel` types                                                                                                                                                                                                       |
| `src/schema.ts`                                                       | `entities(driver)`, `migrations` for apps that run their own migrations                                                                                                                                                                                                                          |
| `src/migrations/sql/Migration20250103000002CreateAdminPermissions.ts` | Creates `admin_permissions`                                                                                                                                                                                                                                                                      |
| `src/migrations/sql/roleColumnMigration.ts`                           | `roleColumnMigration({ table, column?, name? })`: `role_id` + FK (+ index on MySQL/SQLite) on the app's user table                                                                                                                                                                               |
| `src/PermissionsPage.ts`, `src/PermissionsEditorBlock.ts`             | Hidden page `permissions` with block `permissions-editor` (`?role=` → `initialRole`)                                                                                                                                                                                                             |
| `src/customFields/*`                                                  | Server field classes `SetAll`, `ToggleAll`, `ToggleFullAccess`                                                                                                                                                                                                                                   |
| `src/db.ts`                                                           | `getPermissionsEm()`, `getPermissionsEntity()`, `getPermissionsPanel()` (module-level panel/entity)                                                                                                                                                                                              |
| `src/client/*`                                                        | React: editor block, resource/page cards (Export toggle), custom fields; `permissionUtils.ts` `levelOf`/`setFieldLevel` read shorthands as the server does; `src/client/index.ts` manifest                                                                                                       |
| `test/*.test.ts`, `test/panel.ts`                                     | HTTP tests on a real SQLite panel (`startPanel`, `createTestClient(...).actingAs`)                                                                                                                                                                                                               |

`package.json` declares `kratosjs.client` → `/client`, bundled by `virtual:kratos-client`.

## Public API (`src/index.ts`)

`PermissionsPlugin` (+ static `markSuperAdminRole(id)`, `getPanel()`, `getEntity()`), type `PermissionsPluginOptions`, `superAdminOnly`, `roleAssignmentHooks`, `PermissionsPage`, `PermissionsEditorBlock`, `AdminPermissionsResource`, `adminPermissionsHooks`, `serializeRole`, `createAdminPermissionsEntity`, types `IAdminPermissions`, `ResourcePermission`, `PagePermission`, `FieldLevel`, `FieldPermissions`, `SetAll`, `ToggleAll`, `ToggleFullAccess`, `ToggleFullAccessTargets`, `export *` of `permissionsController` and `permissionsHelper` (incl. `ROLE_RESOURCE_SLUG = 'admin-roles'`, `PERMISSIONS_PAGE_SLUG = 'permissions'`, `SUPER_ADMIN_SLUG = 'admin'`, `EXPORT_ACTION = 'export'`, `blockIdentifier`, `isSuperAdminRole`), `getPermissionsEm`, `getPermissionsEntity`, `entities`, `migrations`, `Migration20250103000002CreateAdminPermissions`, `roleColumnMigration` + type `RoleColumnMigrationOptions`.

## Role model & how the role reaches the user

- `patchUserEntity` (`src/PermissionsPlugin.ts:632-662`) finds the entity named `options.userEntityName ?? 'User'` among registered resources, else on the auth user sources (`userEntityFromAuth`, `:665-678`), and calls `addProperty('role', undefined, { kind: 'm:1', entity: () => AdminPermissions, nullable: true })`. Idempotent via `__kratosRolePatched` / existing `meta.properties.role`.
- **The plugin adds `role` to the serialized user** (`addRoleToUsers`, `:583-625`): for every user source named by a guard (`panel.auth().getGuardNames()` → `getGuard(n).users` → `getUserSource(name)`) whose `entity` is the user entity and that is not `foundIsSerialized`, it wraps `source.serialize` in place so a result without `role` gets `roleIdOf(raw.role)`. An app's own `role` (from `serializeUser`/`extendUser`) wins. Core has no plugin API to extend the user (core `docs/modules/plugins-api.md`), so this wraps core's `BoundUserSource` (core `src/auth/users.ts`); core calls `serialize` per request in `loadUser` (session and token guards alike; tests `test/serializedRole.test.ts`), so role changes apply at the next request, or after `auth({ cacheMs })` when the app caches sessions. Other sources are warned about at register. Core's comments saying plugins must not add `role` (core `src/auth/normalizeRole.ts:29`, `src/auth/serializeUser.ts:11`) are now out of date.
- A signed-in user without `role` is denied everything and logged once per user id (`hasRole`/`warnWithoutRole`, `:171-196`, capped at 1000 ids).
- The user table's `role_id` column/FK is **not** in the plugin's own migration: `roleColumnMigration({ table })` adds it, or `updateSchema` does.

## Permission shape (`src/entities/AdminPermissions.ts:5-45`)

```ts
resources[slug] = { access, create, read, update, delete: boolean, export?: boolean,
  fields?:  FieldPermissions, columns?: FieldPermissions,   // map | boolean | 'all' | 'none' | level
  actions?: string[] | Record<name, boolean>, widgets?: same, tabs?: string[] }
pages[slug] = { access: boolean, blocks?: Record<blockIdentifier,'hidden'|'visible'|boolean> }
```

`normalizeFieldPermission` (`src/permissionsHelper.ts:128-169`): `undefined` → `hidden`; `true`/`'all'`/`'true'` → `editable`; `false`/`'none'`/`'false'` → `hidden`; `'hidden'|'readonly'|'editable'` applies to every field; object → per name, missing name → `hidden`. The client's `levelOf` (`src/client/permissionUtils.ts:17-29`) mirrors it (test `src/client/permissionUtils.test.ts`), and `setFieldLevel` (`:39-53`) expands a shorthand into a map before changing one name.

## Deny-by-default behaviours

- No user / no `role`: metadata resources+pages emptied, form components `[]`, table columns/actions/bulkActions/headerActions/widgets `[]`, page blocks `[]`, page access false, records `[]`, all capabilities false (`src/PermissionsPlugin.ts:315-494`).
- Unknown role id → `DEFAULT_DENY_PERMISSIONS` (`src/permissionsHelper.ts:27-35`).
- Resource missing or `access !== true` → hidden from nav, capabilities false; capabilities are ANDed with the resource's own flags.
- Fields/columns/actions/widgets/export: denied unless granted.
- **Allow-by-default exceptions:** tabs show all when `tabs` is unset; page blocks are visible unless their key is set to hidden/false; record keys that are not a form field or table column pass through unfiltered; system keys `_id, id, createdAt, updatedAt, __v` always pass.
- `admin-roles` resource and `permissions` page: never granted to non-super-admins, whatever is saved; `filterRecords` also returns `[]` for `admin-roles` to them.
- A role without `access`, and a user without a role, gets a table with nothing in it (`withoutContent`, 5.2.2: filters, tabs and default sort too, on any core). Filters and sort on a single hidden column are core's job (`visibleTable`, 5.6). Tests: `test/tableRights.test.ts`.

## Data filter (`filterRecords`, `src/permissionsHelper.ts:846-`)

Core 5 calls `dataFilter(records, slug, operation, user, details?)` with `DataOperation = 'create'|'read'|'update'|'delete'|'list'|'findById'|'action'|'export'` and `details = { action?, format? }` (core `src/panel/PanelHooks.ts`). `operationAllowed` (`:809-844`): `list`/`findById` → `read`; `'action'` → `read` + `details.action` granted (`hasActionAccess`); `'export'` → `hasExportAccess` (access + read + `export === true`); unknown operations → denied. Lists and exports use column permissions first, single records field permissions first; hidden dotted columns are removed from populated relations. An action declared `.writes()` also needs `canEdit` (core). Writes validate against the filtered form (core `src/panel/recordAccess.ts`).

## Actions and exports

`registerActionAccessCheckHook` → `canRunAction` (`src/PermissionsPlugin.ts:497-503`, `src/permissionsHelper.ts:251-273`): an export action (`EXPORT_ACTION = 'export'` for core's plain export, which core 5.0 runs only for a table without export actions for the format: otherwise it answers 400 `export_action_required` before this hook; or a header/bulk action with `export` set, found by `exportActionNames(panel, slug)` `:218-232` through `panel.resourceTable(registered).toJSON()`) needs `hasExportAccess`; any other action needs its name granted. `filterTableSchema` (`:500-585`) strips buttons the same way (export actions follow the export grant, also in `headerActions`). The editor's structure lists export actions not as `actions` but as `exportable: true` (`src/structureHelper.ts`).

Masked fields (KratosJs 5.4): core asks the same hook for the action `reveal:<field>`, so it is denied until granted. `revealActions()` in `src/structureHelper.ts` lists them among a resource's actions, read from core's internal `panel.masking` (`fieldsOf`, `revealOf`). Tests: `test/maskedFields.test.ts` (skipped on a core without `mask`).

Core gap: `handleExport` (core `src/panel/controllers/CrudController.ts`) does not check `table.isExportable()`; the csv-export plugin 5.0 refuses non-exportable tables in its exporter. Another exporter registered by an app does not.

## Widgets

The table-schema hook calls `refuseDeniedWidgets` (`src/PermissionsPlugin.ts:210-244`) before filtering, for non-super-admins: only on `POST /:slug/widgets` (read from `getRequestContext().request`: method, path, `params.resource`, body `names`), it throws `ForbiddenError` 403 `widget_denied` when no widget of the table is granted, or a requested `names` entry is denied (`grantedWidgets`, `src/permissionsHelper.ts:484-498`). The thrown error goes through core `handleWidgets` → `sendError`. `GET /:slug/schema/table` keeps filtering silently.

## Page blocks

`blockIdentifier(block)` (`src/permissionsHelper.ts:587-598`) is the one key used by the filter and the editor structure: `title` → widget `label`/`name` → `form.name` → `table.resource` → top-level `resource` (`TableBlock.forResource()`) → `id` → `name` → `block-<type>`. No index fallback (it collided with a form's result blocks, which also pass through `pageBlocksFilter`).

## Super admin

`isSuperAdminRole(record)` (`src/permissionsHelper.ts:77-85`): the record's id is in the configured id set, or its slug is `SUPER_ADMIN_SLUG` (`admin`). `isSuperAdmin(user)` (`:87-100`) loads the user's role and uses it; every check (hooks, `editPermissions`, `getAllRoles`, save, delete) goes through these — no `=== 'admin'` compares remain. Ids come from `options.superAdminRoleIds` (replaces the set) or `PermissionsPlugin.markSuperAdminRole(id)` (adds). Super admins bypass every filter.

`roleAssignmentHooks(userEntity)` (`src/PermissionsPlugin.ts:95-140`) is attached to every resource on the user entity, at `register()` and again in `boot()` (`:685-707`): non-super-admins may not set `role` on create, change it on update (an unchanged role passes), or update/delete a super-admin user (403). With no request user a create with a role is refused too. **A super admin's role change needs fresh auth too** (E2 review): a create with a role or an update that changes it (the user resource's role select) goes through `confirmRoleChange` → `panel.auth().assertFreshAuth(req, 'permissions.save')` (or the plugin's `requireFreshAuth` options; `false` turns it off), `403 fresh_auth_required` otherwise; other edits and an unchanged role need none; writes from code outside a request are not checked. Otherwise a stale super-admin session could make any account a super admin while the editor's save was guarded. Test: `test/roleAssignmentFresh.test.ts`.

## `admin-roles` resource (`src/AdminPermissionsResource.ts`, hooks `src/adminPermissionsHooks.ts:79-`)

Form: hidden `role` (+ visible on view), `name` (required, 2–100), `description` (required; entity type `text`, as in the migration). `serializeRole`: lowercase, spaces→`_`, digits removed, non `[a-z_]` removed, `_` collapsed/trimmed.

- `beforeCreate`: `fixedRoles` → 403 `roles_fixed`; slug = serialized `role` or `name`; `''` → 400 `role_slug_invalid`.
- `beforeUpdate`: a `role` other than the stored one → 400 `role_slug_fixed`; otherwise `role` is dropped. Over HTTP the update validator already drops the hidden `role` field, so another slug is ignored (test "an update that sends another slug does not change it"); the 400 is for code that calls the resource with `role`; `fixedRoles` + a name change → 403 `roles_fixed`.
- `beforeDelete`: `fixedRoles` → 403; a super admin role → 403 `super_admin_role`; `em.count(userEntity, { role: { $in: ids } }) > 0` → 409 `role_in_use` (`ConflictError`, `details.users`).
- `beforeValidate`/`afterValidate` carry `data[EDITOR_PERMISSIONS]` (a symbol key, so JSON from a client can never set it) past the form validation into `resources`/`pages`: only the editor's save writes permissions through the resource.
- Capabilities: with `fixedRoles`, `canCreate`/`canDelete` false on `admin-roles` for everyone (`src/PermissionsPlugin.ts:442-494`).
- Row action `editPermissions` redirects to `editorUrl(slug)` (`/page/permissions?role=<encoded>`), and for a super admin role answers a "full access" message.

## Routes (all `adminRoute(panel)` + `superAdminOnly`, `src/PermissionsPlugin.ts:509-556`)

| Route                          | Handler (`src/permissionsController.ts`)                                                              |
| ------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `GET /permissions/data?role=`  | `getPermissions` `:91-118` — by slug; default role `"editor"`; arrays → `{name:true}` maps for the UI |
| `POST /permissions/save?role=` | `savePermissions` `:166-226` (+ the fresh-auth step, on by default)                                   |
| `GET /permissions/roles`       | `getAllRoles` `:228-252` — all rows except super admin roles (`isSuperAdminRole`)                     |
| `GET /permissions/structure`   | `getStructure` → `getPanelStructureData`                                                              |

`savePermissions`: body `{ role, resources, pages }`; 400 `role_required`; without `?role=` it answers a redirect to `editorUrl(role)`; body role ≠ query role → 400 `role_mismatch`; unknown slug → 404 `role_not_found` (it no longer creates roles); super admin role → 400 `super_admin_role`. Then `panel.createResourceInstance(admin-roles).update(id, { [EDITOR_PERMISSIONS]: normalized })`, so every `admin-roles` hook runs (the app's, the logging plugin's), with `ctx.user` from the request context.

Fresh auth (on by default, E2): `freshAuthMiddleware` (`:563-567`) puts core's `requireFreshAuth(panel, 'permissions.save')` before the save handler, so the app's `auth({ freshAuth: { require: { 'permissions.save': … } } })` applies (`false` there turns it off). The option takes `true` (default, the action name), `false` (no step) or `{ within?: string | number, methods? }` (options passed instead of the name; the app's `'permissions.save'` setting then does not apply). Tested through real core in `test/editorSave.test.ts` ("fresh auth for the save (on by default)": 403 `fresh_auth_required` for an `actingAs` client, 200 after `POST /auth/confirm`, 200 right after a sign-in, `false` turns it off). `test/panel.ts` turns `'permissions.save'` off in the app config by default (`freshAuth` start option) so other tests can save as `actingAs`.

## Config (`PermissionsPluginOptions`, `src/PermissionsPlugin.ts:143-169`)

| Option              | Default                                  |
| ------------------- | ---------------------------------------- |
| `superAdminRoleIds` | none; slug `admin` is always super admin |
| `userEntityName`    | `'User'`                                 |
| `fixedRoles`        | `false`                                  |
| `requireFreshAuth`  | `true` (core's `'permissions.save'`)     |

## Migrations for apps that run their own

`entities(driver = 'sql')` and `migrations` (`src/schema.ts`), and `roleColumnMigration({ table, column = 'role_id', name })` (`src/migrations/sql/roleColumnMigration.ts:40-`): class `Migration20261221000000PermissionsRoleColumn<PascalTable>`; PostgreSQL `int null` + FK `<table>_role_id_foreign` `on delete set null` (no index, as MikroORM 7 makes it); MySQL `int unsigned null` + index `<table>_role_id_index` + FK; SQLite column with inline FK + index. Test `src/migrations/sql/roleColumn.test.ts` requires an empty `getUpdateSchemaSQL` after the migrations, on SQLite and, with `TEST_POSTGRES_URL` / `TEST_MYSQL_URL`, PostgreSQL and MySQL (files then run one at a time, `vitest.config.ts`).

## Gotchas

- Register the user resource (or an `entityUsers({ entity })` source) before/with the plugin, or the role relation isn't patched (warning only).
- Module-level state: `panelInstance`, `entityInstance`, the role-hooks `config` (`src/adminPermissionsHooks.ts:51`), `superAdminRoleIds`, static `AdminPermissionsResource.entity`. Two panels in one process share them; `superAdminRoleIds` option _replaces_ the set.
- The serializer wrap is marked per user source (`Symbol.for('kratosjs.permissions.roleAdded')`): a second panel on the same auth service does not wrap twice.
- Page block keys from translated titles change with the locale: give restricted blocks an id or name.
- `tabs` saved as an object (not via the editor) is ignored → all tabs shown (arrays only). The editor keeps `tabs` unset for a role without it (`isTabAllowed`/`setTabAllowed`, `src/client/permissionUtils.ts`): it used to load it as `{}` and save `[]`, hiding every tab.
- Core gap: an export without `action` (`POST /:slug/export { format }`) runs as `'export'` and skips the visible/disabled conditions of the table's export actions; the plugin cannot see those conditions (core `handleExport`).
- `isSuperAdmin` / `getPermissionsForRole` each `findOne` the role per hook call; no cache beyond the request EM's identity map.

## Dependency on core

Peers: `@maxal_studio/kratosjs ^5.0.0`, `@maxal_studio/kratosjs-react ^5.0.0`, `@mikro-orm/core ^7.0.0`, `@mikro-orm/migrations ^7.0.0` (optional), `react ^19`, `react-hook-form ^7`. `@mikro-orm/migrations` is optional and only its types are imported: the migrations extend `src/migrations/sql/SqlMigration.ts` (test: `test/optionalMigrations.test.ts`).
Uses core 5: `DataOperation`/`DataFilterDetails`, `panel.auth()` (`getGuardNames`, `getGuard`, `getUserSource`), `getRequestContext`, `panel.resourceTable`, `createResourceInstance(...).update`, `ConflictError`/`NotFoundError`/`BadRequestError`/`ForbiddenError` with `{ code }`, `sqlDialect`, `Plugin.boot()`, and `requireFreshAuth`.
Tests use the installed copy in `node_modules/@maxal_studio/kratosjs`: install core's packed build (`npm pack` in core, then `npm install --no-save <tgz>` in the plugin), never `file:`. A clean clone builds with `npm ci && npm run build`: the lockfile holds the peers (all five plugins, since 2026-12-30; made with `npm install --package-lock-only --legacy-peer-deps=false`, npm leaves peers out with `legacy-peer-deps`).

## Build / test

```sh
cd /Users/dajanvulaj/Sites/kratosjs-plugin-permissions
npm run build    # rm -rf dist && tsc -p tsconfig.server.json && tsc -p tsconfig.client.json
npm test         # vitest run (src/**/*.test.ts, test/**/*.test.ts)
npx vitest run test/dataOperations.test.ts
TEST_POSTGRES_URL=postgresql://… TEST_MYSQL_URL=mysql://… npx vitest run src/migrations
```
