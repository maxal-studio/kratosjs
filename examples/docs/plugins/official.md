# Official Plugins

These plugins are maintained with KratosJs and published on npm under `@maxal_studio`
([search npm for `kratosjs`](https://www.npmjs.com/search?q=kratosjs)). Each one is a
regular [plugin](/plugins/overview): install it, add it to `panel.plugins([...])`, restart.

| Plugin                                                  | What it adds                                               | Client UI | Needs  |
| ------------------------------------------------------- | ---------------------------------------------------------- | --------- | ------ |
| [Permissions](#permissions)                             | Roles, and per-role access to resources, pages and actions | yes       | an ORM |
| [Two-factor authentication](#two-factor-authentication) | TOTP codes (authenticator apps) at sign-in                 | yes       | an ORM |
| [Profile](#profile)                                     | A page where users edit their details and password         | yes       | an ORM |
| [Logging](#logging)                                     | An audit log of every operation and media change           | no        | an ORM |
| [CSV export](#csv-export)                               | An **Export CSV** button on every table                    | no        | —      |

**Versions.** A plugin's major version follows KratosJs: plugin `4.x` needs
`@maxal_studio/kratosjs` `^4.0.0`; for KratosJs 3 install the plugin's `3.x`
(`npm install @maxal_studio/kratosjs-plugin-<name>@3`).

**Client parts load themselves.** A plugin with a client UI declares it in its
`package.json` (`"kratosjs": { "client": "…/client" }`), and the admin entry's
`virtual:kratos-client` import bundles it. In an app scaffolded by the CLI there is nothing to
add to `src/admin/main.tsx`. If your entry lists plugins by hand
(`mountAdminPanel({ plugins: [...] })`), add the plugin's `/client` export there.

**Plugins with entities** register their tables with the panel: on SQL, their migrations run
on start (see [Entities & Migrations](/plugins/migrations)), on MySQL, MariaDB, PostgreSQL or
SQLite.

## Permissions

`@maxal_studio/kratosjs-plugin-permissions` — role-based access control with a visual
**Permissions** page. A role grants, per resource, the CRUD operations, the visible form
fields, table columns, actions and widgets, and, per page, its blocks. The navigation hides
what a role cannot open, and the API enforces the same rules.

```bash
npm install @maxal_studio/kratosjs-plugin-permissions
```

```ts
import { PermissionsPlugin } from '@maxal_studio/kratosjs-plugin-permissions';

panel
	.resources([UserResource /* , ... */]) // the user resource before the plugin
	.plugins([new PermissionsPlugin()]);
```

- The plugin adds a `role` relation (by id) to the user entity named `User`; pass
  `{ userEntityName: 'Account' }` for another name. Add a **Role** select to your user form
  (`SelectInput.make('role').relationship('role', 'name', 'admin-roles')`). Since 5.0 the plugin
  puts the role id on the signed-in user itself (no `extendUser` needed for `entityUsers`
  sources).
- **Everything is denied unless granted**: resources, fields and columns (per name, or
  `'all'` / `'readonly'` / `'editable'` for all at once), actions, widgets (a denied widget
  answers `403 widget_denied`) and exports (`export: true`, which also covers every action
  that `exportsTo(format)`). Tabs and page blocks show unless hidden.
- **Super admins** bypass every check: a role whose slug is `admin`, or ids in
  `{ superAdminRoleIds: [...] }` / `PermissionsPlugin.markSuperAdminRole(id)`.
- Only a super admin can open the **Permissions** page, create, edit or delete roles, or set a
  user's `role`, whatever a role was granted: a role that could do any of these could grant
  itself anything.
- A role's slug never changes after create, a role users still have cannot be deleted, and
  `{ fixedRoles: true }` stops roles being created, deleted or renamed at all. The editor's save
  runs the `admin-roles` resource hooks, and `{ requireFreshAuth: true }` makes it ask for a
  fresh sign-in confirmation.
- Apps that run their own migrations import `entities`, `migrations` and
  `roleColumnMigration({ table: 'user' })` (the `role_id` column on your user table).

Full guide: the plugin's
[README](https://www.npmjs.com/package/@maxal_studio/kratosjs-plugin-permissions).

## Two-factor authentication

`@maxal_studio/kratosjs-plugin-2fa` — adds a 6-digit code step to sign-in for users who turned
it on, and a **Security › Two-factor authentication** page where each user enables, checks or disables
their authenticator app. Built on [auth challenges](/plugins/auth-plugins), so the attempt
limits of `panel.auth({ challengeAttempts })` apply. Each code is accepted once, and enabling or
disabling allows 5 wrong codes per user in 15 minutes.

```bash
npm install @maxal_studio/kratosjs-plugin-2fa
```

```ts
import { TwoFactorPlugin } from '@maxal_studio/kratosjs-plugin-2fa';

panel
	.auth({
		/* ... */
	})
	.plugins([
		new TwoFactorPlugin({
			issuer: 'My App',
			encryptionKey: process.env.TWO_FACTOR_KEY, // 32+ characters
			required: true, // optional: everyone sets it up at sign-in
		}),
	]);
```

- `issuer` (default `'KratosJs'`) is the account label in authenticator apps.
- `encryptionKey` encrypts TOTP secrets at rest (AES-256-GCM). Without it the key is derived
  from the app secret (`auth({ secret })`), so changing the secret makes the stored secrets
  unreadable: set your own key in production. Upgrading from 4.x keeps them readable when the
  app passes its old secret value as `secret`. To change it, pass the old key in `previousEncryptionKeys`: secrets
  saved with it still work and are saved again with the new key when used.
- `required` (`true` or `(user) => boolean`) makes users set up 2FA at sign-in, right after
  the password: a set-up step (QR code, key, confirm with a code), then a step that shows
  the recovery codes until the user confirms they saved them. Both steps last 30 minutes.
- Enabling gives one-time recovery codes (`recoveryCodes`, default 10), stored hashed. One
  works in place of a code at sign-in or to turn 2FA off; `plugin.reset(userId)` turns a
  user's 2FA off for support.
- Turning 2FA off needs a current code or a recovery code, and an active setup cannot be
  replaced until it is turned off, so a stolen session cannot swap in its own authenticator.

Full guide: [Auth Challenge Plugins](/plugins/auth-plugins) and the plugin's
[README](https://www.npmjs.com/package/@maxal_studio/kratosjs-plugin-2fa).

## Profile

`@maxal_studio/kratosjs-plugin-profile` — a **Profile** page where the signed-in user edits
their name, email, phone and avatar, and changes their password (the current password is
required to change the password or the email). The page reads and writes only those fields; the password hash never leaves the
server.

```bash
npm install @maxal_studio/kratosjs-plugin-profile
```

```ts
import { ProfilePlugin } from '@maxal_studio/kratosjs-plugin-profile';

panel.plugins([new ProfilePlugin()]); // { userEntity: 'Account' } for another entity name
```

Avatars go to the plugin's own `POST /profile/avatar` route (PNG, JPEG, WebP or GIF, at most
5 MB, checked by content) and are stored with the panel's [media adapter](/media/overview)
through `req.uploadMedia()`, so the panel's media hooks and upload access check run. The
profile only accepts an avatar the same user uploaded there, so the plugin needs no global
media routes.

Full guide: the plugin's
[README](https://www.npmjs.com/package/@maxal_studio/kratosjs-plugin-profile).

## Logging

`@maxal_studio/kratosjs-plugin-logging` — records every create, update, delete, list, view,
custom action and error, plus every media upload and delete (`media.upload`, `media.delete`,
`media.error`), with the user, and shows them in a **Logs** section. Server-only. Sensitive
fields (passwords, hashes, secrets, tokens, API keys, auth headers and cookies, 2FA codes,
card and identity numbers) are stored as `[redacted]`, and secrets in error messages are
scrubbed.

```bash
npm install @maxal_studio/kratosjs-plugin-logging
```

```ts
import { LoggingPlugin } from '@maxal_studio/kratosjs-plugin-logging';

panel.resources([UserResource /* , ... */]).plugins([new LoggingPlugin()]);
```

Full guide: the plugin's
[README](https://www.npmjs.com/package/@maxal_studio/kratosjs-plugin-logging).

## CSV export

`@maxal_studio/kratosjs-plugin-csv-export` — an **Export CSV** button on every resource
table. The file has the table's columns (formatted as in the table) for the selected rows,
or for every row matching the current search and filters (at most 10,000). Text that a
spreadsheet would run as a formula (starting with `=`, `+`, `-`, `@`, also after spaces or in
full-width form) is prefixed with `'`.
Server-only, no configuration. `table().exportable(false)` removes the buttons and makes
the table impossible to export as CSV (`403 export_disabled`; core does not refuse other
formats' exporters); with the permissions plugin, a role exports with the resource's
`export: true` grant.

```bash
npm install @maxal_studio/kratosjs-plugin-csv-export
```

```ts
import { CsvExportPlugin } from '@maxal_studio/kratosjs-plugin-csv-export';

panel.plugins([new CsvExportPlugin()]);
```

Full guide: the plugin's
[README](https://www.npmjs.com/package/@maxal_studio/kratosjs-plugin-csv-export).

## Writing your own

See [Creating Plugins](/plugins/creating-plugins), or scaffold one with
`npx @maxal_studio/kratosjs-cli plugin my-plugin`.
