# AGENTS.md — working on KratosJs

Read this first. Then read [`docs/README.md`](docs/README.md) → "Module map", and only the
module doc for what you change (`docs/modules/*.md`). Each module doc lists its files, public
API, hooks, config, gotchas and tests, so you do not need to read the whole codebase.

## What KratosJs is

An admin-panel framework for Node.js, published as `@maxal_studio/kratosjs*` on npm (MIT).
You describe resources (MikroORM entities + a form + a table + hooks + actions) on a `Panel`;
the backend serves a JSON API, an auth router and a React admin SPA
(`@maxal_studio/kratosjs-react`). Since 3.0 it also renders server-side React "views"
(Inertia-style `panel.route()` + `reply.view()`). HTTP is pluggable: core defines a contract
(`src/http`), adapters implement it for Express, Fastify, Hapi, Koa and NestJS.

Current version: **5.3.0** (bumped, not published yet; 5.2.0 published 2026-12-24). All packages share one version
(`scripts/version.mjs` bumps them in lockstep).

## Package layout

| Path                                                      | npm name                        | What                                                                                              |
| --------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------- |
| `src/` → `dist/`                                          | `@maxal_studio/kratosjs`        | core: Panel, Resource, auth, http contract, views, builders, ORM adapter, media, i18n, validation |
| `vite/`                                                   | (core, `./vite` export)         | `kratosAdminVite()` / `kratosViewsVite()` vite plugins                                            |
| `packages/kratosjs-react`                                 | `@maxal_studio/kratosjs-react`  | admin SPA, `/server` + `/views` subpaths, plugin client API                                       |
| `packages/kratosjs-express`, `-fastify`, `-hapi`, `-koa`  | `@maxal_studio/kratosjs-<x>`    | HTTP adapters                                                                                     |
| `packages/kratosjs-nestjs`                                | `@maxal_studio/kratosjs-nestjs` | `mountKratos()` into a Nest app                                                                   |
| `packages/kratosjs-cli`                                   | `@maxal_studio/kratosjs-cli`    | `kratosjs new` scaffolder + generators                                                            |
| `packages/kratosjs-skill`                                 | `@maxal_studio/kratosjs-skill`  | portable Agent Skill (markdown, no build)                                                         |
| `examples/app`, `examples/sql-app`, `examples/nestjs-app` | —                               | runnable example panels (workspaces)                                                              |
| `examples/docs`                                           | —                               | VitePress docs site; most folders **symlink** to `docs/*`                                         |
| `test/`                                                   | —                               | core tests (vitest), `test/**/*.test.ts`                                                          |

**Plugins are separate git repos**, siblings of this one: `~/Sites/kratosjs-plugin-2fa`,
`-logging`, `-permissions` (also `-csv-export`, `-profile`; `-cms` is not git and not on npm).
Their 5.0.0 versions peer-depend on `@maxal_studio/kratosjs@^5.0.0`. Their docs: `docs/modules/plugin-*.md`.

## Commands

Run from the repo root. Node 24 (CI), npm workspaces.

```bash
npm install                     # installs all workspaces (examples included)
npm run build                   # clean + tsc (core → dist/) + build every package
npx tsc --noEmit                # typecheck core only (fast)
npm run lint                    # eslint ./src (core only)
npm run format:check            # prettier over the whole repo
npx vitest run                  # core tests only (test/**/*.test.ts)
npm test                        # core tests + every workspace's tests
npm run release                 # audit + build + npm publish ALL packages — owner only
```

One test file / one package:

```bash
npx vitest run test/authManager.test.ts              # one core test file
npx vitest run test/authManager.test.ts -t "refresh"  # one test by name
npm test -w @maxal_studio/kratosjs-fastify            # one package's tests
cd packages/kratosjs-react && npx vitest run src/auth/authApiClient.test.ts
cd ~/Sites/kratosjs-plugin-2fa && npx vitest run      # a plugin's tests
```

**Workspace tests import core from `dist/`** (CI builds before testing). After changing
`src/`, run `npx tsc` (core only, fast) before running a package's or a plugin's tests,
or they test the old build.

## Rules that bite

- **The pre-commit hook runs everything**: `.husky/pre-commit` → `npm run precommit` = lint + format
  check + `npm audit` + full build + core tests + every workspace's tests (build first: package
  tests and `test/optionalPeers.test.ts` load `dist/`). A commit takes minutes. In a git worktree,
  link the hook shims first (`ln -s <main>/.husky/_ <worktree>/.husky/_`, they are gitignored) or
  the hook silently does not run. The machine has crashed from overload: before a commit, a full
  suite or a build, take the shared lock
  (`mkdir /private/tmp/claude-501/s/785654544148/scratchpad/suite.lock`; if it exists, wait and
  retry; never remove a lock you did not create), wait until `uptime` load < 20, then `rmdir`.
- **Nothing is pushed, tagged or published without the owner's explicit OK.** Commit locally.
- **No new dependency without asking the owner** (name, source, size). Pin exact versions.
- **Breaking changes need a major version** and an entry under "Action needed" in
  `CHANGELOG.md`, plus a migration guide in `examples/docs/migration-v<N>.md`. Packages are
  public; users upgrade with the guide.
- **Every fix gets a test that fails before it.** Say something works only when a test shows it.
- **NodeNext ESM**: relative imports in `src/` end in `.js` (`import('./x.js')`), even for `.ts`.
- **Builder concerns (mixins)** in `src/formbuilder/concerns` and `src/tablebuilder/concerns`
  must declare `TBase & Constructor<NamedInterface>` as their return type; never add per-class
  interface merges. Guarded by `test/builderMixinTypes.test.ts` (no `/*elided*/` in `.d.ts`).
- **The core barrel stays light**: `src/index.ts` must not statically import optional peers or
  heavy SDKs. Load them lazily with dynamic `import()` (5.0 fixed `S3MediaAdapter`, which imported
  `@aws-sdk/*` statically in 4.x).
- **Auth is session and token guards since 5.0** (see `docs/modules/auth.md`, `auth-store.md`):
  opaque sessions and personal access tokens in a persistent auth store (the app's database;
  `MemoryAuthStore` is for tests and refused in production). No JWTs. Attempt limits reserve
  before checking (`factors.reserve()`).
- **Several instances behind a load balancer must behave like one.** State that has to hold across processes
  (sessions, tokens, attempt counters, jobs, schedules, unique keys) lives in a shared store and changes in one
  atomic operation there (a conditional update, `skip locked`, a Lua script), never in process memory or timers.
  Background work goes through `panel.jobs()` (`docs/modules/jobs.md`), not `setInterval`.
- **`role` is not part of the core user.** Base apps are role-free; the permissions plugin adds
  the `role` relation. Core only normalises a role when present (`src/auth/normalizeRole.ts`).
- **kratosjs-react**: plugin CSS contract is the `.k-*` classes (plugins ship precompiled JS
  Tailwind never scans); never template-build Tailwind class names; `vite.config.ts` builds only
  `styles.css` (JS comes from `tsc`); vitest versions must match across workspaces.
- **Docs**: user docs live in `docs/<topic>/` and are served by `examples/docs` through
  symlinks; `examples/docs/plugins/`, `index.md` and the migration guides live only there.
  Agent docs live in `docs/modules/`. Keep the module doc current in the same change as the code.
- **Every code change, new feature or docs edit checks all three, in the same change** (owner's rule):
    - **Docs website**: the page, its sidebar entry in `examples/docs/.vitepress/config.ts` (for a big feature also the
      top bar and `index.md`), links from related pages. Build it and look at it in a browser. The live site
      (docs.kratosjs.com) changes only when it is rebuilt and deployed.
    - **Skill** (`packages/kratosjs-skill/skill/kratosjs`), which AI users read: the reference file, the table and the
      `description` in `SKILL.md`, the README.
    - **CLI** (`packages/kratosjs-cli`): new or changed packages and versions (`src/drivers.ts`, `new.ts`), app
      templates (`panel.ts`, `.env.example`, Dockerfile, README), `make` commands, its README.
- `.claude/`: only `.claude/skills/kratosjs` (a symlink to the skill package) is tracked. Agent
  worktrees go in `.claude/worktrees/` (excluded in `.git/info/exclude`); keep local notes untracked.

## Release (owner only)

1. `node scripts/version.mjs <x.y.z>` (all packages in lockstep, internal peer ranges synced).
2. CHANGELOG entry, migration guide if breaking.
3. `npm run release` (audit, build, publish all nine packages), then each plugin repo:
   `npm run build && npm publish --access public`. Tag `v<x.y.z>` in each repo.
   A past release script is kept locally at `.claude/release-4.0.0.sh`.
   The npm account asks for a one-time code on every publish, so an agent's run stops at `EOTP`
   (nothing is published). The owner publishes from their own terminal; after a green
   `npm run release` up to the publish, `npm run publish:packages --ignore-scripts` skips the
   repeated lint and tests. Check `npm pack --dry-run` file lists first (5.0.0 caught a plugin
   shipping a compiled test).

## Commit messages

Short imperative subject; body says why. End with the attribution line your environment asks
for (for Claude: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`).
