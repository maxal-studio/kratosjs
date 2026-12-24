# @maxal_studio/kratosjs-cli

Command-line interface for scaffolding [KratosJs](https://kratosjs.com) apps and plugins.

## Scaffold an app

```bash
npx @maxal_studio/kratosjs-cli new
```

The wizard asks for a project name, a database driver (MySQL, PostgreSQL, SQLite,
MariaDB, or MongoDB), and an HTTP framework (Express, Fastify, Hapi, or Koa), then
generates a ready-to-run full-stack app:

```bash
cd my-app
npm run dev   # .env was written with a random AUTH_SECRET; adjust the database settings first
```

The generated app is **full-stack** out of the box:

- The **admin panel** is served at `/admin` (`panel.panelPath('/admin')`).
- A **server-rendered front page** (SSR Views) is served at `/` — see
  `src/views/pages/Home.tsx` and the shared `src/views/Layout.tsx` (title, description,
  keywords, and favicon defaults live there).
- Plugins are **auto-wired** on the client via `virtual:kratos-client` — you never edit
  `src/admin/main.tsx` to add one.
- The panel is defined in `src/panel.ts` (`createPanel()`); `src/index.ts` starts it and
  seeds an admin user from `ADMIN_SEED_EMAIL` / `ADMIN_SEED_PASSWORD` in `.env` (`kratosjs new`
  writes `admin@example.com` and a random password, and prints it). There is no built-in
  password; production seeds nothing unless both are set.
- `AUTH_SECRET` is required in production (at least 32 characters).
- SQL databases get versioned migrations: `src/mikro-orm.config.ts` is shared with the
  MikroORM CLI (`npm run migration:create`, `migration:up`, `migration:down`), and the
  migrations listed in `src/migrations/index.ts` run on boot. Outside production the
  schema is also synced from the entities (`updateSchema`); production uses migrations only.
- `npm test` (Vitest: boots the API and signs in), `npm run lint` (typescript-eslint), and
  a two-stage `Dockerfile`.

Flags:

| Flag                 | Effect                                                                   |
| -------------------- | ------------------------------------------------------------------------ |
| `--driver <driver>`  | `mysql`, `postgresql`, `mariadb`, `sqlite` or `mongo`                    |
| `--http <adapter>`   | `express` (default), `fastify`, `hapi` or `koa`                          |
| `--id uuid`          | UUID primary key on the `User` entity (SQL only; default auto-increment) |
| `--no-views`         | API + admin only: no server-rendered views client and no `build:views`   |
| `--no-install`       | skip `npm install` and the first build                                   |
| `--local`            | use `file:` links to a local monorepo checkout                           |
| `--merge`, `--force` | scaffold into a non-empty folder (see below)                             |

The target folder must be empty, unless you choose what happens to the files already there:

```bash
npx @maxal_studio/kratosjs-cli new . --merge   # scaffold into the current folder, keep its files
npx @maxal_studio/kratosjs-cli new my-app --force   # overwrite the files the scaffold writes
```

`--merge` lists the files it kept; if it kept your `package.json`, it prints the scripts and
dependencies to add. `--force` never deletes a file the scaffold does not write, and never
replaces an existing `.env`.

The admin client builds into `dist/admin-client/`, apart from the server code `tsc` writes
to `dist/` (code in `src/admin/` included).

## Build the admin client

```bash
npx @maxal_studio/kratosjs-cli build-admin              # uses the app's vite.config.*, if any
npx @maxal_studio/kratosjs-cli build-admin --no-config  # the kratosAdminVite() defaults
npx @maxal_studio/kratosjs-cli build-admin --out-dir build/admin
```

Builds the admin client for production with the app's KratosJs (its own `vite` and
`@vitejs/plugin-react`), so the app needs no vite for it; installed plugin clients are bundled
as in development. New apps run the same build as `build:admin` through core's
`kratosjs-build-admin` bin. Serve a bundle built elsewhere with `panel.adminClient({ distDir })`.

Build for production with `npm run build` (compiles the server, the admin bundle, and the
views bundle) and run with `npm start`.

## Add a resource to an app

```bash
npx @maxal_studio/kratosjs-cli make resource Post
```

Writes `src/entities/Post.ts` (with the app's driver and primary-key style; `--id uuid` to
override) and `src/resources/PostResource.ts`, never overwriting a file, and prints where to
register them (`src/panel.ts`, `src/entities/index.ts`, and a migration for SQL apps).

## Add a background job to an app

```bash
npx @maxal_studio/kratosjs-cli make job SendInvoice
```

Writes `src/jobs/sendInvoice.ts` (a job with typed data), never overwriting a file, and prints
how to list and dispatch it. New apps with a SQL database come with `src/jobs/index.ts` and a
worker process (`npm run worker`); on MongoDB, jobs need the Redis driver. See
[Background jobs](https://docs.kratosjs.com/jobs/overview).

## Scaffold a plugin

```bash
# server + React client (the default)
npx @maxal_studio/kratosjs-cli plugin my-plugin

# server-only (no React UI)
npx @maxal_studio/kratosjs-cli plugin my-plugin --no-client
```

A plugin is a standalone npm package. By default it ships **both halves**:

- **Server** (`.` export) — a `Plugin` class whose `register(panel)` can add entities,
  migrations, resources, admin pages, routes, hooks, and public SSR view routes.
- **Client** (`./client` export) — a `definePluginClient` manifest that contributes React
  to the panel: custom `fields` / `columns` / `widgets` / `blocks`, UI `slots`, and SSR
  view `pages`. The scaffold includes a sample custom field and a sample slot component
  (rendered under a record's details).

`@maxal_studio/kratosjs-react`, `react`, and `react-dom` are added as devDependencies so
the client builds immediately. The generated `package.json` declares
`"kratosjs": { "client": "kratosjs-plugin-my-plugin/client" }`, so the app's
`virtual:kratos-client` module **auto-imports** the manifest — installing the plugin is
enough; no entry-file edits.

```bash
cd kratosjs-plugin-my-plugin
npm install
npm run build
```

See the [plugin docs](https://docs.kratosjs.com/plugins/creating-plugins) for the full
authoring guide.

## Documentation

- Website: <https://kratosjs.com>
- Docs: <https://docs.kratosjs.com>
