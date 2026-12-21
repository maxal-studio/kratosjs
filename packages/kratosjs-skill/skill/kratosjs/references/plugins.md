# Plugins & the React client

## The React client entry

The admin UI is mounted in `src/admin/main.tsx`. The scaffold auto-imports every installed plugin's manifest via `virtual:kratos-client` — you don't edit this file to add a plugin:

```tsx
import { mountAdminPanel } from '@maxal_studio/kratosjs-react';
import { pluginClients } from 'virtual:kratos-client';
import '@maxal_studio/kratosjs-react/styles.css';
import { ResetTimer } from './ResetTimer';

mountAdminPanel({
	plugins: pluginClients, // auto-discovered from deps' `kratosjs.client` package.json field
	slots: {
		'panel.footer': { id: 'reset-timer', render: () => <ResetTimer /> },
	},
});
```

- `plugins` — client manifests; `pluginClients` from `virtual:kratos-client` is the auto-discovered list. You can still import a manifest explicitly (`import x from 'pkg/client'`) and append it.
- `slots` — inject custom React into named UI slots (e.g. `panel.footer`, `detail.afterDetails`). Each slot entry is `{ id, render }`; `render` receives the slot context.

## Using plugins on the backend

Register plugin instances on the panel: `.plugins([new LoggingPlugin(), new CsvExportPlugin(), new PermissionsPlugin({ superAdminRoleIds: [1] })])`. Plugins with a UI declare `"kratosjs": { "client": "…/client" }` and `virtual:kratos-client` bundles them — nothing to add to `main.tsx` in a CLI-scaffolded app (only an entry that lists `plugins` by hand needs the `/client` import).

Official plugins (npm `@maxal_studio/kratosjs-plugin-*`; plugin major = KratosJs major, so `5.x` needs `@maxal_studio/kratosjs@^5`). Reach for these before building the feature yourself — e.g. never hand-roll staff roles or 2FA:

| Package suffix | Class               | What it adds                                                                             | Notes                                                                                                                                                                          |
| -------------- | ------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `permissions`  | `PermissionsPlugin` | Roles (`admin-roles`), per-role CRUD/fields/columns/actions/widgets/pages, nav filtering | patches a `role` m:1 onto the `User` entity (`userEntityName` option); super admin = role slug `admin` or `superAdminRoleIds`; only super admins edit roles or set a `role`    |
| `2fa`          | `TwoFactorPlugin`   | TOTP step at sign-in + Security › Two-factor authentication page                         | options below; setup/enable answer 409 while 2FA is on; TOTP codes single-use                                                                                                  |
| `profile`      | `ProfilePlugin`     | Profile page: details, avatar, password/email change (current password required)         | `userEntity` option; avatars via its own `POST /profile/avatar` (`req.uploadMedia`, resourceSlug `profile`)                                                                    |
| `logging`      | `LoggingPlugin`     | Audit log of CRUD, actions, errors, `media.*`                                            | server-only; passwords/hashes/secrets/tokens/auth headers/2FA codes stored as `[redacted]`                                                                                     |
| `csv-export`   | `CsvExportPlugin`   | Export CSV on every table                                                                | server-only; formula-looking text prefixed with `'`; not on `exportable(false)` tables (core refuses them too); with `permissions`, a role needs the resource's `export` grant |

`new TwoFactorPlugin({ issuer, encryptionKey, previousEncryptionKeys, required, recoveryCodes })`: `encryptionKey` encrypts TOTP secrets at rest (AES-256-GCM; ≥ 32 chars or a 32-byte Buffer). Its default, `panel.deriveKey('2fa-secrets')`, changes with the app secret (`auth({ secret })`; the same bytes as 4.x for the same value, so passing the old `JWT_SECRET` value keeps it) and then locks every 2FA user out, so set it in production; on a key change list the old one in `previousEncryptionKeys`. `required: true | (user) => boolean` makes users without 2FA enrol at sign-in (`2fa-enroll` step, then `2fa-recovery-codes` shows the codes until the user confirms they saved them; 30 minutes each). `recoveryCodes` = how many one-time, hashed recovery codes a user gets (default 10). `await plugin.reset(userId)` removes a user's secret and codes (support for lost devices; check who asks).

Docs: `/plugins/official` on the docs site.

## Scaffolding a plugin

```bash
npx @maxal_studio/kratosjs-cli plugin my-plugin              # server + React client (default)
npx @maxal_studio/kratosjs-cli plugin my-plugin --no-client  # server-only
```

Generates a plugin package with a server plugin class (`{{PluginName}}Plugin.ts`) and — by default — a client entry (`src/client/index.tsx`) with a `definePluginClient` manifest plus sample `{{PluginName}}Field.tsx` (custom field) and `{{PluginName}}Panel.tsx` (a `detail.afterDetails` slot) components. `@maxal_studio/kratosjs-react`/`react`/`react-dom` are added as devDependencies, and `package.json` gets a `"kratosjs": { "client": "kratosjs-plugin-my-plugin/client" }` field so the app's `virtual:kratos-client` auto-imports the manifest (no `main.tsx` edit). A slot manifest looks like:

```tsx
export default definePluginClient({
	name: 'audit',
	slots: {
		'detail.afterDetails': {
			id: 'audit-trail',
			render: ({ resourceSlug, record }) => <AuditTrail resourceSlug={resourceSlug} record={record} />,
		},
	},
});
```

Slot context supplies `{ slot, resourceSlug?, record? }` depending on placement; give your component its own props (don't type it as the full `SlotContext`) and pass the fields you need.

## Plugin shape

A plugin is a class the panel calls during setup. It can:

- register **resources**, admin **pages**, **routes**, **hooks**, **validation rules**;
- register public **SSR view routes** via `panel.route('get', '/path', (req, reply) => reply.view('{name}::Page', props))` — the page component ships in the client manifest's `pages` (namespaced `{name}::`);
- add **sign-in methods** (`defineSignInMethod`) or **login steps** (`panel.registerAuthChallenge`, contract unchanged from 4.x), and listen to **auth events** (`panel.auth().on(...)`);
- patch existing entities (e.g. the permissions plugin adds a `role` relation to `User`);
- register **translations** (`registerTranslations`).

Keep plugin entities **driver-agnostic**. Declare `@maxal_studio/kratosjs` (and React libs for the client) as **peer dependencies**.

Rules for plugin routes that touch users or files:

- Find rows by id with `primaryKeyWhere(em, entity, id)` (core), never `Number(id)`: ids arrive as strings and may be UUIDs, bigints or ObjectIds.
- Hash and check passwords with core `hashPassword()` / `verifyPassword()`; don't add `bcrypt`.
- Answer an allow-list of fields, never the user row (it holds the password hash).
- Encrypt/sign plugin data with `panel.deriveKey(purpose)` (32 bytes from the app secret, one per purpose; throws without `panel.auth({ secret })`; `panel.deriveKeys(purpose)` adds the previous secrets' keys while `secret: [next, current]` rotates; offer a key option for data that must survive a secret change).
- Auth from a plugin goes through `panel.auth()` (the `AuthService`; call it in `boot`/a route, after the app's `panel.auth({...})`): `on('signed_in' | 'sign_in_failed' | 'signed_out' | 'challenge_passed' | 'challenge_failed' | 'session_revoked' | 'token_created' | 'token_revoked', fn)` for audit logs (ids only; the logging plugin uses these), `revokeSessions({ id }, { tokens? })` after a password or email change, `rotateSession(req, reply)` to keep the current browser signed in with a new session id (returns the new CSRF token for the answer), `tokens.create/list/revoke`. `panel.getAuthManager()`, JWTs and `generateTokens` are gone: never read or sign a token yourself.
- Plugin routes that write with the session cookie need the CSRF token: the admin client's `authenticatedFetch` (from `@maxal_studio/kratosjs-react`) sends it; a bare `fetch` gets `419 csrf_mismatch`.
- Count guesses of a plugin's own codes in the auth store: `new ChallengeAttemptLimiter(limits, () => panel.auth().getStore().counters, 'my-plugin')` (database-backed, shared by instances).
- Store files with `req.uploadMedia(file, { path, filename, contentType, resourceSlug, fieldName })` (hooks, access check, random name) and accept a key from a later request only with its receipt: `verifyUploadReceipt(panel.getMediaSigner(), receipt, { userId, bucket, key })`.
- Big JSON bodies need a per-route `{ bodyLimit }` (default 1mb).
- SQL migrations must run on MySQL, MariaDB, PostgreSQL and SQLite, and run again after a failed MySQL run: branch on `sqlSchema(this).dialect` and guard each `alter` with `hasColumn()` (see `references/entities.md` and gotchas §18). The official plugins' migrations do since 4.0. Export them: an app whose migration scripts run without the panel lists them in its own `migrationsList` too, and the panel skips names already listed.
- Client components that render HTML from records use `SafeHtml` / `sanitizeHtml` from `@maxal_studio/kratosjs-react` (DOMPurify), never raw `dangerouslySetInnerHTML`; render titles and labels as text.
- Let unexpected errors throw: the panel logs them and answers a generic 500. Throw `ForbiddenError`/`NotFoundError`/... for expected ones.

## Client customizations

Custom **fields**, **columns**, **widgets**, **blocks**, and SSR view **pages** follow the same two-part pattern: a backend class/route that serializes config + data, and a React component registered on the client via the plugin manifest (`definePluginClient` from `@maxal_studio/kratosjs-react/plugin`), referenced by name. Register the component in the plugin's client manifest, then include that manifest in `mountAdminPanel({ plugins: [...] })` (or let `virtual:kratos-client` auto-import it via the package's `kratosjs.client` field). SSR pages go under the `pages` key of a **views** manifest (package.json `kratosjs.views`, bundled by `virtual:kratos-views`, separate from the admin `client` manifest) and are referenced as `'{name}::Key'`; see `references/views.md`.

**Auto-discovery contract** (both halves required): export the manifest from a `./client` export AND declare `"kratosjs": { "client": "<pkg>/client" }` in the plugin's package.json. The CLI writes both; a plugin missing the field loads on the server while its components are silently never registered. Plugin clients are bundled into the app's admin and SSR builds by Vite — never imported by Node directly — so they may ship bundler-targeted ESM.

For the full plugin authoring guide (routes, resource plugins, hooks plugins, custom validation rules, custom components), see the framework's plugin documentation.
