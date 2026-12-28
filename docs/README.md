# KratosJs Resource Documentation

This directory contains the documentation for `@maxal_studio/kratosjs`.

## Module map (for contributors and coding agents)

Start with [`AGENTS.md`](../AGENTS.md) (commands, rules). Each module doc under
[`modules/`](./modules/) lists its files, public API, hooks, config, gotchas and tests, written
from the code with file:line citations, so you can change one module without reading the rest.

| Module                                                                    | Source                                                                                                                        | Doc                                                   |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Panel builder, start/stop, request pipeline, ORM wiring, request context  | `src/Panel.ts`, `src/panel/{OrmManager,PanelHooks,applyGlobalConfiguration,metadata,BadgeCache}.ts`, `src/RequestContext*.ts` | [panel](./modules/panel.md)                           |
| Resources, pages, hooks, `findById`/`list`/`listRelated`                  | `src/Resource.ts`, `src/BaseResource.ts`, `src/Page.ts`, `src/resource/`                                                      | [resource](./modules/resource.md)                     |
| Panel API routes and access checks                                        | `src/panel/controllers/`, `src/panel/{access,recordAccess,listQuery,export,request,enrichFormSchema,mediaUpload}.ts`          | [controllers](./modules/controllers.md)               |
| HTTP contract, pipeline, security headers, rate limits, admin SPA serving | `src/http/`                                                                                                                   | [http](./modules/http.md)                             |
| Database adapter (MikroORM), filters, ORM helpers                         | `src/adapters/database/`, `src/orm/`                                                                                          | [data-adapters](./modules/data-adapters.md)           |
| Media storage (local, S3), signing, media hooks                           | `src/adapters/media/`, `src/panel/MediaManager.ts`                                                                            | [media](./modules/media.md)                           |
| Plugin API                                                                | `src/plugins/`                                                                                                                | [plugins-api](./modules/plugins-api.md)               |
| Helpers, admin/views client scaffolding                                   | `src/utils/`, `src/scaffold/`                                                                                                 | [utils-scaffold](./modules/utils-scaffold.md)         |
| Auth: providers, tokens, challenges, sessions                             | `src/auth/`                                                                                                                   | [auth](./modules/auth.md)                             |
| Auth store (5.0): sessions, tokens, identities, codes, counters in the DB | `src/auth/store/`                                                                                                             | [auth-store](./modules/auth-store.md)                 |
| OAuth server (5.4): your own apps sign in through the site                | `src/auth/oauthServer/`                                                                                                       | [oauth-server](./modules/oauth-server.md)             |
| Background jobs, workers, schedules (5.2): database and Redis drivers     | `src/jobs/`                                                                                                                   | [jobs](./modules/jobs.md)                             |
| Server-rendered views, CSRF, flash                                        | `src/views/`                                                                                                                  | [views](./modules/views.md)                           |
| i18n                                                                      | `src/i18n/`                                                                                                                   | [i18n](./modules/i18n.md)                             |
| Validation engine and schema validators                                   | `src/validation/`, `src/validators/`                                                                                          | [validation](./modules/validation.md)                 |
| Form builder                                                              | `src/formbuilder/`                                                                                                            | [formbuilder](./modules/formbuilder.md)               |
| Table builder, columns, filters, actions                                  | `src/tablebuilder/`                                                                                                           | [tablebuilder](./modules/tablebuilder.md)             |
| Page blocks and widgets                                                   | `src/blocks/`, `src/widgets/`                                                                                                 | [blocks-widgets](./modules/blocks-widgets.md)         |
| `@maxal_studio/kratosjs-react` (admin SPA, views client)                  | `packages/kratosjs-react/`, `vite/`                                                                                           | [pkg-react](./modules/pkg-react.md)                   |
| HTTP adapters: Express, Fastify, Hapi, Koa, NestJS                        | `packages/kratosjs-{express,fastify,hapi,koa,nestjs}/`                                                                        | [pkg-http-adapters](./modules/pkg-http-adapters.md)   |
| CLI scaffolder                                                            | `packages/kratosjs-cli/`                                                                                                      | [pkg-cli](./modules/pkg-cli.md)                       |
| Agent Skill                                                               | `packages/kratosjs-skill/`                                                                                                    | [pkg-skill](./modules/pkg-skill.md)                   |
| Two-factor plugin (separate repo)                                         | `~/Sites/kratosjs-plugin-2fa`                                                                                                 | [plugin-2fa](./modules/plugin-2fa.md)                 |
| Logging plugin (separate repo)                                            | `~/Sites/kratosjs-plugin-logging`                                                                                             | [plugin-logging](./modules/plugin-logging.md)         |
| Permissions plugin (separate repo)                                        | `~/Sites/kratosjs-plugin-permissions`                                                                                         | [plugin-permissions](./modules/plugin-permissions.md) |
| Profile plugin (separate repo)                                            | `~/Sites/kratosjs-plugin-profile`                                                                                             | [plugin-profile](./modules/plugin-profile.md)         |

Plans for larger changes live in [`plans/`](./plans/).

## Build with AI

You can generate admin panels with an AI coding assistant instead of writing everything by hand. The **[`@maxal_studio/kratosjs-skill`](https://www.npmjs.com/package/@maxal_studio/kratosjs-skill)** package installs a portable [Agent Skill](https://agentskills.io) that teaches Claude Code, Cursor, VS Code / Copilot, OpenAI Codex, Gemini CLI, and 40+ other tools the framework's current conventions and gotchas:

```bash
npx @maxal_studio/kratosjs-skill
```

Then ask your assistant to build resources, forms, tables, hooks, actions, widgets, relations, and more — it will follow the verified patterns documented below.

## Topics

### Backend & HTTP

- [HTTP Adapters](./backend/http-adapters.md)
- [Views (SSR)](./backend/views.md)
- [Writing an HTTP Adapter](./backend/writing-an-adapter.md)

### Database

- [Database & MikroORM](./database/overview.md)

### Resources

- [Resources Overview](./resources/overview.md)
- [Creating Resources](./resources/creating-resources.md)
- [Navigation Badges](./resources/navigation-badges.md)
- [Actions](./resources/actions.md)
- [Hooks](./resources/hooks.md)
- [Relations](./resources/relations.md)
- [Widgets](./resources/widgets.md)
- [Custom Widgets](./resources/custom-widgets.md)

### Pages

- [Pages Overview](./pages/overview.md)
- [Creating Pages](./pages/creating-pages.md)
- [Blocks](./pages/blocks.md)

### Forms

- [Forms Overview](./forms/overview.md)
- [Text Input](./forms/text-input.md)
- [Select](./forms/select.md)
- [Textarea](./forms/textarea.md)
- [Checkbox](./forms/checkbox.md)
- [Toggle](./forms/toggle.md)
- [Radio](./forms/radio.md)
- [Date Time Picker](./forms/date-time-picker.md)
- [Color Picker](./forms/color-picker.md)
- [File Upload](./forms/file-upload.md)
- [Rich Editor](./forms/rich-editor.md)
- [Repeater](./forms/repeater.md)
- [Section](./forms/section.md)
- [Group](./forms/group.md)
- [Tags Input](./forms/tags-input.md)
- [Tabs](./forms/tabs.md)
- [Hidden](./forms/hidden.md)
- [Custom Fields](./forms/custom-fields.md)

### Tables

- [Tables Overview](./tables/overview.md)
- [Grouping & Metrics](./tables/grouping.md)
- [Text Column](./tables/text-column.md)
- [Icon Column](./tables/icon-column.md)
- [Image Column](./tables/image-column.md)
- [Video Column](./tables/video-column.md)
- [Media Column](./tables/media-column.md)
- [Color Column](./tables/color-column.md)
- [Tags Column](./tables/tags-column.md)
- [Badge Column](./tables/badge-column.md)
- [View Column](./tables/view-column.md)
- [Toggle Column](./tables/toggle-column.md)
- [Checkbox Column](./tables/checkbox-column.md)
- [Select Column](./tables/select-column.md)
- [Text Input Column](./tables/text-input-column.md)
- [Filters](./tables/filters.md)
- [Date Filter](./tables/date-filter.md)
- [Custom Filter](./tables/custom-filter.md)
- [Tabs](./tables/tabs.md)
- [Custom Columns](./tables/custom-columns.md)

### Authentication

- [Authentication Overview](./authentication/overview.md)
- [Email & Password Auth](./authentication/email-auth.md)
- [OAuth Providers](./authentication/oauth.md)
- [Sign-in for Your Apps (OAuth server)](./authentication/oauth-server.md)

### Media

- [Media Management Overview](./media/overview.md)
- [Local Storage](./media/local-storage.md)
- [S3 Storage](./media/s3-storage.md)

### Customization

- [Slots](./customization/slots.md)
