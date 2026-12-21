# Theme A: packaging and scaffolding

### Action needed

- **S3 users install the AWS SDK themselves.** `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner`
  are no longer dependencies of `@maxal_studio/kratosjs`, only optional peers:
  `npm install @aws-sdk/client-s3 @aws-sdk/s3-request-presigner`. The core barrel no longer loads them;
  `S3MediaAdapter` imports them on its first upload, delete or signed URL, and that use fails with an
  error naming both packages when they are missing. Apps without S3 (and pnpm installs) start without
  them. (Gamnoid #26)
- **`S3MediaAdapter.getClient()` is async**: `const client = await adapter.getClient<S3Client>()`. The client is
  created on first use, after the SDK loads. Its declared type is the structural `S3ClientLike` (exported) unless you
  pass the SDK's `S3Client` as the type argument, so KratosJs's type declarations no longer import `@aws-sdk/*` and
  apps without the SDK type-check with `skipLibCheck: false`. (Gamnoid #26)

### Added

- `kratosjs build-admin [--out-dir <dir>] [--config <file> | --no-config]` (CLI) and the
  `kratosjs-build-admin` bin of `@maxal_studio/kratosjs` (also `buildAdminClient()` from
  `@maxal_studio/kratosjs/vite`): build the admin client for production with KratosJs's own `vite` and
  `@vitejs/plugin-react`, so the app needs neither; installed plugin clients are composed into
  `virtual:kratos-client` as in development. New apps use it as `build:admin`, and their scaffolded
  `vite.config.mts` no longer imports `vite` (`export default kratosAdminVite();`). Existing apps that
  want to drop vite remove `import { defineConfig } from 'vite'` from that file. (Gamnoid #34)
- `panel.adminClient({ distDir })`: the folder of the production admin bundle (absolute, or relative to
  `process.cwd()`; default `dist/admin-client`, else `dist/admin`). `adminClient(true | false)` works as
  before. (Gamnoid #34)
- `kratosAdminVite({ root })` / `kratosViewsVite({ root })`: the app root the `optimizeDeps.include` ids
  are resolved from (default `vite.root`, else `process.cwd()`). (Gamnoid #34)
- `kratosjs new --id uuid` and `make resource --id uuid` give the key a database default as well as
  `onCreate`: `defaultRaw: 'gen_random_uuid()'` on PostgreSQL, `'(UUID())'` with `ignoreSchemaChanges: ['default']` (no perpetual schema diff) on MySQL and MariaDB (none
  on SQLite), so the app's own `em.insert` / `insertMany` and raw SQL, which skip `onCreate`, get a key.
  The skill and the database docs say which insert paths run `onCreate`. (Gamnoid #23)

### Fixed

- `import { Panel } from '@maxal_studio/kratosjs'` no longer fails with "Cannot find package
  '@aws-sdk/client-s3'" when the optional AWS SDK is not installed. (Gamnoid #26)
- `kratosAdminVite({ vite: { optimizeDeps: { include } } })` adds the app's ids to KratosJs's
  pre-bundle list instead of replacing it (which broke the dev admin client), and ids the app cannot
  resolve itself (pnpm: `react-hook-form` lives under kratosjs-react) are named through the KratosJs
  package that depends on them (`@maxal_studio/kratosjs-react > react-hook-form`); ids nothing provides
  are left out, so vite no longer warns "Failed to resolve dependency". Same for `kratosViewsVite`.
  (Gamnoid #34)
- `kratosjs make resource --id uuid` in a MongoDB app is refused, as `kratosjs new` refuses it, instead
  of silently writing ObjectId keys. (Gamnoid #23)
- The skill's entity examples, the database and resource docs, and the scaffolded `User` and
  `make resource` entities are typed `EntitySchema<Row>` without the `properties: { … } as any` cast,
  which hid misspelt options and wrong `kind`s; the skill shows the annotation a self-referencing entity
  needs. A test type-checks the skill's entity files and the generated entities, and fails on any
  `as any` in the skill's code without a `// why:` comment. (Gamnoid #22)
