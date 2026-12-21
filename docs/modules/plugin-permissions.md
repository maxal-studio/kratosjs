# plugin-permissions — `@maxal_studio/kratosjs-plugin-permissions`

Repo: `/Users/dajanvulaj/Sites/kratosjs-plugin-permissions` (its own git repo, a sibling of this one). Version 4.0.0. Paths are relative to that repo unless prefixed "core".

## Purpose

Role-based access control for a KratosJs panel. Roles are `AdminPermissions` rows; the plugin attaches a nullable `role` **m:1 relation** (`User → AdminPermissions`) to the app's user entity, so users reference a role by **id** (`src/PermissionsPlugin.ts:149-158`, `:472-501`). It filters metadata, form/table schemas, page blocks, records, capabilities and actions through core's panel filter hooks, and ships a super-admin-only Permissions editor page.

## Location & layout

| Path                                                                  | Role                                                                                                                                                                                                                                   |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/index.ts`                                                        | Barrel                                                                                                                                                                                                                                 |
| `src/PermissionsPlugin.ts`                                            | Plugin: options, user-entity patch, all filter hooks, `/permissions/*` routes, `superAdminOnly`, `roleAssignmentHooks`                                                                                                                 |
| `src/permissionsHelper.ts`                                            | The rules: `isSuperAdmin`, `getPermissionsForRole`, `normalizeFieldPermission`, `hasResourceAccess`, `hasPageAccess`, `canRunAction`, `filterFormSchema`, `filterTableSchema`, `filterPageBlocks`, `filterRecords`, super-admin id set |
| `src/permissionsController.ts`                                        | Route handlers `getPermissions`, `savePermissions`, `getAllRoles`, `getStructure` + (de)normalisation                                                                                                                                  |
| `src/structureHelper.ts`                                              | `getPanelStructureData(panel)`: every resource's fields/columns/actions/widgets/tabs and every page's blocks, for the editor                                                                                                           |
| `src/AdminPermissionsResource.ts`                                     | Resource `admin-roles` (CRUD of roles + `editPermissions` row action)                                                                                                                                                                  |
| `src/adminPermissionsHooks.ts`                                        | `beforeCreate`/`beforeUpdate`: derive `role` slug from `name`                                                                                                                                                                          |
| `src/entities/AdminPermissions.ts`                                    | Entity + `ResourcePermission` / `PagePermission` types                                                                                                                                                                                 |
| `src/migrations/sql/Migration20250103000002CreateAdminPermissions.ts` | Creates `admin_permissions`                                                                                                                                                                                                            |
| `src/PermissionsPage.ts`, `src/PermissionsEditorBlock.ts`             | Hidden page `permissions` with block `permissions-editor` (`?role=` → `initialRole`)                                                                                                                                                   |
| `src/customFields/*`                                                  | Server field classes `SetAll`, `ToggleAll`, `ToggleFullAccess`                                                                                                                                                                         |
| `src/db.ts`                                                           | `getPermissionsEm()`, `getPermissionsEntity()` (module-level panel/entity)                                                                                                                                                             |
| `src/client/*`                                                        | React: editor block, resource/page cards, custom fields; `src/client/index.ts` manifest (fields `set-all`, `toggle-all`, `toggle-full-access`; block `permissions-editor`)                                                             |

`package.json:23-25` declares `kratosjs.client` → `/client`, bundled by `virtual:kratos-client`.

## Public API (`src/index.ts`)

`PermissionsPlugin` (+ static `markSuperAdminRole(id)`, `getPanel()`, `getEntity()`), `superAdminOnly`, `roleAssignmentHooks`, `PermissionsPage`, `PermissionsEditorBlock`, `AdminPermissionsResource`, `createAdminPermissionsEntity`, types `IAdminPermissions`, `ResourcePermission`, `PagePermission`, `SetAll`, `ToggleAll`, `ToggleFullAccess`, `ToggleFullAccessTargets`, `export *` of `permissionsController` and `permissionsHelper` (incl. `ROLE_RESOURCE_SLUG = 'admin-roles'`, `PERMISSIONS_PAGE_SLUG = 'permissions'`), `getPermissionsEm`, `getPermissionsEntity`.
The migration class is **not** exported from the barrel; it is registered internally on SQL only (`src/PermissionsPlugin.ts:196-198`).

## Role model & how the role reaches the user

- `patchUserEntity` (`:472-501`) finds the entity named `options.userEntityName ?? 'User'` **among registered resources** and calls `addProperty('role', undefined, { kind: 'm:1', entity: () => AdminPermissions, nullable: true })`. Idempotent via `__kratosRolePatched` / existing `meta.properties.role` (`:489`).
- **The plugin does NOT add `role` to the serialized user** (no `extendUser`/`serializeUser` in the repo). Core's `defaultSerializeUser` omits `role` (core `src/auth/serializeUser.ts:10-23`). The app must add `panel.auth({ extendUser: (user) => ({ role: user.role }) })` (README "Flow the role into auth"); core then normalises a relation/ref to its id (`withNormalizedRole`, core `src/auth/normalizeRole.ts:34-39`; JWT keeps `role` only when present, core `src/auth/jwt.ts:66-72`). Existing sessions need re-login to get `role` in the JWT.
- Without `role` on `AuthUser`, **every** hook denies everything — including for intended super admins.
- The user table's `role_id` column/FK is **not** in the plugin's migration (README "SQL note"): add it in the app's migrations or via `updateSchema`.

## Permission shape (`src/entities/AdminPermissions.ts:4-31`)

```ts
resources[slug] = { access, create, read, update, delete: boolean,
  fields?:  Record<name,'hidden'|'readonly'|'editable'> | boolean | string,
  columns?: same, actions?: string[], widgets?: string[], tabs?: string[] }
pages[slug] = { access: boolean, blocks?: Record<identifier,'hidden'|'visible'|boolean> }
```

`normalizeFieldPermission` (`src/permissionsHelper.ts:103-141`): `undefined` → `hidden`; `true`/`'all'`/`'true'` → `editable`; `false`/`'none'`/`'false'` → `hidden`; `'hidden'|'readonly'|'editable'` string applies to every field; object → per name, missing name → `hidden`; anything else → `hidden`. `actions`/`widgets` accept an array or a `{ name: true }` object (`:262-337`).

## Deny-by-default behaviours

- No user / no `role`: metadata resources+pages emptied, form components `[]`, table columns/actions/bulkActions/widgets `[]`, page blocks `[]`, page access false, records `[]`, all capabilities false (`src/PermissionsPlugin.ts:215-339`, `:353-361`).
- Unknown role id → `DEFAULT_DENY_PERMISSIONS` (`src/permissionsHelper.ts:17-20`, `:80-97`).
- Resource missing or `access !== true` → hidden from nav, capabilities false (`src/PermissionsPlugin.ts:234-238`, `:383-390`). Capabilities are ANDed with the resource's own flags (`:394-401`).
- Fields/columns/actions/widgets: deny when not granted.
- **Allow-by-default exceptions:** tabs show all when `tabs` is unset (`src/permissionsHelper.ts:563-570`); page blocks are visible unless their identifier is set to hidden/false (`:628-632`); record keys that are not a form field or table column pass through unfiltered (`:791-796`); system keys `_id, id, createdAt, updatedAt, __v` always pass (`:783`).
- `admin-roles` resource and `permissions` page: never granted to non-super-admins, whatever is saved (`src/PermissionsPlugin.ts:235`, `:242`, `:369-376`; `src/permissionsHelper.ts:201-203`, `:351-353`).

## Data filter (`filterRecords`, `src/permissionsHelper.ts:827-881`)

Core calls `dataFilter(records, slug, operation, user)` with `DataOperation = 'create'|'read'|'update'|'delete'|'list'|'findById'` (core `src/panel/PanelHooks.ts:4`). Mapping: `list`/`findById` → `read`, others to themselves (`:845-854`); no access → `[]`. Lists use column permissions first, single records use field permissions first (`:799-805`); hidden dotted columns (`author.email`) are removed from populated relations (`:811-818`). **Row/bulk actions authorize their target ids with `'update'`** (core `src/panel/controllers/CrudController.ts:716-727`), so running an action on records needs `update` as well as the action grant. Writes validate against the filtered form (core `src/panel/recordAccess.ts:7-26`), so hidden/readonly fields can't be set.

## Actions

`registerActionAccessCheckHook` → `canRunAction` (`src/PermissionsPlugin.ts:407-411`, `src/permissionsHelper.ts:190-206`) authorizes custom/bulk/header actions and export execution by name; the table filter also strips buttons (`:508-542`).

## Super admin

`isSuperAdmin(user)` (`src/permissionsHelper.ts:64-74`): `user.role` is in the configured id set, **or** the role row's slug `role === 'admin'`. Ids come from `options.superAdminRoleIds` (`setSuperAdminRoleIds`, replaces the set) or `PermissionsPlugin.markSuperAdminRole(id)` (adds). Super admins bypass every filter.

`roleAssignmentHooks(userEntity)` (`src/PermissionsPlugin.ts:88-131`) is attached to **every resource on the user entity**, at `register()` and again in `boot()` (`:509-531`) to cover resources registered by later plugins: non-super-admins may not set `role` on create, change it on update (an unchanged role passes), or update/delete a super-admin user (403 `ForbiddenError`). With no request user (seeders through the resource pipeline) a create with a role is refused too.

## `admin-roles` resource (`src/AdminPermissionsResource.ts`)

Form: hidden `role` (+ visible on view), `name` (required, 2–100), `description` (required). Default resource flags → create/edit/delete enabled for super admins. Slug derivation `serializeRole` (`src/adminPermissionsHooks.ts:10-32`): lowercase, spaces→`_`, **digits removed**, non `[a-z_]` removed, `_` collapsed/trimmed. `beforeCreate` derives from `name` when `role` is empty, else re-serialises `role`; `beforeUpdate` the same (`:53-72`). No delete hook. Row action `editPermissions` redirects to `/page/permissions?role=<slug>`, and for slug `admin` just answers a "full access" message (`:79-97`).

## Routes (all `adminRoute(panel)` + `superAdminOnly`, `src/PermissionsPlugin.ts:418-463`)

| Route                          | Handler (`src/permissionsController.ts`)                                                              |
| ------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `GET /permissions/data?role=`  | `getPermissions` `:77-104` — by slug; default role `"editor"`; arrays → `{name:true}` maps for the UI |
| `POST /permissions/save?role=` | `savePermissions` `:144-201`                                                                          |
| `GET /permissions/roles`       | `getAllRoles` `:203-227` — all rows except slug `admin`                                               |
| `GET /permissions/structure`   | `getStructure` → `getPanelStructureData`                                                              |

`savePermissions`: body `{ role, resources, pages }`; 400 `role_required` without `role`; **without `?role=` in the query it answers a redirect** to `/page/permissions?role=…` instead of saving (`:158-163`). Converts `widgets/actions/tabs` maps to arrays of granted names (`normalizePermissions`, `:106-142`), then `em.findOne({ role })` → `em.assign` or `em.create` (new row with `name = role`) and `em.flush()`. **It runs no resource hooks** — no `adminPermissionsHooks` slug serialisation, no logging-plugin row, no `before/afterUpdate`.

## Config (`PermissionsPluginOptions`, `src/PermissionsPlugin.ts:136-147`)

| Option              | Default                                  |
| ------------------- | ---------------------------------------- |
| `superAdminRoleIds` | none; slug `admin` is always super admin |
| `userEntityName`    | `'User'`                                 |

## Gotchas

- Register the user resource **before** the plugin, or the role relation isn't patched (warning only, `:480-486`).
- Module-level state: `panelInstance`, `entityInstance` (`src/PermissionsPlugin.ts:49-52`), `superAdminRoleIds` (`src/permissionsHelper.ts:27`), static `AdminPermissionsResource.entity` (`src/PermissionsPlugin.ts:211`). Two panels in one process share them; `superAdminRoleIds` option _replaces_ the set.
- Dead legacy checks: `userRole === 'admin'` in `hasFieldAccess`/`hasColumnAccess`/`hasActionAccess`/`hasWidgetAccess`/`filterPageBlocksInternal` (`src/permissionsHelper.ts:221`, `:246`, `:271`, `:311`, `:593`) compare the role **id** to `'admin'`; harmless today (callers check `isSuperAdmin` first) but misleading.
- `editPermissions` (`src/AdminPermissionsResource.ts:86`) and `getAllRoles` (`src/permissionsController.ts:216`) special-case slug `admin` only, ignoring `superAdminRoleIds`.
- `serializeRole` can produce `''` (name of digits or non-Latin letters, `src/adminPermissionsHooks.ts:20-23`) → empty slug / unique-constraint clash. An update that sends `name` without `role` re-derives the slug from the name (`:58-61`); renaming the `admin` role that way drops its super-admin status unless its id is configured.
- `savePermissions` trusts body `role` and only checks the query `role` is present (`src/permissionsController.ts:150-163`); a new slug creates an unserialised role row. Redirect URLs interpolate `role` unencoded (`:159`, `src/AdminPermissionsResource.ts:93`).
- Page block permissions are keyed by block **title** (then widget label/name, form name, table resource, id, name, index; `src/permissionsHelper.ts:605-623`). Translated titles change with locale, so a block hidden under one locale's title shows under another.
- `tabs` saved as an object (not via the editor) is ignored → all tabs shown (`:563-569` handles arrays only).
- The editor reads per-name maps (`src/client/permissionUtils.ts:32`, `:36`): a role stored with a string shorthand (`fields: 'readonly'`) shows as hidden in the editor and saving overwrites it.
- Deleting a role has no guard: users referencing it hit the FK (SQL) or keep a dangling id (Mongo, then denied).
- `isSuperAdmin` / `getPermissionsForRole` each `findOne` the role per hook call (`src/permissionsHelper.ts:50-57`); no cache beyond the request EM's identity map.

## Dependency on core

Peers (`package.json:37-44`): `@maxal_studio/kratosjs ^4.0.0`, `@maxal_studio/kratosjs-react ^4.0.0`, `@mikro-orm/core ^7.0.0`, `@mikro-orm/migrations ^7.0.0` (optional), `react ^19`, `react-hook-form ^7`.
Core imports: `Plugin, Panel, AuthUser, PanelMetadata, KratosRequest, KratosReply, adminRoute, t, ForbiddenError, BadRequestError, getLogger, sendError, primaryKeyWhere, HookContext, ResourceHooks, BaseResource, FormBuilder, TableBuilder, TextInput, Textarea, HiddenInput, TextColumn, FormContext, Action, ActionHandler, Page, Block, SerializedBlock, Field, getRequestContext, traverseComponent, idProps, DriverKind, sqlDialect`. Panel hooks used: `registerMetadataFilterHook, registerFormSchemaFilterHook, registerTableSchemaFilterHook, registerPageBlocksFilterHook, registerPageAccessCheckHook, registerDataFilterHook, registerCapabilitiesFilterHook, registerActionAccessCheckHook`, plus `registerResourceHooks, registerCustomField, registerCustomBlock, registerPage, registerResource, route, createResourceInstance, getResources`. Relies on core `normalizeRoleId` (role-as-id) and `Plugin.boot()`.
Tests use the installed copy in `node_modules/@maxal_studio/kratosjs` (4.0.0), not this repo's `src/`.

## Build / test

From `package.json:26-30`:

```sh
cd /Users/dajanvulaj/Sites/kratosjs-plugin-permissions
npm run build    # rm -rf dist && tsc -p tsconfig.server.json && tsc -p tsconfig.client.json
npm test         # vitest run (src/**/*.test.ts)
npx vitest run src/PermissionsPlugin.test.ts
npx vitest run src/migrations/sql/migrations.test.ts   # SQLite; TEST_POSTGRES_URL / TEST_MYSQL_URL for others
```
