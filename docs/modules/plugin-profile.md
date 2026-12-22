# plugin-profile — `@maxal_studio/kratosjs-plugin-profile`

Repo: `/Users/dajanvulaj/Sites/kratosjs-plugin-profile` (its own git repo, a sibling of this one). Version 5.0.0 (branch `v5`). All paths below are relative to that repo unless they start with `src/` of core (`nodejs-kratosjs/src/...`).

## Purpose

A **Profile** page where the signed-in user edits their own details (name, email, phone, avatar), changes their password, sees where they are signed in, revokes their personal access tokens and links or unlinks OAuth sign-in accounts. Built on core's public surface only: a page with one custom block, seven authenticated JSON routes (`adminRoute`), and core's auth service (`panel.auth()`: factor budget, fresh auth, `rotateSession`, the store's sessions, `tokens`). Works on MongoDB and SQL, numeric or string (UUID) user ids. It adds no entity and no migration: it reads and writes the host app's user entity.

## Location & layout

| Path                                                                            | Role                                                                                                              |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `src/index.ts`                                                                  | Server barrel: `ProfilePlugin`, `ProfilePage`, `ProfileEditorBlock`, type `ProfilePluginOptions`                  |
| `src/ProfilePlugin.ts`                                                          | The plugin: config, translations, page, block, routes (`register()` `:36-95`)                                     |
| `src/profileController.ts`                                                      | Every route handler, the password check, the sessions helpers, avatar receipts                                    |
| `src/config.ts`                                                                 | `ProfilePluginOptions { userEntity? }`; module-level `setProfileConfig`/`getProfileConfig` (`userEntity`, driver) |
| `src/ProfilePage.ts`                                                            | Page `profile` (icon `User`, `navigationSort` 10, group `t('profile:navGroup')`), one 12-column block             |
| `src/ProfileEditorBlock.ts`                                                     | Custom block type `profile-editor`                                                                                |
| `src/client/index.ts`                                                           | `definePluginClient({ name: 'profile', blocks: { 'profile-editor': ProfileEditorBlock } })`                       |
| `src/client/ProfileEditorBlock.tsx`                                             | Details and password tabs                                                                                         |
| `src/client/SecuritySessions.tsx`                                               | Security tab: sessions, tokens, linked accounts (core's `/auth/identities` routes)                                |
| `src/client/AvatarUpload.tsx`                                                   | Avatar picker, posts to `POST /profile/avatar`                                                                    |
| `src/lang/en.ts`, `src/lang/sq.ts`                                              | Translations, namespace `profile`                                                                                 |
| `test/panel.ts`                                                                 | A real core `Panel` (SQLite memory users, `MemoryAuthStore`, session + token guards) with the plugin              |
| `test/sessions.test.ts`, `test/review.test.ts`, `src/profileController.test.ts` | Real-panel session/token tests; handler unit tests                                                                |

`package.json` declares `"kratosjs": { "client": "@maxal_studio/kratosjs-plugin-profile/client" }`, so `virtual:kratos-client` bundles the client.

## Public API (`src/index.ts`)

- `new ProfilePlugin({ userEntity = 'User' })` — the only option. `register()` stores `{ userEntity, driver: panel.getDriverKind() }` in module state (two panels share it).
- `ProfilePage`, `ProfileEditorBlock` (for apps that place the block themselves).

## User entity contract

Needs `firstname`, `email`, `password` (the bcrypt hash); optional `lastname`, `phone`, `profileMediaImage` (a media field). Only `firstname`, `lastname`, `email`, `phone`, `profileMediaImage` are read or written (`PROFILE_FIELDS` `:28`, `EDITABLE_FIELDS` `:39`): the hash, a role or anything else never reaches the browser. Text fields: string or `null`, ≤ 255 chars (`400 invalid_field`). Email: trimmed, lowercased, `EMAIL_PATTERN` (`400 email_invalid`), unique ignoring case (`409 email_taken`; `findEmailOwners` `:222` matches older rows saved with their case).

## Routes (all `adminRoute(panel)`, JSON only; `src/ProfilePlugin.ts:59-94`)

| Route                                  | Handler (`src/profileController.ts`) | Behaviour                                                                                                                                                                                                                                                                                                  |
| -------------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /profile`                         | `viewProfile` `:265`                 | The editable fields; `profileMediaImage` as `{ key, bucket, url }`                                                                                                                                                                                                                                         |
| `POST /profile/update`                 | `updateProfile` `:336`               | Saves the fields; a new email needs `currentPassword` (`400 email_needs_password`), or fresh auth `email.change` for a user without a password; a new avatar needs the plugin's receipt                                                                                                                    |
| `POST /profile/change-password`        | `changePassword` `:434`              | `newPassword` = `confirmPassword` (8–72 bytes), and `currentPassword` or fresh auth `password.change`; then `rotateSession`, ends the other sessions, revokes every token; `data: { sessionsEnded, tokensRevoked, signedOut }`                                                                             |
| `POST /profile/avatar`                 | `uploadAvatar` `:285`                | `{ file: base64, contentType }`, PNG/JPEG/WebP/GIF ≤ 5 MB (magic bytes checked, SVG refused), `bodyLimit: '8mb'`; `req.uploadMedia()` under `avatars/` (`resourceSlug: 'profile'`, `fieldName: 'profileMediaImage'`); answers `{ key, bucket, url, receipt }` (HMAC receipt for user + bucket + key, 24 h) |
| `GET /profile/sessions`                | `listSessions` `:506`                | `{ sessions, tokens }`: active, not rotated sessions of every guard of the user source (no ids; this one `current`), and the user's tokens                                                                                                                                                                 |
| `POST /profile/sessions/revoke-others` | `revokeOtherSessions` `:539`         | Ends the other sessions: `{ sessions, signedOut }`                                                                                                                                                                                                                                                         |
| `POST /profile/tokens/:id/revoke`      | `revokeToken` `:553`                 | `tokens.revoke(id, { users, id })`; `404 token_not_found` for another user's token                                                                                                                                                                                                                         |

Error codes (`fail()` `:20`, `{ success: false, message, code }`): `unauthorized` 401, `user_not_found` 404, `all_fields_required`, `password_mismatch`, `password_too_short`, `password_too_long`, `current_password_invalid`, `email_invalid`, `email_needs_password`, `invalid_field`, `image_required`, `invalid_image` 400, `email_taken` 409, `image_too_large` 413, `too_many_attempts` 429 (with `Retry-After`), `token_not_found` 404; core's `fresh_auth_required` 403 (sent through `sendError`).

## Auth integration

- **Current password** (`checkCurrentPassword` `:67`): core's per-user `password` factor budget, `factor:password:<source>:<id>` (`panel.auth().factors`, shared with sign-in and `POST /auth/confirm`): `blocked` → `verifyPassword` → `failed` / `succeeded`. **Not atomic** (W7 core): parallel wrong guesses can each be checked; core 5.0 adds `factors.reserve()` (one atomic increment before the check) — the plugin should switch to `reserve` + `succeeded` (no `failed`).
- **Fresh auth** (`checkFresh` `:97`): `assertFreshAuth(req, 'password.change' | 'email.change')`, both in core's `DEFAULT_FRESH_AUTH_ACTIONS`.
- **Other sessions** (`sessionRows` `:111`, `endOtherSessions` `:131`): this session is found by matching `createdAt` and guard (core never exposes the id); two sign-ins in one millisecond can't be told apart, then every session ends (`signedOut: true`). Then `store.sessions.deleteForUser(source, id, { exceptIdHash })`, `auth.clearCache()`, a `session_revoked` event. Core 5.0 adds `panel.auth().revokeOtherSessions(req, { tokens? })` (by the request's own session id hash): the plugin should switch to it (then `signedOut` is never needed).
- **Tokens**: `auth.tokens.list({ users, id })` / `tokens.revoke(id)` one by one after a password change.
- The user source is `req.auth.userSource` (`userSourceOf` `:58`).

## Gotchas

- Module-level config: two panels in one process share `userEntity`/driver.
- The avatar receipt is the plugin's own (not core's upload receipt): core's media delete routes don't accept it, and a file stored through core's `/media/upload` is refused by `POST /profile/update`.
- Upload access hooks (`registerMediaUploadAccessCheckHook`) see `resourceSlug: 'profile'`, `fieldName: 'profileMediaImage'`: an app that restricts uploads must allow that pair.
- `listSessions` marks `current` by `createdAt` too (no core helper for "is this the request's session").
- The client uses Tailwind classes `min-h-[320px]` and `max-w-3xl` (`src/client/ProfileEditorBlock.tsx:228,240`) that core's prebuilt `styles.css` does not contain (the panel never scans plugin code; see the `.k-*` contract in `docs/modules/pkg-react.md`).

## Dependency on core

Peers: `@maxal_studio/kratosjs ^5.0.0`, `@maxal_studio/kratosjs-react ^5.0.0`, `react ^19`. No runtime dependencies. Dev: `@mikro-orm/sqlite 7.2.16`, `vitest ^4`.
Core server imports: `Plugin, Panel, KratosRequest, KratosReply, adminRoute, Page, t, primaryKeyWhere, HttpError, sendError, hashPassword, verifyPassword, MediaSigner, AuthService, StoredSession, DriverKind`. Panel methods: `registerTranslations, registerPage, registerCustomBlock, route, getDriverKind, getAuthService` (`factors`, `assertFreshAuth`, `rotateSession`, `getStore().sessions`, `tokens`, `clearCache`, `events`, `getGuard`, `getPanelGuard`).
Tests run against the **installed** core (`node_modules/@maxal_studio/kratosjs`, `/testing` subpath for `InMemoryHttpAdapter`, `MemoryAuthStore`, `createTestClient`): install core's packed tarballs with `npm install --no-save <core.tgz> <react.tgz>`.

## Build / test

```sh
cd /Users/dajanvulaj/Sites/kratosjs-plugin-profile
npm run build                          # rm -rf dist && tsc server + client
npm test                               # vitest run
npx vitest run test/sessions.test.ts   # real panel: password change ends sessions and tokens, Security tab routes
npx vitest run test/review.test.ts     # cacheMs, sessions that can't be told apart
npx vitest run src/profileController.test.ts
```
