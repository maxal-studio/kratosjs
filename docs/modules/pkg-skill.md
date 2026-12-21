# `@maxal_studio/kratosjs-skill` (packages/kratosjs-skill)

## Purpose

A portable [Agent Skill](https://agentskills.io): plain markdown that teaches AI coding assistants
(Claude Code, Cursor, Codex, VS Code/Copilot, Gemini CLI, …) how to build KratosJs 4.x panels.

- Users install it with `npx @maxal_studio/kratosjs-skill`.
- It contains no code apart from the installer, and has no build and no tests.
- AGENTS.md (package layout) lists it as "markdown, no build".

## Location & layout

| Path                             | Role                                                                                                                                                                                            |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `skill/kratosjs/SKILL.md`        | Entry file (58 lines). Front matter `name: kratosjs` plus a `description` trigger. Contains the import map, the authoring loop, a "Reference map — load on demand" table and the top 6 gotchas. |
| `skill/kratosjs/references/*.md` | Topic files the agent loads on demand (list below)                                                                                                                                              |
| `skill/kratosjs/.npmignore`      | Ignores `.impeccable/`                                                                                                                                                                          |
| `bin/install.mjs`                | Installer, exposed as the `kratosjs-skill` bin (`package.json` `bin`)                                                                                                                           |
| `README.md`                      | Per-tool install table                                                                                                                                                                          |
| `package.json`                   | `files: ["skill", "bin", "README.md", "!**/.impeccable"]`. Single script `install-skill` (`node bin/install.mjs`).                                                                              |

`references/` (line counts as of 4.0.0):

| File                 | Lines                             |
| -------------------- | --------------------------------- |
| `getting-started.md` | 109                               |
| `entities.md`        | 110                               |
| `resources.md`       | 96                                |
| `forms.md`           | 77                                |
| `tables.md`          | 78                                |
| `filters.md`         | 37                                |
| `cells.md`           | 69                                |
| `hooks.md`           | 107                               |
| `actions.md`         | 144                               |
| `widgets.md`         | 64                                |
| `pages.md`           | 55                                |
| `relations.md`       | 61                                |
| `media.md`           | 98                                |
| `auth.md`            | 77                                |
| `i18n.md`            | 24                                |
| `plugins.md`         | 95                                |
| `views.md`           | 152                               |
| `api.md`             | 141                               |
| `gotchas.md`         | 169 (includes "Upgrading to 4.0") |

Every file is linked from the reference-map table in `SKILL.md:27-49`. A new file must be added to
that table, or agents will never load it.

## Public API

The only executable part is the installer:

```
npx @maxal_studio/kratosjs-skill [tool] [--global|-g] [--dir <path>] [--force|-f] [--help|-h]
```

How `bin/install.mjs` works:

- **Source.** It copies `skill/kratosjs/`, resolved relative to the script (`:24-26`).
- **Tools.** The `TOOLS` map (`:30-38`) gives each tool a project-level and a home-level skills directory:

    | Tool                 | Project          | Home              |
    | -------------------- | ---------------- | ----------------- |
    | `claude`             | `.claude/skills` | `.claude/skills`  |
    | `agents`             | `.agents/skills` | `.agents/skills`  |
    | `cursor`             | `.cursor/skills` | `.cursor/skills`  |
    | `codex`              | `.agents/skills` | `.agents/skills`  |
    | `vscode` / `copilot` | `.github/skills` | `.copilot/skills` |
    | `gemini`             | `.gemini/skills` | `.gemini/skills`  |

- **Default.** With no tool argument it installs for `claude` and `agents` (`:112`).
- **`--global`.** Uses `homedir()` as the base instead of `cwd` (`:104`).
- **`--dir`.** Ignores the tool map and installs to `<dir>/kratosjs` (`:107-109`).
- **Existing installs.** It skips an existing install unless `--force` is given; with `--force` it runs `rmSync` and then `cpSync` (`:78-91`).
- **Errors.** It fails on an unknown flag or tool (`:48`, `:116`), or when `SKILL.md` is missing from the source (`:100-102`).

## Extension points & keeping it in sync

There is no generator, script or test that checks the skill against the code. Syncing is a manual rule:

- AGENTS.md ("Rules that bite"): update `references/*.md` when a public API or a recommended pattern changes.
- AGENTS.md ("Rules that bite"): agent docs live in `docs/modules/` and must be updated in the same change as the code.
- `SKILL.md:10` pins the version it describes ("KratosJS 4.x"). Bump it on a major release.
- Publishing: the root `publish:packages` script publishes it last (`package.json:44`). `scripts/version.mjs` keeps its version in lockstep with the other packages (`AGENTS.md`, Release step 1).
- Local dogfooding: `.claude/skills/kratosjs` in this repo is a symlink to `packages/kratosjs-skill/skill/kratosjs`, so edits are live for Claude Code sessions here. The symlink is tracked in git (`git ls-files .claude`).
- Users pick up a new version with `npx @maxal_studio/kratosjs-skill@latest --force` (`examples/docs/build-with-ai.md:48`).

## Config

None at runtime. The only "config" is the front matter in `SKILL.md:1-4`. Agents match the
`description` field against the user's task, so keep its trigger list (resource, entity,
FormBuilder, …) current.

## Gotchas

- **No `as any` in the skill's code.** `references/entities.md` types `EntitySchema<Row>` without casting `properties` (5.0, Gamnoid #22; the cast hid every property typo and agents copied it everywhere), shows the annotation a self-referencing entity needs, and its `// src/entities/*.ts` blocks are type-checked by `test/skillReferences.test.ts`. The same test fails on any `as any` in a skill code block without a `// why:` comment on that line or the line above.
- **Primary keys are documented incompletely.** "Primary keys per driver" in `references/entities.md:35-46` shows only SQL autoincrement and Mongo `_id` + `serializedPrimaryKey`. The CLI's `--id uuid` (mentioned at `SKILL.md:25` and `references/getting-started.md:10`) emits a uuid primary key with `onCreate: () => randomUUID()` (see `pkg-cli.md`, `packages/kratosjs-cli/src/ids.ts`), but no reference file shows that entity shape.
- **The help text leaves out `copilot`.** `printHelp` (`bin/install.mjs:65`) lists `claude, agents, cursor, codex, vscode, gemini`, but the `TOOLS` map also accepts `copilot` (`:36`).
- **`--dir` with no value crashes.** It reads `argv[++i]` (`:46`), which is `undefined`, and `resolve(undefined)` then throws a raw `TypeError` instead of the friendly `fail()` message.
- **Duplicate targets can occur.** `codex` and `agents` map to the same directory, so `npx … codex agents` tries the same target twice. The second attempt reports "already installed" (or, with `--force`, deletes and recopies).
- **`--force` deletes the whole `<root>/kratosjs` folder** (`:85`). Local edits to an installed copy are lost.
- **Hidden folders.** `.impeccable/` caches are excluded from the npm tarball twice: by the `files` negation and by `skill/kratosjs/.npmignore`. Keep any other tool caches out of `skill/` too, because `cpSync` copies everything under it on install.

## Build / test commands

- No build, no test, no lint. To check the package contents: `cd packages/kratosjs-skill && npm pack --dry-run`.
- To try the installer locally (writes into the target directory): `node packages/kratosjs-skill/bin/install.mjs --dir /tmp/skill-check --force`.
