# `@maxal_studio/kratosjs-cli` (packages/kratosjs-cli)

## Purpose

The `kratosjs` binary. It scaffolds new apps (`new`), standalone plugin packages (`plugin`), the
admin-client entry of an existing app (`init`), and an entity plus resource pair (`make resource`),
and builds the admin client (`build-admin`). Only `build-admin` touches core at runtime: it loads the
app's installed core builder. It renders text templates with `{{token}}` replacement.

## Location & layout

| Path                                            | Role                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/index.ts`                                  | commander program, all commands and flags (`:17-57`). Errors: `ExitPromptError` exits 130, anything else exits 1 (`:59-66`).                                                                                                                                                         |
| `src/commands/new.ts`                           | `runNew` (`:266`): prompts, token map, template render, `.env`, `npm install` + `npm run build`                                                                                                                                                                                      |
| `src/commands/plugin.ts`                        | `runPlugin` (`:101`): plugin scaffold plus generated `package.json`/`LICENSE`                                                                                                                                                                                                        |
| `src/commands/init.ts`                          | `runInit` (`:10`): renders `templates/admin-client` into cwd and never overwrites                                                                                                                                                                                                    |
| `src/commands/make.ts`                          | `runMakeResource` (`:30`): entity + resource for an existing app                                                                                                                                                                                                                     |
| `src/commands/buildAdmin.ts`                    | `runBuildAdmin`: resolves the app's `@maxal_studio/kratosjs/package.json`, imports its `vite/buildAdmin.mjs` and runs `buildAdminClient({ root: cwd, outDir, configFile })` (5.0, Gamnoid #34)                                                                                       |
| `src/drivers.ts`                                | `DRIVERS` (mysql, postgresql, mariadb, sqlite, mongo) with deps, connection lines and env vars. `MIKRO_ORM_VERSION='^7.2.14'` (`:22`). `detectDriver(deps)` (`:103`).                                                                                                                |
| `src/adapters.ts`                               | `ADAPTERS` (express (default), fastify, hapi, koa): package name, import line, `new XAdapter()` (`:18-51`)                                                                                                                                                                           |
| `src/ids.ts`                                    | `IdKind = 'increment' \| 'uuid'`, `idTokens(driver, id)` (`:18`)                                                                                                                                                                                                                     |
| `src/versions.ts`                               | Dependency ranges: `^<cli version>` read from the CLI's own `package.json`, or `file:` links with `--local` (`:12-29`)                                                                                                                                                               |
| `src/render.ts`                                 | `renderTemplateTree` (`:69`), `replaceTokens` (`:37`), `templatePath` (`:123`, `__dirname/../templates`), case helpers                                                                                                                                                               |
| `templates/app/`                                | Full app: `package.json.tmpl`, `src/panel.ts.tmpl`, `src/index.ts.tmpl`, `src/entities/User.ts.tmpl`, `src/mikro-orm.config.ts.tmpl`, `src/migrations/index.ts`, `src/views/*`, `test/*`, `Dockerfile.tmpl`, `_gitignore`, `_dockerignore`, vite configs, `index.html`, `views.html` |
| `templates/admin-client/`                       | `index.html`, `vite.config.mts`, `src/admin/main.tsx`, `src/vite-env.d.ts` (used by `init`)                                                                                                                                                                                          |
| `templates/resource/`                           | `src/entities/{{Name}}.ts.tmpl`, `src/resources/{{Name}}Resource.ts.tmpl` (used by `make resource`)                                                                                                                                                                                  |
| `templates/plugin/`, `templates/plugin-client/` | Plugin server entry and class, plus the optional React client (`definePluginClient`)                                                                                                                                                                                                 |

Template rules (`src/render.ts:50-120`):

- `.tmpl` files get token replacement and lose the suffix. Other files are copied byte for byte.
- File and folder names get token replacement too.
- A leading `_` in a name becomes `.`, because npm drops `.gitignore` from published packages.
- Existing files are skipped unless `overwrite` is set. An unknown `{{token}}` is left as is.

## Commands (public CLI surface)

```
kratosjs new [name|.] [--driver mysql|postgresql|mariadb|sqlite|mongo] [--http express|fastify|hapi|koa]
                     [--id increment|uuid] [--no-views] [--no-install] [--local] [--merge | --force]
kratosjs plugin [name] [--no-client]
kratosjs init
kratosjs make resource <name> [--id increment|uuid]
kratosjs build-admin [--out-dir <dir>] [--config <file> | --no-config]
```

### `build-admin` (`src/commands/buildAdmin.ts`)

- Builds the admin client with the app's KratosJs, whose own `vite` and `@vitejs/plugin-react` do the work, so the app
  needs neither (Gamnoid #34). Plugin clients are composed into `virtual:kratos-client` as in development. Details:
  `buildAdminClient()` in `pkg-react.md` (it lives in core's `vite/`).
- Refuses without an installed core, and with a core that has no `vite/buildAdmin.mjs` (before 5.0).
- The builder is loaded with `import(<absolute path>)`, which the CommonJS build turns into `require()` of an ES module.
  The CLI needs require(esm) anyway (commander 15 and `@inquirer/prompts` are ESM-only; commander needs Node >= 22.12,
  where require(esm) is on by default). So `vite/buildAdmin.mjs` and its static imports must have no top-level await;
  `vite` is imported lazily inside `buildAdminClient()`. `buildAdmin.test.ts` runs the TS source (real `import()`).
- commander gives `config: true` when neither `--config` nor `--no-config` is passed; `index.ts` maps it to `undefined`
  (use the app's `vite.config.*` if any).
- The same build runs from core's bin, `npx kratosjs-build-admin`, which new apps use as `build:admin`.

### `new` (`src/commands/new.ts`)

- **Name.** It is prompted for when missing. `.` or `./` scaffolds into cwd and takes the folder's name. Any other name becomes a kebab-case folder (`:280-284`).
- **Non-empty folder.** It refuses unless `--merge` (keep existing files) or `--force` (overwrite the files the scaffold writes) is given. Using both is an error (`:275-297`).
- **Driver and adapter.** `--driver` and `--http` are validated, and prompted for when missing (`:299-325`). There is no NestJS choice (`src/adapters.ts:3`).
- **`--id`.** The default is `increment`. An unknown value exits. `--id uuid` with mongo exits with an error (`:327-335`).
- **Files left out.** Without SQL: `src/mikro-orm.config.ts`, `src/entities/index.ts`, `src/migrations` and `test/migrations.test.ts`. With `--no-views`: `views.html`, `vite.views.config.mts` and `src/views` (`:361-363`).
- **Dependencies** (`:34-67`): core, the chosen adapter package only, `@mikro-orm/core`, the driver packages and `dotenv`. Dev dependencies: `kratosjs-react`, react, vite, vitest, tsx, eslint, and `@mikro-orm/cli` for SQL.
- **Scripts** (`:69-94`): `dev` (tsx watch), `build` (server + admin, + views), `build:admin` = `kratosjs-build-admin` (core's bin; 5.0), `start`, `test`, `lint`, and `migration:create|up|down` for SQL.
- **ORM setup** (`:105-144`):
    - SQL: `.orm(ormConfig, { migrate: true, updateSchema: !isProduction }).registerMigrations(migrations)`, plus a warning in production when the migration list is empty.
    - Mongo: an inline config and `{ migrate: true, updateSchema: true }`.
- **Views** (`:147-203`):
    - Views on: the scaffold adds a `panel.route('get', '/', ... reply.view('Home', ...))` landing page.
    - Views off: `.views(false)`.
    - Either way the panel path is `/admin`: `templates/app/src/panel.ts.tmpl:52`.
- **`.env`** is written only when it is missing. It gets a random 64-hex `AUTH_SECRET` (4.x: `JWT_SECRET`) and a random `ADMIN_SEED_PASSWORD`, which is printed once (`:384-400`). `.env.example` keeps both empty (`templates/app/.env.example.tmpl:14,20`).
- **Install and build.** It runs `npm install`, in the monorepo root with `--local`, then `npm run build`. Failures only print a warning (`:418-441`).

### Scaffolded entity id types (`src/ids.ts:18-38`)

| Case                       | `idProps`                                                                                        | Interface field        | Extra import                           |
| -------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------- | -------------------------------------- |
| SQL, `increment` (default) | `id: { type: 'number', primary: true, autoincrement: true }`                                     | `id: number`           | –                                      |
| SQL, `--id uuid`           | `id: { type: 'uuid', primary: true, defaultRaw: …, onCreate: () => randomUUID() }`               | `id: string`           | `import { randomUUID } from 'crypto';` |
| mongo (any `--id`)         | `_id: { type: 'ObjectId', primary: true }`, `id: { type: 'string', serializedPrimaryKey: true }` | `_id: any; id: string` | –                                      |

`defaultRaw` (`UUID_DEFAULT`, 5.0, Gamnoid #23): `'gen_random_uuid()'` on postgresql, `'(UUID())'` plus `ignoreSchemaChanges: ['default']` on mysql and mariadb, none on sqlite. MySQL reports that default as the string `'uuid()'` and MikroORM 7.2 never matches it, so without `ignoreSchemaChanges` every schema diff re-emits `alter table … modify id … default (UUID())` (checked on MySQL 9.6). `onCreate` covers `em.create` + `flush` (all KratosJs writes); the column default covers the app's own `em.insert` / `insertMany` and raw SQL, which skip `onCreate`.

These tokens fill `templates/app/src/entities/User.ts.tmpl` and `templates/resource/src/entities/{{Name}}.ts.tmpl`. Both are `EntitySchema<Row>`s typed against their interface, with no `as any` on `properties` (5.0, Gamnoid #22); `make.test.ts` type-checks the generated files for sqlite, postgresql/uuid, mysql/uuid and mongo. User columns are: firstname, lastname?, email (unique), password (hidden), phone?, profileMediaImage (json), active (default true), and createdAt.

### `make resource <name>` (`src/commands/make.ts`)

- **Where it runs.** It must run in an app root. It needs `package.json` with a MikroORM driver dependency, or it exits (`:32-40`). The name is PascalCased and must match `^[A-Z][A-Za-z0-9]*$` (`:42-45`).
- **Default id.** The default `--id` is `uuid` if `src/entities/User.ts` contains `type: 'uuid'`, otherwise `increment` (`:47-52`). `--id uuid` in a mongo app exits with the same error as `new` (5.0, Gamnoid #23).
- **Overwrites.** It refuses if either target file exists (`:57-61`).
- **Generated resource.**
    - Slug: a naive plural of the kebab-cased name (`pluralize`, `:14-18`).
    - Label: the name with spaces added between words.
    - Fixed settings: icon `Folder`, group `App`, and a `name` text field plus `createdAt` column (`templates/resource/src/resources/{{Name}}Resource.ts.tmpl`).
- **Registration is not done.** It only prints the steps: add the resource to `panel.ts`, and for SQL also the entity to `entities/index.ts` and `migration:create` (`:77-93`).

### `plugin [name]` (`src/commands/plugin.ts`)

- **Output folder.** It writes `kratosjs-plugin-<kebab>/` and refuses if that folder is non-empty (`:110-120`).
- **Client.** It renders `templates/plugin` plus `templates/plugin-client` unless `--no-client` (`:138-141`).
- **Generated `package.json`** (`:12-73`):
    - `./client` export and a `kratosjs.client` field, auto-discovered by `virtual:kratos-client`.
    - Peer dependencies: core (+ `kratosjs-react`, react, react-hook-form with the client).
    - Scripts: `build`/`clean` only, with no test setup.
- **LICENSE.** An MIT `LICENSE` is written too (`:76-99`).

### `init` (`src/commands/init.ts`)

- It renders `templates/admin-client` into cwd and skips existing files.
- It prints the dev dependencies and scripts the app needs.
- It does not scaffold the views client. Its comment says `panel.start()` does that in development (`:7-8`).

## Extension points

- **New adapter choice:** add an entry to `ADAPTERS` (`src/adapters.ts`) and a `kratos<X>Dep` in `src/versions.ts`. The `new.test.ts` loop (`test/new.test.ts:42-44`) covers every key.
- **New driver:** add a `DRIVERS` entry with `kind: 'sql' | 'mongo'`. The kind drives the PK shape, migrations and the ORM setup.
- **New id kind:** extend `IdKind`/`ID_KINDS` and `idTokens`, then update `make.ts:48-51` detection.
- **New template token:** add it to the `tokens` map in `new.ts:341-359`. Unreplaced tokens survive silently (`render.ts:38-40`).

## Gotchas

- **Keep the admin-client templates in sync with core.** `templates/admin-client/*` must be byte-identical to core's runtime scaffold (`src/scaffold/adminClient.ts`, which says "keep in sync" at `:9`) and to the same files in `templates/app/`. `test/adminClient.test.ts:24-47` enforces this. That test imports core **source** by relative path (`../../../src/scaffold/adminClient`), so it only runs inside the monorepo.
- **The views templates are not checked.** No test compares the views templates with core's `src/scaffold/viewsClient.ts`, and they already differ. `templates/app/views.html` has a `<style>` reset block that `VIEWS_HTML` in `src/scaffold/viewsClient.ts:9-21` lacks. Check it before relying on the views templates.
- **`--local` assumes a fixed location.** Its links are fixed relative paths (`file:..`, `file:../packages/kratosjs-*`, `versions.ts:33-58`), and `npm install` runs in the monorepo root (`new.ts:29-32,425`). So a `--local` app only works as a direct child folder of the repo root. `plugin` never uses `--local` (`plugin.ts:143` passes `false`).
- **Dependency ranges follow the CLI version.** They are `^<CLI package version>` (`versions.ts:27-28`), so a release must bump the CLI in lockstep. If the version can't be read, the range falls back to `'latest'`.
- **Doubled plugin prefix.** `plugin kratosjs-plugin-foo` produces `kratosjs-plugin-kratosjs-plugin-foo`, because the prefix is always prepended (`plugin.ts:110,115`).
- **`--merge` and `package.json`.** With `--merge`, an existing `package.json` is kept, and the scripts and dependencies are only printed (`new.ts:410-415`).
- **`.env` is never rewritten.** An existing `.env` is never touched, so no new admin password is printed (`new.ts:386-400,462-466`).
- **The binary must stay executable.** `bin` points at `dist/index.js` and the build runs `chmod +x` (`package.json`). The source is CommonJS (`tsconfig.json` `module: commonjs`), unlike the scaffolded app (`nodenext`).

## Build / test

`package.json` scripts: `build` = `npm run clean && tsc -p tsconfig.json && chmod +x dist/index.js`, `clean` = `rm -rf dist`, `lint` = `eslint ./src`, `test` = `vitest run` (config: `test/**/*.test.ts`, `testTimeout 30s`). From the root: `npm run build:cli`.

Run one test file:

```bash
cd packages/kratosjs-cli && npx vitest run test/make.test.ts
```

Test files: `new.test.ts` (flags, `--merge`/`--force`, `.`), `scaffold.test.ts` (secrets, migrations, Docker, `--no-views`, `--id uuid` and its `defaultRaw` per driver, plugin), `make.test.ts` (incl. the Mongo `--id uuid` refusal and the tsc check of generated entities), `buildAdmin.test.ts` (`build-admin` against a fake core), `adminClient.test.ts`, `versions.test.ts`. The tests call `runNew` etc. directly with `install: false`. They stub `process.exit` by throwing (`test/new.test.ts:16`).
