# Creating Plugins

This guide walks you through creating custom plugins for KratosJs, with practical examples.

## Quick Start

Scaffold a standalone plugin package with the CLI:

```bash
# server + React client (the default)
npx @maxal_studio/kratosjs-cli plugin my-plugin

# server-only plugin (no React UI)
npx @maxal_studio/kratosjs-cli plugin my-plugin --no-client
```

Then:

```bash
cd kratosjs-plugin-my-plugin
npm install
npm run build
```

### What gets generated

Plugins scaffold **with the React client by default** (`--no-client` omits the `client`
column below). `@maxal_studio/kratosjs-react`, `react`, and `react-dom` are added as
devDependencies so the client builds immediately.

| Path                           | Purpose                                                        |
| ------------------------------ | -------------------------------------------------------------- |
| `src/MyPluginPlugin.ts`        | Plugin class — `getName()` + `register(panel)`                 |
| `src/index.ts`                 | Server entry — re-exports the plugin class                     |
| `package.json`                 | Dual `.`/`./client` exports + a `kratosjs.client` field        |
| `tsconfig.server.json`         | Compiles server code to `dist/server/`                         |
| `src/client/index.tsx`         | Client manifest via `definePluginClient` (field + slot sample) |
| `src/client/MyPluginField.tsx` | Sample custom field component                                  |
| `src/client/MyPluginPanel.tsx` | Sample slot component (rendered under a record's details)      |
| `tsconfig.client.json`         | Compiles client code to `dist/client/`                         |

Register the server plugin in your app's `src/index.ts` via `.plugins([...])`. The
client manifest is **auto-discovered** — the generated `package.json` declares
`"kratosjs": { "client": "kratosjs-plugin-my-plugin/client" }`, and the app's
`virtual:kratos-client` module imports it automatically, so you don't edit
`src/admin/main.tsx` when adding a plugin. (You can still pass it explicitly to
`mountAdminPanel({ plugins: [...] })` if you prefer.)

## Plugin Package Structure

A plugin is an npm package. A typical layout:

```text
my-plugin/
├── package.json          # exports: { ".": server, "./client": client }
├── tsconfig.server.json  # builds src/** (excluding client) to dist/
├── tsconfig.client.json  # builds src/client/** (JSX) to dist/client/
└── src/
    ├── index.ts          # server entry: Plugin class + builder classes
    ├── MyPlugin.ts       # Main plugin class
    ├── MyResource.ts     # Resources (optional)
    ├── MyPage.ts         # Pages (optional)
    ├── myController.ts   # Route handlers (optional)
    ├── entities/         # Driver-agnostic entity factories (optional)
    ├── migrations/sql/   # SQL migrations (optional)
    └── client/
        ├── index.ts      # client entry: definePluginClient manifest (optional)
        └── MyField.tsx   # React components (optional)
```

```json
// package.json essentials
{
	"name": "@my-scope/kratosjs-plugin-my-plugin",
	"type": "commonjs",
	"exports": {
		".": { "types": "./dist/index.d.ts", "default": "./dist/index.js" },
		"./client": { "types": "./dist/client/index.d.ts", "default": "./dist/client/index.js" }
	},
	"peerDependencies": {
		"@maxal_studio/kratosjs": "^x.x.x"
	}
}
```

Plugins that have no UI components can skip the `./client` entry entirely (see the `logging` and `profile` plugins).

### Peer dependencies

Declare the packages your plugin builds against as **`peerDependencies`**, not regular
`dependencies` — so the plugin reuses the **host app's** copy of KratosJs, MikroORM and
React instead of bundling its own. A second React or `@mikro-orm/core` instance breaks at
runtime (duplicate React → "invalid hook call"; duplicate MikroORM → your entities aren't
found by the host's EntityManager).

`kratosjs plugin <name>` sets the **base** peers (React ones included unless
`--no-client`); add the rest based on what your plugin actually uses:

| If your plugin…                                 | Add these `peerDependencies`                         |
| ----------------------------------------------- | ---------------------------------------------------- |
| Does anything (every plugin)                    | `@maxal_studio/kratosjs`                             |
| Defines MikroORM **entities** / queries the EM  | `@mikro-orm/core`                                    |
| Ships **migrations**                            | `@mikro-orm/migrations` _(mark optional, see below)_ |
| Ships **React** components (a `./client` entry) | `@maxal_studio/kratosjs-react`, `react`              |
| Uses **forms** in its client (custom fields)    | `react-hook-form`                                    |

Use caret ranges matching the host: `@mikro-orm/core: "^7.0.0"`, `react: "^19.0.0"`,
`react-hook-form: "^7.0.0"`. **Don't** list driver packages (`@mikro-orm/mysql`,
`@mikro-orm/mongodb`, …) — the host picks the driver and your entities only need
`@mikro-orm/core`.

**Server-only plugin that owns entities + migrations** (like `logging`, `cms`):

```json
{
	"peerDependencies": {
		"@maxal_studio/kratosjs": "^x.x.x",
		"@mikro-orm/core": "^7.0.0",
		"@mikro-orm/migrations": "^7.0.0"
	},
	"peerDependenciesMeta": {
		"@mikro-orm/migrations": { "optional": true }
	}
}
```

`@mikro-orm/migrations` is marked **optional** because migrations only run on SQL drivers
— a MongoDB host won't install it, and `optional: true` stops npm warning about the
missing peer.

**Plugin with a React client** (like `star-rating`, `profile`):

```json
{
	"peerDependencies": {
		"@maxal_studio/kratosjs": "^x.x.x",
		"@maxal_studio/kratosjs-react": "^x.x.x",
		"react": "^19.0.0",
		"react-hook-form": "^7.0.0"
	}
}
```

Drop `react-hook-form` if your client components don't render form fields. Put a copy of
each peer in `devDependencies` too, so the plugin compiles on its own.

## Driver-Agnostic Entities

If your plugin owns database tables, build entities with the `idProps(driver)` helper so they work on both SQL and MongoDB:

```typescript
// src/entities/Log.ts
import { EntitySchema, idProps, type DriverKind } from '@maxal_studio/kratosjs';

export function createLogEntity(driver: DriverKind) {
	return new EntitySchema({
		name: 'Log',
		properties: {
			...idProps(driver),
			resource: { type: 'string' },
			operation: { type: 'string' },
			timestamp: { type: 'Date', onCreate: () => new Date() },
		},
	});
}
```

```typescript
// src/LoggingPlugin.ts
register(panel: Panel): void {
  const driver = panel.getDriverKind(); // 'sql' | 'mongo'
  const Log = createLogEntity(driver);

  LoggerResource.entity = Log;
  panel.registerEntities([Log]);

  if (driver === 'sql') {
    panel.registerMigrations([Migration20250103000001CreateLogTable]);
  }
  // MongoDB: rely on `updateSchema: true` + idempotent seeding in boot()

  panel.registerResource(LoggerResource);
}
```

> **Relations between two factory entities.** Build the related entity first and pass
> it into the other factory, then reference it with `entity: () => category` — a plain
> string entity name (`entity: 'Category'`) does not resolve during metadata discovery
> for factory-built `EntitySchema`s. See `@maxal_studio/kratosjs-plugin-cms` (Post `m:1`
> Category).

**Finding rows by id.** `req.authUser.id` and route params are strings. Build the filter with
`primaryKeyWhere(em, entity, id)`: it reads the entity's primary key and converts the id only
when the key is numeric (bigint keys stay strings, UUIDs and MongoDB ObjectIds work as they
are). Never `Number(id)`: it turns a UUID into `NaN`.

```typescript
import { primaryKeyWhere } from '@maxal_studio/kratosjs';

const user = await em.findOne(User, primaryKeyWhere(em, User, req.authUser!.id));
```

**Passwords.** Use the core `hashPassword()` / `verifyPassword()` (bcryptjs, the same hashes
the panel's auth reads) instead of adding a bcrypt dependency.

See [Entities & Migrations](./migrations.md) for the full guide — writing SQL migrations, the `boot()` hook, MongoDB notes, and the CMS plugin example.

## Example 1: Simple Page Plugin

Let's create a plugin that adds a custom page:

```typescript
// src/plugins/analytics/AnalyticsPage.ts
import { Page, WidgetBlock } from '@maxal_studio/kratosjs';
import { UserResource } from '../../resources/UserResource';

export class AnalyticsPage extends Page {
	static slug = 'analytics';
	static label = 'Analytics';
	static icon = 'BarChart';
	static navigationSort = 5;

	static async blocks() {
		const userWidgets = UserResource.widgets();
		const blocks = [];

		if (userWidgets) {
			userWidgets.forEach((w: any) => {
				blocks.push(WidgetBlock.make(w).columns(6));
			});
		}

		return blocks;
	}
}
```

```typescript
// src/plugins/analytics/AnalyticsPlugin.ts
import { Plugin, Panel } from '@maxal_studio/kratosjs';
import { AnalyticsPage } from './AnalyticsPage';

export class AnalyticsPlugin extends Plugin {
	getName(): string {
		return 'analytics';
	}

	register(panel: Panel): void {
		panel.registerPage(AnalyticsPage);
	}
}
```

## Example 2: Plugin with Routes

Create a plugin that adds custom API endpoints:

```typescript
// src/plugins/notifications/notificationController.ts
import { KratosRequest, KratosReply } from '@maxal_studio/kratosjs';

export async function getNotifications(req: KratosRequest, reply: KratosReply) Promise<void> {
	try {
		const userId = req.authUser?.id;
		if (!userId) {
			reply.status(401).json({ error: 'Unauthorized' });
			return;
		}

		// Fetch notifications logic here
		const notifications = [];

		reply.json({
			data: notifications,
			count: notifications.length,
		});
	} catch (error: any) {
		reply.status(500).json({ error: error.message });
	}
}
```

```typescript
// src/plugins/notifications/NotificationsPlugin.ts
import { Plugin, Panel, adminRoute } from '@maxal_studio/kratosjs';
import { getNotifications } from './notificationController';

export class NotificationsPlugin extends Plugin {
	getName(): string {
		return 'notifications';
	}

	register(panel: Panel): void {
		// Register admin API routes. `adminRoute(panel)` prefixes the panel base path
		// and requires auth, so the admin client can call them. (`panel.registerRoute`
		// is the deprecated alias for `panel.route(m, p, adminRoute(panel), ...h)`.)
		panel.route('get', '/notifications', adminRoute(panel), getNotifications);
		panel.route(
			'post',
			'/notifications/mark-read',
			adminRoute(panel),
			async (req: KratosRequest, reply: KratosReply) => {
				// Mark notification as read
				reply.json({ success: true });
			},
		);
	}
}
```

## Example 3: Resource Plugin

Create a plugin that adds a new resource:

```typescript
// src/plugins/audit/AuditResource.ts
import { BaseResource, FormBuilder, TableBuilder, TextColumn, TextInput } from '@maxal_studio/kratosjs';
import { AuditLog } from '../../entities/AuditLog';

export class AuditResource extends BaseResource {
	static slug = 'audit-logs';
	static entity = AuditLog;
	static label = 'Audit Log';
	static pluralLabel = 'Audit Logs';
	static icon = 'FileText';
	static navigationGroup = 'System';

	static form() {
		return FormBuilder.make().schema([
			TextInput.make('action').label('Action').readOnly(),
			TextInput.make('userId').label('User ID').readOnly(),
			TextInput.make('timestamp').label('Timestamp').readOnly(),
		]);
	}

	static table() {
		return TableBuilder.make()
			.columns([
				TextColumn.make('action').label('Action').sortable(),
				TextColumn.make('userId').label('User ID').sortable(),
				TextColumn.make('timestamp').label('Timestamp').sortable().dateTime(),
			])
			.defaultSort('timestamp', 'desc');
	}
}
```

```typescript
// src/plugins/audit/AuditPlugin.ts
import { Plugin, Panel } from '@maxal_studio/kratosjs';
import { AuditResource } from './AuditResource';

export class AuditPlugin extends Plugin {
	getName(): string {
		return 'audit';
	}

	register(panel: Panel): void {
		panel.registerResource(AuditResource);
	}
}
```

## Example 4: Hooks Plugin

Create a plugin that adds hooks to existing resources:

```typescript
// src/plugins/activity-tracker/ActivityTrackerPlugin.ts
import { Plugin, Panel, ResourceClass, HookContext } from '@maxal_studio/kratosjs';
import { Activity } from '../../entities/Activity';

export class ActivityTrackerPlugin extends Plugin {
	getName(): string {
		return 'activity-tracker';
	}

	async register(panel: Panel): Promise<void> {
		// Get all registered resources
		const resources = panel.getResources();

		// Add activity tracking hooks to each resource
		for (const [slug, registered] of resources) {
			const ResourceClass = registered.resourceClass;

			panel.registerResourceHooks(ResourceClass, {
				afterCreate: [
					async (ctx: HookContext) => {
						await this.logActivity(ctx, 'create', ResourceClass.getSlug());
					},
				],
				afterUpdate: [
					async (ctx: HookContext) => {
						await this.logActivity(ctx, 'update', ResourceClass.getSlug());
					},
				],
				afterDelete: [
					async (ctx: HookContext) => {
						await this.logActivity(ctx, 'delete', ResourceClass.getSlug());
					},
				],
			});
		}
	}

	private async logActivity(ctx: HookContext, operation: string, resourceSlug: string): Promise<void> {
		try {
			const userId = ctx.user?.id;
			const recordId = ctx.output.records?.[0]?._id?.toString();

			await Activity.create({
				resource: resourceSlug,
				operation,
				recordId,
				userId,
				timestamp: new Date(),
			});
		} catch (error) {
			console.error('Error logging activity:', error);
		}
	}
}
```

## Example 5: Complete Plugin (Profile Plugin)

A trimmed version of `@maxal_studio/kratosjs-plugin-profile`. It shows the rules every plugin
route that touches users should follow: look the user up with its own key type, answer only
the fields the page needs, check the current password, and accept only media the same user
uploaded.

```typescript
// src/profileController.ts
import {
	KratosRequest,
	KratosReply,
	primaryKeyWhere,
	hashPassword,
	verifyPassword,
	verifyUploadReceipt,
} from '@maxal_studio/kratosjs';

const FIELDS = ['id', 'firstname', 'lastname', 'email', 'phone', 'profileMediaImage'] as const;

async function currentUser(req: KratosRequest) {
	const em = req.panel!.getEm();
	const User = em.getMetadata().get('User').class;
	// Numeric, bigint, UUID or ObjectId keys: primaryKeyWhere builds the right filter
	const user: any = await em.findOne(User, primaryKeyWhere(em, User, req.authUser!.id) as any);
	return { em, user };
}

/** Never send the whole row: it holds the password hash. */
function pick(user: any) {
	return Object.fromEntries(FIELDS.filter(f => user[f] !== undefined).map(f => [f, user[f]]));
}

export async function updateProfile(req: KratosRequest, reply: KratosReply): Promise<void> {
	const { em, user } = await currentUser(req);
	if (!user) return void reply.status(404).json({ error: 'User not found' });

	const { firstname, lastname, email, phone, profileMediaImage: image } = req.body as any;
	const data: Record<string, unknown> = { firstname, lastname, email, phone };

	if (image === null) {
		data.profileMediaImage = null;
	} else if (image && image.key !== user.profileMediaImage?.key) {
		// A new avatar must come with the receipt of this user's own upload (see below),
		// otherwise a client could point the profile at any file in the bucket.
		const ok = verifyUploadReceipt(req.panel!.getMediaSigner(), image.receipt, {
			userId: req.authUser!.id,
			bucket: image.bucket,
			key: image.key,
		});
		if (!ok) return void reply.status(400).json({ error: 'Upload the photo again' });
		data.profileMediaImage = await req.formatMediaKey!(image.key, image.bucket);
	}

	em.assign(user, data);
	await em.flush();
	reply.json({ success: true, data: pick(user) });
}

export async function changePassword(req: KratosRequest, reply: KratosReply): Promise<void> {
	const { currentPassword, newPassword } = req.body as any;
	const { em, user } = await currentUser(req);
	if (!user || !(await verifyPassword(currentPassword, user.password))) {
		return void reply.status(400).json({ error: 'Your current password is not correct' });
	}
	user.password = await hashPassword(newPassword);
	await em.flush();
	reply.json({ success: true });
}
```

Unexpected errors can be left to the panel: it logs them and answers a generic 500, so
messages from the database never reach the browser.

```typescript
// src/plugins/profile/ProfilePage.ts
import { Page, FormBlock, TabsBlock } from '@maxal_studio/kratosjs';
import { FormBuilder, TextInput } from '@maxal_studio/kratosjs';

export class ProfilePage extends Page {
	static slug = 'profile';
	static label = 'Profile';
	static icon = 'User';
	static navigationSort = 10;

	static async blocks() {
		const profileForm = FormBuilder.make().schema([
			TextInput.make('name').label('Name'),
			TextInput.make('surname').label('Surname'),
			TextInput.make('email').label('Email'),
		]);

		const passwordForm = FormBuilder.make().schema([
			TextInput.make('currentPassword').label('Current Password').type('password'),
			TextInput.make('newPassword').label('New Password').type('password'),
			TextInput.make('confirmPassword').label('Confirm Password').type('password'),
		]);

		return [
			TabsBlock.make([
				{
					label: 'Profile',
					icon: 'User',
					blocks: [
						FormBlock.make(profileForm).title('Edit Profile').submitUrl('/profile/update').columns(12),
					],
				},
				{
					label: 'Password',
					icon: 'Lock',
					blocks: [
						FormBlock.make(passwordForm)
							.title('Change Password')
							.submitUrl('/profile/change-password')
							.columns(12),
					],
				},
			]),
		];
	}
}
```

```typescript
// src/plugins/profile/ProfilePlugin.ts
import { Plugin, Panel, adminRoute } from '@maxal_studio/kratosjs';
import { ProfilePage } from './ProfilePage';
import { updateProfile, changePassword } from './profileController';

export class ProfilePlugin extends Plugin {
	getName(): string {
		return 'profile';
	}

	register(panel: Panel): void {
		// Register page
		panel.registerPage(ProfilePage);

		// Register admin API routes (base-path-prefixed + auth via adminRoute).
		panel.route('post', '/profile/update', adminRoute(panel), updateProfile);
		panel.route('post', '/profile/change-password', adminRoute(panel), changePassword);
	}
}
```

## Using Media Helpers in Plugins

Routes registered with `adminRoute(panel)` get the request's media helpers. Store files with
`req.uploadMedia()`, which runs the same pipeline as the admin upload routes: the media
lifecycle hooks, the upload access check, key containment and a random file name.

```typescript
import { Panel, KratosRequest, KratosReply, adminRoute } from '@maxal_studio/kratosjs';

register(panel: Panel): void {
	panel.route(
		'post',
		'/avatar',
		adminRoute(panel),
		{ bodyLimit: '8mb' }, // base64 JSON is ~4/3 of the file; the default limit is 1mb
		async (req: KratosRequest, reply: KratosReply) => {
			const { file, contentType } = req.body as { file: string; contentType: string };
			if (!['image/png', 'image/jpeg', 'image/webp'].includes(contentType)) {
				return void reply.status(400).json({ error: 'Images only' });
			}
			// Our own file name: never trust the browser's
			const stored = await req.uploadMedia!(Buffer.from(file, 'base64'), {
				path: 'avatars',
				filename: `avatar.${contentType.split('/')[1]}`,
				contentType,
				resourceSlug: 'profile', // what the upload access check sees
				fieldName: 'avatar',
			});
			reply.json(stored); // { key, url, bucket, receipt }
		},
	);
}
```

The answer's `receipt` is signed for this user, bucket and key. When a later request saves the
key on a record, check it with `verifyUploadReceipt(panel.getMediaSigner(), receipt, { userId,
bucket, key })` (see Example 5). A key taken from the request body without a receipt can name
any file in the bucket. `req.formatMediaKey(key, bucket?)` builds the stored media value and
`req.resolveMediaUrl(value)` turns a stored value into a URL. See
[Uploading from your own routes](/media/overview#uploading-from-your-own-routes).

## Keys for your own data

A plugin that encrypts or signs its own data takes a key from `panel.deriveKey(purpose)`: 32
bytes derived from the app secret (`panel.auth({ secret })`), the same on every start and
different for every purpose (the 2FA plugin encrypts TOTP secrets with
`deriveKey('2fa-secrets')`). It throws without `panel.auth({ secret })`. The derivation is the
same as in 4.x, so an app that keeps its secret keeps its keys.

When the app rotates its secret (`secret: [current, previous]`), `deriveKey` uses the current
one and `panel.deriveKeys(purpose)` returns the current key, then each previous one: try them
in order to read data written before the rotation, and write with the first. Let app owners
pass their own key as a plugin option when the data must outlive the secret.

```ts
const key = panel.deriveKey('my-plugin-tokens'); // Buffer(32), e.g. for AES-256-GCM
const readKeys = panel.deriveKeys('my-plugin-tokens'); // [current, ...previous]
```

## Auth events and sessions

Read who signed in from the auth API, not from cookies or tokens. `panel.auth()` (no argument)
returns it once the app has called `panel.auth({ ... })`:

```ts
register(panel: Panel): void {
	if (!panel.hasAuth()) return; // a panel without sign-in

	// Ids only: never a password, a code, a token or a session id
	panel.auth().on('signed_in', ({ guard, userId, method, ip }) => console.log('signed in', { guard, userId, method, ip }));
	panel.auth().on('sign_in_failed', ({ reason, step, userId }) => console.log('sign-in failed', { reason, step, userId }));
}

// After a password change: end every other session and token of the user
await panel.auth().revokeSessions({ id: req.authUser!.id });
```

The events are `signed_in`, `sign_in_failed`, `signed_out`, `challenge_passed`,
`challenge_failed`, `session_revoked`, `token_created` and `token_revoked`. Listeners are
awaited in order; one that throws is logged and never fails the request. `revokeSessions`
also ends the current browser's session; call `panel.auth().rotateSession(req, reply)`
instead when only the current session needs a new id (it returns the new CSRF token). To add a
step to sign-in (two-factor), see [Auth Challenge Plugins](./auth-plugins.md).

### Asking for a recent confirmation

A route that changes how the user signs in (a password, a second factor, a token, a role's
powers) should need a recent sign-in or confirmation, not just a session. Name the operation
and let core decide: `assertFreshAuth(req, name)` throws `403 fresh_auth_required` (the admin
panel then shows its confirm dialog and sends the request again), and the app tunes each name
in `auth({ freshAuth: { require: { [name]: false | true | { within, methods } } } })`.

```ts
import { requireFreshAuth } from '@maxal_studio/kratosjs';

// As a route step
panel.route(
	'post',
	'/my-plugin/rotate-key',
	adminRoute(panel),
	requireFreshAuth(panel, 'my-plugin.rotate-key'),
	handler,
);

// Inside a handler, before anything is used up (a one-time code, say)
await panel.auth().assertFreshAuth(req, '2fa.disable');
```

Core's list names `tokens.create`, `identities.link`, `identities.unlink`, `password.change`,
`email.change`, `2fa.setup`, `2fa.disable`, `2fa.regenerate`, `2fa.reset` and
`permissions.save`; other names are allowed. A plugin with its own second factor registers a
confirm method (`panel.registerConfirmMethod`, see [Auth Challenge Plugins](./auth-plugins.md#confirming-with-the-factor-step-up)).
Count wrong answers on core's budget, one per user per factor:
`panel.auth().factors.blocked / failed / succeeded(method, userSource, userId)`.

### Your own auth events

Emit through core's emitter so the logging plugin and the app see them, with ids only:

```ts
declare module '@maxal_studio/kratosjs' {
	interface AuthEventMap {
		my_plugin_key_rotated: { userSource: string; userId: string; actorId?: string; ip?: string };
	}
}

await panel.auth().events.emit('my_plugin_key_rotated', { userSource: 'default', userId, actorId, ip: req.ip });
```

The logging plugin logs the names in its `authEvents` option (core's events and the 2FA
plugin's by default); add yours there.

## Async Plugin Registration

Plugins can perform async operations during registration:

```typescript
async register(panel: Panel): Promise<void> {
  // Perform async setup
  await initializePlugin();

  // Register resources, pages, etc.
  panel.registerResource(MyResource);
}
```

## Custom Validation Rules

Plugins can add their own validation rules. A rule is defined once as a plain
`RuleDefinition` object and registered on both sides, so it validates
identically in the browser and on the server.

**1. Author the rule once** in a shared module:

```typescript
// src/rules.ts
import type { RuleDefinition } from '@maxal_studio/kratosjs';

export const phoneRule: RuleDefinition = {
	name: 'phone',
	appliesTo: ['string'],
	validate: ({ value }) => /^\+?[0-9 ]{7,}$/.test(String(value)),
	message: ({ label, field }) => `${label || field} must be a valid phone number`,
};
```

`validate` returns `true` (valid), `false` (use the default `message`), or a
`string` (a custom message). `appliesTo` scopes which value kinds the rule runs
against (`'string' | 'number' | 'boolean' | 'array' | 'any'`); omit it for any.
A `:param` suffix (e.g. `phone:US`) arrives as `ctx.param`.

**2. Register it on the server** from the plugin's `register()`:

```typescript
register(panel: Panel): void {
	panel.registerValidationRule('phone', phoneRule);
}
```

**3. Register it on the client** by adding it to the plugin's client manifest:

```typescript
// src/client/index.ts
import { definePluginClient } from '@maxal_studio/kratosjs-react/plugin';
import { phoneRule } from '../rules';

export default definePluginClient({
	name: 'my-plugin',
	rules: { phone: phoneRule },
});
```

**4. (Optional) Make it type-safe** so `phone` autocompletes in `.rules([...])`
and typos are caught. Augment the rule registry in your plugin's type
declarations:

```typescript
declare module '@maxal_studio/kratosjs' {
	interface KratosValidationRules {
		phone: true;
	}
}
```

Consumers then use it like any built-in rule:

```typescript
TextInput.make('mobile').rules(['required', 'phone']);
```

> The shared engine is the same one the core rules run through, so a custom rule
> registered on the server is enforced even if a client bypasses the UI.

## Best Practices

1. **Keep plugins focused** - Each plugin should have a single, clear purpose
2. **Use descriptive names** - Plugin names should clearly indicate their functionality
3. **Organize files** - Keep related files together in the plugin directory
4. **Handle errors gracefully** - Wrap operations in try-catch blocks
5. **Document your plugin** - Add comments explaining what the plugin does
6. **Export from index.ts** - Make imports cleaner by exporting from an index file

## Custom Components

Plugins can also ship custom React components (fields, columns, widgets, and blocks) through their `./client` entry. The app statically imports the plugin's client manifest and bundles the components in its admin build — working identically in development and production.

See the [Custom Components Guide](./custom-components.md) for detailed instructions.

## Next Steps

- Learn about [Custom Components](./custom-components.md) in plugins
- Review the [Plugin Overview](./overview.md) for architecture and usage patterns
- Learn about [Resources](../resources/overview.md) and [Pages](../pages/overview.md) to build more powerful plugins
