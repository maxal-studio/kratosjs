# Utils and scaffold (`src/utils/*`, `src/scaffold/*`)

## Purpose

`src/utils/*` holds small pure helpers used by controllers, builders and the media pipeline:
global builder configuration, form/table formatters, form-schema traversal, media value helpers,
and hook merging. `src/scaffold/*` writes the starter client files (admin SPA and SSR Views) into an
app directory when they are missing. The _serving_ side lives in `src/http/adminSpa.ts` and `src/Panel.ts`,
and both are covered below because they decide when scaffolding runs and where the production bundle
is looked for.

## Files

- `src/utils/configurable.ts`: `makeConfigurable<T>()`, a callback registry behind every `*.configureUsing()`.
- `src/utils/dataFormatters.ts`: `applyColumnFormatters` (table rows) and `applyFieldFormatters` (form record).
- `src/utils/formHelpers.ts`: `findFieldConfigByName(name, components)`.
- `src/utils/formSchemaTraversal.ts`: the backend "children live under `schema`" contract (`traverseComponent`, `collectFieldNames`, …).
- `src/utils/mediaHelpers.ts`: helpers on stored media values (see `media.md`).
- `src/utils/panelHelpers.ts`: `mergeHooks`, `mergeMediaHooks`, `getFileUploadFields`, `getMediaFieldsFromTableSchema`, `detectDeletedMediaFiles`, `collectMediaFilesFromRecords`, plus a re-export of `handleError`.
- `src/scaffold/adminClient.ts`: `scaffoldAdminClient`, `hasAdminClientEntry`, `resolveAppViteConfig`.
- `src/scaffold/viewsClient.ts`: `scaffoldViewsClient`, `hasViewsClientEntry`.
- Callers: `src/http/adminSpa.ts` (admin dev server and production bundle), `src/Panel.ts:1360-1377, 1670-1697` (Views activation and scaffolding).

## Public API (from `src/index.ts`)

- `makeConfigurable<T>(): Configurator<T>` with `{ register(cb), apply(instance), clear() }` (`index.ts:433-434`; `configurable.ts:18`).
- `traverseFormComponents`, `traverseComponent`, `getChildComponents`, `collectFieldNames`, `isValueComponent`, `isArrayScope` (`index.ts:281-288`).
- `mergeHooks(...configs: ResourceHooks[])` (`index.ts:413`; `panelHelpers.ts:16`).
- `scaffoldAdminClient(appRoot) → { created, skipped }` and its type `ScaffoldAdminClientResult` (`index.ts:437-438`).
- Not exported, internal only: `applyColumnFormatters`, `applyFieldFormatters`, `findFieldConfigByName`, `mergeMediaHooks`,
  the media helpers, `scaffoldViewsClient`, `hasViewsClientEntry`, `hasAdminClientEntry`, `resolveAppViteConfig`.

## Utils in brief

- **configurable**: callbacks run in registration order. Each builder holds a private static configurator:
  `Column.ts:231`, `TableBuilder.ts:530`, `Action.ts:181` and `FormBuilder.ts:84`, each with `configureUsing`,
  `applyConfiguration` and `clearConfigurations`. `src/panel/applyGlobalConfiguration.ts` applies them in this order:
  the FormBuilder, then every form component recursively, then the TableBuilder, then columns, then all actions.
  Container callbacks run first, so injected columns and actions also get the leaf callbacks.
- **dataFormatters**:
    - `applyColumnFormatters(records, table, primaryKey = 'id')` (`dataFormatters.ts:12`) shallow-copies each row and formats column by column, so a
      later column sees earlier output.
    - A batch formatter (`formatStatesUsing`, `getBatchFormatter`) is called once with all rows and must return an array (by index)
      or a `Map`; anything else throws. The `Map` is looked up by the row's stored key, then by the `id` earlier columns left
      (5.4), each also as a string.
    - A per-row formatter (`formatStateUsing`) runs for all rows in parallel (`:44`).
    - `applyFieldFormatters(record, form)` (`:101`) recurses through layouts (same record level) and array-scope containers
      (each item of `record[name]`) (`:59-93`).
    - Callers: `CrudController.ts:97,166,245,476,558` and `RelationController.ts:178,242`.
- **formSchemaTraversal**: the children of a component are `component.schema` when it is an array (`:16`).
    - `isValueComponent` means the component has a `name` and is not `isLayout`.
    - `isArrayScope` means `childScope === 'array'`.
    - `collectFieldNames` (`:63`) returns the top-level value names. A repeater contributes only its own name.
    - `traverseComponent` (`:47`) visits _every_ node, through repeaters too.
- **formHelpers**: `findFieldConfigByName` (`:9`) does a depth-first search through `schema` arrays and returns the first match or `null`.
- **panelHelpers**:
    - `mergeHooks` concatenates the handler arrays per event, treats a single handler as an array of one, skips null and undefined,
      and leaves its inputs unchanged (`:16`).
    - `mergeMediaHooks` concatenates the arrays (`:31`).
    - `getFileUploadFields` returns every node with `type === 'fileUpload'` and a `name` (`:46`).
    - `getMediaFieldsFromTableSchema` returns columns of type `image`, `video` or `media` (`:63`).
    - `detectDeletedMediaFiles(incoming, existing, fields)` (`:82`): an `undefined` incoming value means no change. `null` means every stored
      file is deleted. Otherwise the deleted files are the stored keys that are missing from the incoming keys. Only files whose stored
      bucket is known are returned.
    - `collectMediaFilesFromRecords` (`:129`) collects the files to delete when records are deleted.
- **mediaHelpers**: `extractMediaKeys`, `extractMediaFilesWithStorage(value, fallback='')`, `getStorageForMediaKey` and
  `findExistingMediaByKey` accept a string, a `{key,bucket}` object, or an array of either (`mediaHelpers.ts:14-113`).

## Scaffold: admin client

- `scaffoldAdminClient(appRoot)` (`adminClient.ts:76`) writes these files **only when they do not exist** (`:83`). It never overwrites,
  creates parent directories, and returns `{created, skipped}` relative paths:
    - `index.html`, which contains the `<!-- KRATOS_PANEL_FAVICON|TITLE|SETTINGS -->` placeholders and loads `/src/admin/main.tsx`.
    - `vite.config.mts`, which is `export default kratosAdminVite()` with **no `vite` import** (5.0, Gamnoid #34), so the file
      loads with KratosJs's own vite (`kratosjs build-admin`) in an app that has no vite.
    - `src/admin/main.tsx`, which calls `mountAdminPanel({ plugins: pluginClients })` from `virtual:kratos-client`.
    - `src/vite-env.d.ts`, the ambient types for `virtual:kratos-client` and `virtual:kratos-views`.

    These templates must stay in sync with `packages/kratosjs-cli/templates/admin-client`. The CLI test compares them
    (`packages/kratosjs-cli/test/adminClient.test.ts:25`).

- `hasAdminClientEntry(appRoot)` (`:99`) is true when a `vite.config.{ts,mts,js,mjs}` **and** `index.html` both exist.
  `resolveAppViteConfig` (`:110`) picks the first config in that order, or throws `Run "npx kratosjs init"`.
- **When the scaffold runs**: only in **development**, inside `AdminSpaService.createDevServer()` (`adminSpa.ts:136-152`), and only
  when `!hasAdminClientEntry`. The created files are logged through `getLogger().info`. Vite is loaded with a dynamic
  `import('vite')` (`:155`) using `configFile` from `resolveAppViteConfig`, a forced `base` from the panel path, `appType: 'custom'`
  and `middlewareMode`.
- **How the production bundle is found** (`adminSpa.ts`, constructor): - The mode is `'production'` when `process.env.NODE_ENV === 'production'`, unless the constructor gets `mode`. - `appRoot` is `options.appRoot ?? process.cwd()`. The panel passes no `appRoot`, so it is always `process.cwd()`. - With `options.distDir` (from `panel.adminClient({ distDir })`, 5.0, Gamnoid #34) the only candidate is `path.resolve(appRoot, distDir)`. Otherwise, in order: `<cwd>/dist/admin-client`, then `<cwd>/dist/admin` (the pre-4.0 location). The first one that contains
  `index.html` wins. - **If none exists, the constructor throws** `[kratosjs] NODE_ENV=production but no admin build found at … or …
Run "npx kratosjs build-admin" (or "npm run build:admin")`. The panel builds `AdminSpaService` in `start()` (`Panel.ts:1741-1742`)
  whenever `_serveAdminClient` is true (the default, `Panel.ts:284`), so `start()` fails. `panel.adminClient(false)`
  (`Panel.ts:1014`) avoids this. - `getIndexHtml()` (`:105`) reads `index.html` once, rewrites ` src="./` and ` href="./` to the panel path, applies the panel
  transforms, and caches the result.

## Scaffold: Views client

- `scaffoldViewsClient(appRoot)` (`viewsClient.ts:78`) writes these files **only when they are missing**. It never overwrites, and it prints
  the created files with `console.log` (`:93-98`):
    - `views.html`, with the `<!--kratos-head-->`, `<!--kratos-app-->` and `<!--kratos-page-->` markers.
    - `vite.views.config.mts`, which is `kratosViewsVite()`.
    - `src/views/entry-client.tsx`, which calls `hydrateViewsApp`.
    - `src/views/entry-server.tsx`, which exports `render = createServerRenderer(...)`.
    - `src/views/pages/Home.tsx`.
- `hasViewsClientEntry(appRoot)` (`:104`) is true when `views.html` and `src/views/entry-server.tsx` both exist.
- **When it runs** (`Panel.ts:1673-1688`): during `start()`, in development (`NODE_ENV !== 'production'`), when
  `shouldActivateViews('development')` is true (`Panel.ts:1360-1377`). That requires views to be enabled (the default; `views(false)` disables them)
  **and** either `hasViewsClientEntry(process.cwd())` or an explicit `panel.views(...)` call (`_viewsExplicit`, `Panel.ts:1344`).
- Production behaves differently. Views are active when `dist/views/client/<template>` exists and
  `dist/views/server/entry-server.{mjs,js}` exists, or when views were set explicitly, in which case `initProd` throws.
  An app that has a views source but no build only gets a warning (`Panel.ts:1689-1697`).

## Config

- The scaffold functions take only `appRoot`. The panel always passes `process.cwd()` (`Panel.ts:1687`, `adminSpa.ts:72`).
- Admin dist folders: `ADMIN_DIST_FOLDERS = ['admin-client', 'admin']` (`adminSpa.ts:14`).
- Views build paths: `Panel.ts:1366-1371`. The template name comes from `getResolvedViewsConfig().template`.

## Gotchas

1. **Deleted Views starter files come back.** In development, every `start()` with an active Views system calls
   `scaffoldViewsClient`, which re-creates _any_ missing file of the five (`viewsClient.ts:82-91`, `Panel.ts:1687`). Deleting
   `src/views/pages/Home.tsx`, `vite.views.config.mts` or `entry-client.tsx` does not stick.
2. **The admin scaffold can run even with `adminClient(false)`.** In development an active Views system needs the shared
   Vite dev server, so `AdminSpaService` is still built and `createDevServer()` is called (`Panel.ts:1740-1745`). That call
   scaffolds `index.html`, `vite.config.mts`, `src/admin/main.tsx` and `src/vite-env.d.ts` when the admin entry is missing (`adminSpa.ts:144-145`).
3. **Any `vite.config.*` plus any `index.html` counts as the admin entry** (`adminClient.ts:99-105`). An app whose unrelated
   `vite.config.ts` (for example a vitest config) and `index.html` already exist gets that config loaded as the admin dev server
   (`resolveAppViteConfig` prefers `.ts`, `:111`). When only one of the two exists, the scaffold adds the other half, and
   `vite.config.mts` can sit next to an existing `vite.config.ts` that wins.
4. **The production bundle is resolved from `process.cwd()`**, not from the server file's location (`adminSpa.ts:72, 80`).
   Starting `node dist/server.js` from another directory with `NODE_ENV=production` makes `start()` throw.
5. `getIndexHtml()` caches the transformed HTML for the life of the process (`adminSpa.ts:109-115`). A rebuilt bundle or a
   changed panel title needs a restart.
6. `viewsClient.ts:94` uses `console.log`, not the panel logger (`adminSpa.ts:147` uses `getLogger()`), so the views scaffold
   message ignores the logger configuration.
7. `getFileUploadFields` uses `traverseComponent`, which **ignores array scope** (`panelHelpers.ts:46-58` vs
   `formSchemaTraversal.ts:63-76`). A `fileUpload` inside a Repeater is treated as a top-level field. `findFieldConfigByName`
   also recurses into repeaters and returns the _first_ name match (`formHelpers.ts:9-19`).
8. `applyFieldFormatters` shallow-copies the record (`dataFormatters.ts:111`) but formats Repeater items **in place**
   (`:67-72`), so the caller's original nested objects are mutated.
9. A batch formatter that returns a `Map` must key it by `row.id ?? row._id` (`dataFormatters.ts:30`). Rows that are missing get `undefined`.
10. `detectDeletedMediaFiles` drops keys whose stored value has no `bucket` (`panelHelpers.ts:102-105, 116-119`). Legacy
    bare-string values are never deleted from storage on update. `collectMediaFilesFromRecords` does include them, with bucket `''`,
    which means the default adapter.
11. Configurators are module-level statics (`Column.ts:231` etc.). Callbacks registered by one panel or test apply to every
    panel in the process until `clearConfigurations()` is called.

## Tests

- `npx vitest run test/globalConfiguration.test.ts` covers `makeConfigurable` and `configureUsing`.
- `npx vitest run test/mergeHooks.test.ts` and `test/formContract.test.ts` cover `collectFieldNames` and traversal. `test/formSchemaRelationships.test.ts` is also relevant.
- `npx vitest run test/perfBatchFormatter.test.ts` covers batch and per-row column formatters.
- `npx vitest run test/adminSpaDist.test.ts` covers `dist/admin-client` vs `dist/admin` and the missing-build error; `test/adminClientBuild.test.ts` covers `distDir` (service and `panel.adminClient({ distDir })`). Also see `test/adminSpaPanelPath.test.ts` and `test/adminSpaI18n.test.ts`.
- `npx vitest run test/viewsStartup.test.ts` and `test/viewsProdBuild.test.ts` cover Views activation and production build checks.
- In the CLI package: `cd packages/kratosjs-cli && npx vitest run test/adminClient.test.ts` checks that the templates match `scaffoldAdminClient`.
- No direct unit test was found for `scaffoldViewsClient`, `hasAdminClientEntry`, `findFieldConfigByName` or the media helpers.
