# Getting started

## Scaffold a new app

```bash
npx @maxal_studio/kratosjs-cli new my-app --driver mysql --http express   # --driver: mysql|postgresql|mariadb|sqlite|mongo · --http: express(default)|fastify|hapi|koa
cd my-app && npm run dev
```

Flags: `--id uuid` (UUID user ids, SQL only: `onCreate: () => randomUUID()` plus a column default `defaultRaw` on PostgreSQL/MySQL/MariaDB, because `em.insert`/`insertMany` skip `onCreate`; default `increment`), `--no-views` (API + admin only, `.views(false)`), `--no-install`. Non-empty target folder: `new <name|.> --merge` (keep existing files, add the rest) or `--force` (overwrite the scaffold's files); without either it refuses. The admin client builds to `dist/admin-client/` (separate from tsc's `dist/`, so server code in `src/admin/` survives the admin build). `build:admin` is `kratosjs-build-admin` (a bin of core; same as `kratosjs build-admin [--out-dir <dir>] [--config <file> | --no-config]`): it builds with KratosJs's own vite + plugin-react, so the app needs no vite for the admin client, and bundles installed plugin clients. The app's `vite.config.mts` is `export default kratosAdminVite();` — do not add `import { defineConfig } from 'vite'` (it needs vite in the app). Serve a bundle from another folder with `panel.adminClient({ distDir })`.

**Login:** there is no built-in admin password. `new` writes a random `AUTH_SECRET` and `ADMIN_SEED_EMAIL="admin@example.com"` + a random `ADMIN_SEED_PASSWORD` to `.env` and prints them; `seedAdminUser()` creates that user on boot only when `ADMIN_SEED_PASSWORD` is set (in production both vars must be set; remove them after the first deploy). Never document or seed `password` as a default.

`@maxal_studio/kratosjs-cli` (bin `kratosjs`) is the scaffolder; `@maxal_studio/kratosjs` is the runtime framework. Other CLI commands: `kratosjs make resource <Name>` (writes `src/entities/<Name>.ts` + `src/resources/<Name>Resource.ts`; `--id` defaults to the User entity's; `--id uuid` is refused in a MongoDB app), `kratosjs plugin <name>` (scaffold a plugin — server + React client by default, `--no-client` for server-only), `kratosjs init` (add the admin client to an existing app). Scaffolded apps depend on `^<CLI version>` of every `@maxal_studio` package.

## Project structure

The 4.0 scaffold: `src/panel.ts` exports `createPanel()` (adapter, ORM, media, resources, auth, routes; admin UI at `.panelPath('/admin')`, `.health()`), `src/index.ts` calls `createPanel()`, `panel.enableShutdownHooks()`, `await panel.start(PORT)`, then `seedAdminUser(panel)`. SQL drivers also get `src/mikro-orm.config.ts` (shared with the MikroORM CLI: `npm run migration:create|up|down`), `src/entities/index.ts` and `src/migrations/index.ts` (register each new migration there). Tests: `test/api.test.ts` (Vitest + `createTestClient`), `test/migrations.test.ts`. Plus a two-stage `Dockerfile` and typescript-eslint.

```
src/
├── index.ts              # Starts the panel: createPanel() → enableShutdownHooks() → start() → seedAdminUser()
├── panel.ts              # createPanel(): .httpAdapter().orm().resources().pages().plugins().auth()
├── admin/main.tsx        # React client entry: mountAdminPanel({ plugins, slots })
├── entities/             # MikroORM EntitySchema definitions
├── resources/            # BaseResource subclasses (one per entity)
├── pages/                # Page subclasses (dashboards, custom pages)
├── hooks/                # ResourceHooks objects
├── actions/             # Action/BulkAction builders + ActionHandler maps
├── cells/                # HTML cell formatters (image + name identity columns)
├── seedAdminUser.ts
└── migrations/
```

This layout (separate `hooks/`, `actions/`, `cells/` directories) is the convention — keep hooks, action handlers, and cell formatters out of the resource file and import them in.

## Panel bootstrap

```ts
import 'dotenv/config';
import path from 'path';
import { Panel, LocalMediaAdapter, entityUsers } from '@maxal_studio/kratosjs';
import { ExpressAdapter } from '@maxal_studio/kratosjs-express';
import { MySqlDriver } from '@mikro-orm/mysql';
import { Migrator } from '@mikro-orm/migrations';
import { UserResource } from './resources/UserResource';
import { DashboardPage } from './pages/DashboardPage';
import { User } from './entities/User';

const PORT = parseInt(process.env.PORT || '3000');

const adminPanel = Panel.make('admin')
	.title('My App')
	.favicon('/assets/icon.png')
	.icon('/assets/icon.png')
	.httpAdapter(new ExpressAdapter()) // required — the HTTP framework is pluggable
	.orm(
		{
			driver: MySqlDriver,
			host: process.env.DATABASE_HOST,
			port: parseInt(process.env.DATABASE_PORT || '3306'),
			user: process.env.DATABASE_USER,
			password: process.env.DATABASE_PASSWORD,
			dbName: process.env.DATABASE_NAME,
			extensions: [Migrator],
		},
		{ migrate: true, updateSchema: true }, // updateSchema auto-syncs the schema on boot (dev)
	)
	.mediaAdapters([
		new LocalMediaAdapter({
			name: 'local-uploads',
			uploadPath: path.join(process.cwd(), 'uploads'),
			publicUrl: `http://localhost:${PORT}/uploads`,
			createDirectories: true,
			isDefault: true,
		}),
	])
	.resources([UserResource])
	.pages([DashboardPage])
	.plugins([]);

adminPanel.auth({
	secret: process.env.AUTH_SECRET!, // ≥ 32 random chars (`openssl rand -hex 32`); no fallback — production refuses short or placeholder secrets
	users: { default: entityUsers({ entity: User, canSignIn: user => user.active }) },
}); // email + password into a session cookie; sessions live in the app's database (see references/auth.md)

adminPanel.useStatic('/assets', path.join(process.cwd(), 'assets'));
adminPanel.health(); // GET /healthz, /readyz
adminPanel.enableShutdownHooks(); // SIGTERM/SIGINT: running requests finish, DB closes

adminPanel.start(PORT, async () => {
	console.log(`🚀 running on http://localhost:${PORT}`);
});
```

Seed the first admin yourself from env vars (the scaffold's `seedAdminUser` reads `ADMIN_SEED_EMAIL`/`ADMIN_SEED_PASSWORD`, hashes with `hashPassword()`, and creates nothing without a password) — never hard-code a password.

A panel with no resources, plugin entities or database-backed auth (`entityUsers`, the default auth store) starts **without** `.orm()` (an API-only or views-only server); anything that needs the database then fails at `start()` with a message naming it.

Key `Panel` builder methods: `.title()`, `.favicon()`, `.icon()`, `.httpAdapter(adapter)` (required; `new ExpressAdapter()` from `@maxal_studio/kratosjs-express`), `.orm(config, options)`, `.mediaAdapters([...])`, `.resources([...])`, `.pages([...])`, `.plugins([...])`, `.auth({...})`, `.i18n({...})`, `.navigation({ collapsed?, groups?: { [navigationGroup]: { collapsed? } }, badgesEvery?: seconds })` (5.6+: which sidebar groups start closed; a function form runs per request, for `t()` names; each user's own choice is remembered), `.useStatic(route, dir, { untrusted?, immutable? })` (`untrusted` for user uploads; `immutable` for content-hashed files → `max-age=31536000, immutable`), `.route(method, path, ...handlers)` (bare public route; handler gets framework-neutral `(req: KratosRequest, reply: KratosReply)` — `reply.json(...)`/`reply.view(...)`, not `res.json(...)`; add `adminRoute(panel)` middleware for a base-path-prefixed + auth-required API route; `.registerRoute(...)` is the deprecated alias for `route(m, p, adminRoute(panel), ...h)`), `.views(config)` (enable SSR public pages), `.http({ bodyLimit, uploadBodyLimit, cors, trustProxy, securityHeaders, allowIps, … })` (see `references/api.md`), `.adminClient(false)` (headless), `.viewsOnly()` (public site: views + app routes, no resource API or admin; `panel.printRoutes()` after `start()` lists what is served), `.panelPath('/admin')` (serve the admin UI under a sub-path; framework default `/`, the scaffold sets `/admin`; backend-only — no vite.config change needed), `.health({ checks })`, `.enableShutdownHooks()`, `.start(port, onReady)`, `.stop({ timeoutMs, closeDatabase })`. Escape hatch to raw Express: `getExpressApp(panel)` / `panel.getServer<Express>()` (register raw routes before `start()`). Access the ORM/EM at runtime with `panel.getOrm().em.fork()` or `panel.getEm().fork()`.

## Where to go next

Define an entity (`references/entities.md`), then a resource (`references/resources.md`).
