---
name: kratosjs
description: Build admin panels with the KratosJs framework (@maxal_studio/kratosjs + @maxal_studio/kratosjs-react, MikroORM, pluggable HTTP adapters with Express as the default). Use when creating or editing a KratosJs resource, entity, FormBuilder form, TableBuilder table, hook, custom/bulk action, masked personal data, dashboard widget, page, relation, background job, worker, schedule, media adapter, auth config, OAuth server for native apps, i18n, or plugin — or when scaffolding a new KratosJs app.
---

# KratosJs

KratosJs is a code-first admin-panel framework: you declare **resources** (backed by MikroORM entities) and it renders CRUD UI, forms, tables, dashboards, auth, and media. Backend is `@maxal_studio/kratosjs` (HTTP-framework agnostic since v2; every panel needs an adapter — `.httpAdapter(new ExpressAdapter())` from `@maxal_studio/kratosjs-express` (the default), or `FastifyAdapter`/`HapiAdapter`/`KoaAdapter` from `@maxal_studio/kratosjs-fastify`/`-hapi`/`-koa`); the React client is `@maxal_studio/kratosjs-react`.

**This skill describes KratosJS 5.x** (`@maxal_studio/kratosjs@^5`): 5.0 replaced JWT auth with sessions and guards (`references/auth.md`, "Upgrading from 4.x"). On a 3.x app, read `references/gotchas.md` → "Upgrading to 4.0" first. Everything here reflects the current, verified API.

## Imports

- Backend authoring: `@maxal_studio/kratosjs` — `Panel`, `BaseResource`, `Page`, `FormBuilder` + inputs, `TableBuilder` + columns, `Action`/`BulkAction`, `StatsWidget`/`ChartWidget`, `WidgetBlock`, `LocalMediaAdapter`/`S3MediaAdapter`, auth `entityUsers`/`sessionGuard`/`tokenGuard`/`password`/`defineSignInMethod`, route middleware `adminRoute`/`requireAuth`/`optionalAuth`/`viewAuth`, typed errors `HttpError`/`BadRequestError`/`UnauthorizedError`/`ForbiddenError`/`NotFoundError`/`ConflictError`/`PayloadTooLargeError`/`TooManyRequestsError`/`ServiceUnavailableError` + `sendError`, `rateLimit`, `mergeHooks`, `primaryKeyWhere`, `hashPassword`/`verifyPassword`, and types `ActionHandler`, `ResourceHooks`, `HookContext`, `RelationConfig`, `Widget`, `FormContext`, `KratosRequest`/`KratosReply` (framework-neutral custom-route types).
- HTTP adapter (required on every panel), same neutral API on all: `@maxal_studio/kratosjs-express` — `ExpressAdapter` + `getExpressApp(panel)`; `-fastify` — `FastifyAdapter` + `getFastifyApp`; `-hapi` — `HapiAdapter` + `getHapiApp`; `-koa` — `KoaAdapter` + `getKoaApp`; inside a NestJS app use `mountKratos(app, panel)` from `@maxal_studio/kratosjs-nestjs` (Express or Fastify platform). E.g. `.httpAdapter(new ExpressAdapter())`.
- Entities: `@mikro-orm/core` (`EntitySchema`) + a driver (`@mikro-orm/mysql`, `-postgresql`, `-mariadb`, `-sqlite`, `-mongodb`) + `@mikro-orm/migrations`.
- React client: `@maxal_studio/kratosjs-react` (`mountAdminPanel`) + `@maxal_studio/kratosjs-react/styles.css`.

## The authoring loop

1. Define a MikroORM **entity** (`EntitySchema`). → `references/entities.md`
2. Create a **resource** class extending `BaseResource` with static config + `form()`, `table()`, and optionally `relations()`, `widgets()`, `hooks()`, `actions()`. → `references/resources.md`
3. Register it on the **panel**: `Panel.make('admin').orm(...).resources([X]).pages([...]).plugins([...])`. → `references/getting-started.md`

The CLI scaffolds all of this: `npx @maxal_studio/kratosjs-cli new my-app --driver mysql --http express` (`--http express|fastify|hapi|koa`, Express is the default; `--id uuid`, `--no-views`), and `kratosjs make resource <Name>` adds an entity + resource. There is no default admin password: `new` writes a random `ADMIN_SEED_PASSWORD` (and `AUTH_SECRET`) to `.env`. (`@maxal_studio/kratosjs` is the runtime, `@maxal_studio/kratosjs-cli` is the scaffolder.)

## Reference map — load on demand

| Load when the task involves…                                                                    | File                            |
| ----------------------------------------------------------------------------------------------- | ------------------------------- |
| Scaffolding an app, project structure, panel bootstrap, running/login                           | `references/getting-started.md` |
| Entities, primary keys per driver, m:1 / 1:m / self-ref relations, JSON media fields            | `references/entities.md`        |
| Resource class: static members, navigation, visibility, title/image, record page, masked fields | `references/resources.md`       |
| Forms: every input type, validation, conditional required/hidden, custom fields                 | `references/forms.md`           |
| Tables: every column type, formatting, deeplinks, money/badge/date, populate                    | `references/tables.md`          |
| Table filters (select, date, ternary, query builder, custom)                                    | `references/filters.md`         |
| Rich HTML "image + name" identity cells                                                         | `references/cells.md`           |
| Lifecycle hooks (before/after create/update/delete, list, validate, action)                     | `references/hooks.md`           |
| Custom row / bulk / header actions with forms or confirmation                                   | `references/actions.md`         |
| Dashboard stats & chart widgets + custom widgets                                                | `references/widgets.md`         |
| Pages and widget/table/form/text blocks                                                         | `references/pages.md`           |
| Relations: hasMany panels, m:n via join resource, relation create                               | `references/relations.md`       |
| Media adapters (local / S3), resolving URLs, media hooks                                        | `references/media.md`           |
| Auth: sessions, guards, password sign-in, tokens, CSRF, challenges, events, testing             | `references/auth.md`            |
| Your own desktop/phone apps signing in through the site (OAuth server, PKCE)                    | `references/oauth-server.md`    |
| Internationalization (backend source of truth)                                                  | `references/i18n.md`            |
| Authoring plugins + the React client (`mountAdminPanel`, slots)                                 | `references/plugins.md`         |
| Public SSR pages (Views): `panel.route()` + `reply.view()`                                      | `references/views.md`           |
| Custom API routes: schemas, rate limits, OpenAPI, errors, logs, health, shutdown, tests         | `references/api.md`             |
| Background jobs, workers, schedules, drivers (database / Redis), testing jobs                   | `references/jobs.md`            |
| Any non-obvious bug — READ THIS when a relation/deeplink/total misbehaves                       | `references/gotchas.md`         |

## Top gotchas (full list in `references/gotchas.md`)

1. **`extraFields` before `populate`.** On `TableBuilder`, `.extraFields([...])` _replaces_ the projected-field list while `.populate([...])` _appends_ to it. Call `.extraFields()` first, then `.populate()`, or your populated relations get wiped from the row.
2. **Name formatted relation columns differently from the field.** A column whose `formatStateUsing` returns HTML overwrites `row[columnName]`. If you name it `brand`, you clobber the raw `row.brand` object your deeplink `id: (_, row) => row.brand?.id` needs. Name it `brandCard` and read `row.brand`.
3. **Routes are public; `adminRoute` fails closed.** `panel.route()` has no auth unless you add `{ auth: 'required' }`, `requireAuth(panel)` or `adminRoute(panel)` (base path + signed-in user; `401` when the panel has no `auth()`). Throw typed errors (`NotFoundError`, `ForbiddenError`…): a plain `Error` is a generic 500.
4. **4.0 defaults are strict.** No CORS headers unless `panel.http({ cors })` lists origins; bodies are JSON only (other types get 415; HTML form routes add `{ body: 'form' }`) and over `1mb` get 413 (raise per route with `{ bodyLimit }`); HTML gets a CSP with no inline or third-party scripts and no framing (widen with `securityHeaders.adminCsp`); `req.ip` is the proxy's until `trustProxy`; production refuses an auth secret shorter than 32 characters (and, in 5.0, a panel without `panel.auth(...)` or `panel.auth(false)`).
5. **Create/update answer `{ data: record, message, metadata }`** (read `body.data.id`, not `body.data.data`), and validation runs **before** `beforeCreate`/`beforeUpdate`: fill a required field in `beforeValidate`.
6. **Locked fields are not saved.** `disabled()`, `readOnly()` and `hidden()` fields (and fields a plugin hides or locks) are dropped from create/update on the server; add `.dehydrated()` to save one anyway. Relation create sets the FK itself: the child form needs no FK field.
