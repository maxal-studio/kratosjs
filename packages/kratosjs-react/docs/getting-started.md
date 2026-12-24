---
title: Getting Started
---

# Getting Started

Create a production-shaped KratosJs app in one command — server entry, `User` entity + `UserResource`, a seeded demo admin user, and the admin client, for the database you choose.

## Quick Start

```bash
npx @maxal_studio/kratosjs-cli new
```

This runs an interactive wizard (project name + database driver). You can also pass everything up front:

```bash
# Pick a driver and HTTP framework directly
npx @maxal_studio/kratosjs-cli new my-app --driver sqlite --http express
# --driver: mysql | postgresql | mariadb | sqlite | mongo
# --http:   express (default) | fastify | hapi | koa
# --id uuid    UUID primary key on the User entity (SQL only)
# --no-views   API + admin only, without the server-rendered views
```

The target folder must be empty. To scaffold next to files you already have (docs, a
`CLAUDE.md`), use `--merge` (keeps them; `new . --merge` uses the current folder) or `--force`
(overwrites the files the scaffold writes).

Then:

```bash
cd my-app
npm run dev   # .env was written with a random AUTH_SECRET; adjust the database settings first
```

Open the printed URL and sign in with **admin@example.com** and the password `kratosjs new`
printed (`ADMIN_SEED_PASSWORD` in `.env`), seeded on first boot. There is no built-in password:
without `ADMIN_SEED_PASSWORD` nothing is seeded. Production seeds nothing unless both
`ADMIN_SEED_EMAIL` and `ADMIN_SEED_PASSWORD` are set, and refuses to start without an `AUTH_SECRET` of
at least 32 characters.

::: tip Build with AI
Prefer to describe panels instead of hand-writing them? Install the [KratosJs Agent Skill](/build-with-ai) into your AI coding assistant (Claude Code, Cursor, Copilot, Codex, and more) and let it generate resources, forms, tables, and widgets that follow these conventions.
:::

### What gets generated

| Path                             | Purpose                                                                            |
| -------------------------------- | ---------------------------------------------------------------------------------- |
| `src/index.ts`                   | Starts the panel and seeds the admin user                                          |
| `src/panel.ts`                   | `createPanel()`: HTTP adapter, ORM, media, auth, routes                            |
| `src/mikro-orm.config.ts`        | ORM config shared with the MikroORM CLI (SQL drivers)                              |
| `src/migrations/index.ts`        | Migrations run on boot (SQL drivers)                                               |
| `src/entities/User.ts`           | MikroORM entity (driver-specific primary key)                                      |
| `src/resources/UserResource.ts`  | Admin resource — form + table for users                                            |
| `src/seedAdminUser.ts`           | Seeds the admin user (`ADMIN_SEED_EMAIL` / `ADMIN_SEED_PASSWORD`)                  |
| `src/admin/main.tsx`             | Admin client entry — plugins are auto-wired via `virtual:kratos-client`            |
| `index.html` + `vite.config.mts` | Admin client build (required for dev + production), output in `dist/admin-client/` |
| `src/views/` + `views.html`      | Server-rendered pages (left out with `--no-views`)                                 |
| `test/` + `vitest.config.ts`     | `npm test`: boots the API and signs in as the seeded admin                         |
| `eslint.config.mjs`              | `npm run lint` (typescript-eslint)                                                 |
| `Dockerfile` + `.dockerignore`   | Two-stage production image, runs as a non-root user                                |
| `.env.example`                   | Database, `AUTH_SECRET` and admin seed settings for your chosen driver             |

With a SQL database, the schema is synced from your entities on boot in development
(`updateSchema`), while production only runs migrations: create the first one with
`npm run migration:create -- --initial`, later ones with `npm run migration:create`, and add
each to `src/migrations/index.ts`. MongoDB collections and indexes are synced on every boot.

Add an entity and its resource with `npx @maxal_studio/kratosjs-cli make resource Post`, and a
background job with `npx @maxal_studio/kratosjs-cli make job SendInvoice`.

## Next Steps

- [Database & MikroORM](/database/overview) — SQL and MongoDB setup
- [Creating Resources](/resources/overview) — build complete resources
- [Form Fields](/forms/overview) — all available field types
- [Authentication](/authentication/overview) — sessions, guards and sign-in methods
- [Background Jobs](/jobs/overview) — jobs, workers and schedules
- [Internationalization](/i18n/overview) — multilingual panels and plugins
- [Creating Plugins](/plugins/creating-plugins) — scaffold and build custom plugins

For full working examples, see `examples/app/` (MongoDB) and `examples/sql-app/` (MySQL with plugins) in the monorepo.

<details>
<summary><strong>Manual setup guide</strong> — wire up an app by hand without the CLI</summary>

### Installation

#### Backend

```bash
npm install @maxal_studio/kratosjs @maxal_studio/kratosjs-express @mikro-orm/core @mikro-orm/mongodb dotenv
```

The HTTP framework is pluggable: `@maxal_studio/kratosjs-express` is the default adapter —
configure it with `panel.httpAdapter(new ExpressAdapter())`. Body parsing and cookies are
managed automatically; CORS is off until you configure it (`panel.http({ cors })`).

#### Frontend

The admin UI is bundled by your app. Install the React package and Vite (dev dependency):

```bash
npm install @maxal_studio/kratosjs-react react react-dom react-hook-form
npm install -D vite typescript tsx
```

Plugins with custom fields, columns, widgets, or blocks need no entry-file edits: once
installed, their `/client` manifests are bundled automatically through `virtual:kratos-client`
(see step 4 below).

### Project Structure

Every KratosJs app has the same layout — two entry points plus the admin client files:

```text
my-app/
├── index.html              # admin HTML template (required for dev + production)
├── vite.config.mts         # Vite config via kratosAdminVite() factory
├── package.json            # dev / build:server / build:admin / start scripts
├── tsconfig.json           # server build (module nodenext); exclude **/*.tsx (admin is built by Vite)
└── src/
    ├── index.ts            # server: Panel, ORM, plugins, auth, panel.start()
    ├── vite-env.d.ts       # types for vite/client and virtual:kratos-client
    ├── admin/
    │   └── main.tsx        # client: mountAdminPanel({ plugins: pluginClients })
    ├── entities/
    └── resources/
```

| Entry                | Purpose                                                                              |
| -------------------- | ------------------------------------------------------------------------------------ |
| `src/index.ts`       | Backend server — configures the panel + HTTP adapter, registers plugins/resources    |
| `src/admin/main.tsx` | Admin client — mounts the React panel; plugin UI arrives via `virtual:kratos-client` |
| `index.html`         | Admin HTML template — required for dev and production                                |
| `vite.config.mts`    | Vite config — uses `kratosAdminVite()` from `@maxal_studio/kratosjs/vite`            |

These admin client files are **always required**. Every app uses the same structure whether or not you use plugins.

#### Scaffolding the admin client

Create the files manually, or let the CLI create them for you:

```bash
npx @maxal_studio/kratosjs-cli init
```

This writes `index.html`, `vite.config.mts`, `src/admin/main.tsx`, and `src/vite-env.d.ts` (only if missing — never overwrites existing files).

On first `panel.start()` in development, KratosJs also auto-scaffolds any missing admin client files and logs what it created.

See `examples/sql-app/` and `examples/app/` for complete reference implementations.

### Panel Configuration

#### 1. Create the Server Entry

Create `src/index.ts` and set up your panel:

```typescript
import 'dotenv/config';
import path from 'path';
import { Panel, LocalMediaAdapter, entityUsers } from '@maxal_studio/kratosjs';
import { ExpressAdapter } from '@maxal_studio/kratosjs-express';
import { MongoDriver } from '@mikro-orm/mongodb';
import { UserResource } from './resources/UserResource';
import { User } from './entities/User';

const PORT = parseInt(process.env.PORT || '3001', 10);

// The app secret (sessions, CSRF tokens, signed media URLs derive from it): at least 32
// random characters (e.g. `openssl rand -hex 32`)
const AUTH_SECRET = process.env.AUTH_SECRET;
if (!AUTH_SECRET || AUTH_SECRET.length < 32) {
	throw new Error('Set AUTH_SECRET to at least 32 random characters.');
}

const adminPanel = Panel.make('admin')
	.title('My Admin')
	.icon('LayoutDashboard')
	.favicon('/assets/logo.png')
	.httpAdapter(new ExpressAdapter())
	.orm(
		{
			driver: MongoDriver,
			clientUrl: process.env.DATABASE_URL || 'mongodb://localhost:27017',
			dbName: 'kratosjs',
		},
		{ updateSchema: true },
	)
	.mediaAdapters([
		new LocalMediaAdapter({
			name: 'local-uploads',
			uploadPath: path.join(process.cwd(), 'uploads'),
			publicUrl: '/uploads', // relative: works on any host
			createDirectories: true,
			isDefault: true,
		}),
	])
	.resources([UserResource]);

// Email/password sign-in works out of the box: the default `password()` method looks the
// user up by email (case-insensitively) and checks the bcrypt hash. The admin session is an
// HttpOnly cookie stored in the panel's database (no tokens in the browser); every write
// carries the session's CSRF token, which the admin client handles for you.
// Store passwords with `hashPassword()` from @maxal_studio/kratosjs.
adminPanel.auth({
	secret: AUTH_SECRET,
	users: { default: entityUsers({ entity: User }) },
});

adminPanel.start(PORT).catch(error => {
	console.error('Failed to start panel:', error);
	process.exit(1);
});
```

**What Panel automatically handles:**

- **HTTP server setup**: the adapter creates the framework app (Express by default) — no manual `express()`
- **MikroORM initialization**: Entities from resources and plugins are collected automatically
- **Defaults**: JSON body parsing (1MB per request, 50MB on the media upload routes), cookie parsing, and no CORS headers (same-origin)
- **Static file serving**: LocalMediaAdapter registers static routes from `publicUrl`
- **Route registration**: All panel routes are registered at the base path

**Panel branding:** `title()`, `icon()` (Lucide icon name), and `favicon()` (image URL) configure the admin header and login screen. Values are returned by `GET /meta` and the favicon is injected into the production HTML shell.

#### 2. Create a Resource

```typescript
// src/resources/UserResource.ts
import { BaseResource, FormBuilder, TextInput, TableBuilder, TextColumn } from '@maxal_studio/kratosjs';
import { User } from '../entities/User';

export class UserResource extends BaseResource {
	static slug = 'users';
	static entity = User;
	static label = 'User';
	static pluralLabel = 'Users';
	static icon = 'Users';

	static form() {
		return FormBuilder.make().schema([
			TextInput.make('firstname').label('First name').required(),
			TextInput.make('email').label('Email').email().required(),
		]);
	}

	static table() {
		return TableBuilder.make().columns([
			TextColumn.make('firstname').label('First name').sortable(),
			TextColumn.make('email').label('Email').sortable(),
		]);
	}
}
```

#### 3. Define the Entity

```typescript
// src/entities/User.ts
import { EntitySchema } from '@mikro-orm/core';

export interface IUser {
	id: string;
	firstname: string;
	email: string;
	password: string;
}

export const User = new EntitySchema<IUser>({
	name: 'User',
	properties: {
		_id: { type: 'ObjectId', primary: true },
		id: { type: 'string', serializedPrimaryKey: true },
		firstname: { type: 'string' },
		email: { type: 'string', unique: true },
		// A bcrypt hash (hashPassword()); `hidden` keeps it out of API responses
		password: { type: 'string', hidden: true },
	} as any,
});
```

The default login reads `email`, `password`, `firstname`, `lastname`, and `profileMediaImage`;
map other property names with `entityUsers({ entity: User, fields: { ... } })`.

#### 4. Create the Admin Client Entry

Run `npx @maxal_studio/kratosjs-cli init` to scaffold the standard files, or create them manually. Installed plugins' `/client` manifests arrive through `virtual:kratos-client`, which `kratosAdminVite()` generates, so the entry never changes when you add a plugin:

```typescript
// src/admin/main.tsx
import { mountAdminPanel } from '@maxal_studio/kratosjs-react';
import { pluginClients } from 'virtual:kratos-client';
import '@maxal_studio/kratosjs-react/styles.css';

// `virtual:kratos-client` auto-imports the client manifest of every installed
// KratosJs plugin (any dependency whose package.json declares a `kratosjs.client`
// entry), so you never edit this file to add a plugin. To register app-level
// components directly, pass `fields`/`columns`/`widgets` alongside `plugins`.

// Languages are configured once on the backend (`panel.i18n(...)`) and injected into
// the page, so no i18n config is needed here.
mountAdminPanel({
	plugins: pluginClients,
});
```

```typescript
// src/vite-env.d.ts
/// <reference types="vite/client" />

// Ambient type for the module generated by kratosAdminVite()/kratosViewsVite().
declare module 'virtual:kratos-client' {
	import type { KratosPluginClient } from '@maxal_studio/kratosjs-react/plugin';
	export const pluginClients: KratosPluginClient[];
}
```

```html
<!-- index.html (app root) -->
<!doctype html>
<html lang="en">
	<head>
		<meta charset="UTF-8" />
		<!-- KRATOS_PANEL_FAVICON -->
		<meta name="viewport" content="width=device-width, initial-scale=1.0" />
		<!-- KRATOS_PANEL_TITLE -->
		<!-- KRATOS_PANEL_SETTINGS -->
	</head>
	<body>
		<div id="root"></div>
		<script type="module" src="/src/admin/main.tsx"></script>
	</body>
</html>
```

The server replaces the three `KRATOS_*` placeholders with the title, the favicon, and the
client settings (API base path, panel path, languages). The pre-4.0 `VALAJS_*` names still work.

```typescript
// vite.config.mts — no `vite` import: KratosJs's own vite loads this file
import { kratosAdminVite } from '@maxal_studio/kratosjs/vite';

export default kratosAdminVite();
```

The admin client builds with KratosJs's own `vite` and `@vitejs/plugin-react` (`kratosjs-build-admin`,
a bin of `@maxal_studio/kratosjs`), so the app needs no vite of its own for it. Keep `defineConfig`
out of this file: importing `vite` here needs vite installed in the app (with pnpm, which does not
hoist, it is not reachable otherwise).

To serve the admin UI under a sub-path, just set `panel.panelPath('/admin')` on the backend
— no Vite config needed. `kratosAdminVite()` builds with a relative asset base and the
KratosJs server derives the runtime base from `panelPath`.

Add scripts to `package.json` (with server-rendered views, also add the `build:views` script
`kratosjs new` generates and append `&& npm run build:views` to `build`):

```json
{
	"scripts": {
		"dev": "tsx watch src/index.ts",
		"build": "npm run build:server && npm run build:admin",
		"build:server": "tsc",
		"build:admin": "kratosjs-build-admin",
		"start": "NODE_ENV=production node dist/index.js"
	}
}
```

Compile the server with Node's module resolution, so package subpath exports such as
`@maxal_studio/kratosjs/testing` resolve, and exclude TSX from the server build
(`tsconfig.json`):

```json
{
	"compilerOptions": {
		"module": "nodenext",
		"moduleResolution": "nodenext"
	},
	"exclude": ["node_modules", "dist", "**/*.tsx"]
}
```

#### 5. Start the App

Development (server + Vite HMR for the admin UI):

```bash
npm run dev
```

Production:

```bash
npm run build
npm run start
```

</details>
