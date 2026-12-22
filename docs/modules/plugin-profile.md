# plugin-profile — `@maxal_studio/kratosjs-plugin-profile`

Repo: `/Users/dajanvulaj/Sites/kratosjs-plugin-profile` (its own git repo, a sibling of this one). Version 5.0.0 (branch `v5`). All paths below are relative to that repo unless they start with `src/` of core (`nodejs-kratosjs/src/...`).

## Purpose

A **Profile** page where the signed-in user edits their own details (name, email, phone, avatar), changes their password, sees where they are signed in, revokes their personal access tokens and links or unlinks OAuth sign-in accounts. Built on core's public surface only: a page with one custom block, seven authenticated JSON routes (`adminRoute`), and core's auth service (`panel.auth()`: factor budget, fresh auth, `rotateSession`, `revokeOtherSessions`, the store's sessions for the list, `tokens`). Works on MongoDB and SQL, numeric or string (UUID) user ids. It adds no entity and no migration: it reads and writes the host app's user entity.

## Location & layout

| Path                                                                                                                               | Role                                                                                                                                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/index.ts`                                                                                                                     | Server barrel: `ProfilePlugin`, `ProfilePage`, `ProfileEditorBlock`, type `ProfilePluginOptions`                                                                                                                                |
| `src/ProfilePlugin.ts`                                                                                                             | The plugin: config, translations, page, block, routes (`register()` `:36-95`)                                                                                                                                                   |
| `src/profileController.ts`                                                                                                         | Every route handler, the password check, the sessions helpers, avatar receipts                                                                                                                                                  |
| `src/config.ts`                                                                                                                    | `ProfilePluginOptions { userEntity? }`; module-level `setProfileConfig`/`getProfileConfig` (`userEntity`, driver)                                                                                                               |
| `src/ProfilePage.ts`                                                                                                               | Page `profile` (icon `User`, `navigationSort` 10, group `t('profile:navGroup')`), one 12-column block                                                                                                                           |
| `src/ProfileEditorBlock.ts`                                                                                                        | Custom block type `profile-editor`                                                                                                                                                                                              |
| `src/client/index.ts`                                                                                                              | `definePluginClient({ name: 'profile', blocks: { 'profile-editor': ProfileEditorBlock } })`                                                                                                                                     |
| `src/client/ProfileEditorBlock.tsx`                                                                                                | Details and password tabs                                                                                                                                                                                                       |
| `src/client/SecuritySessions.tsx`                                                                                                  | Security tab: sessions, tokens, linked accounts (core's `/auth/identities` routes)                                                                                                                                              |
| `src/client/AvatarUpload.tsx`                                                                                                      | Avatar picker, posts to `POST /profile/avatar`                                                                                                                                                                                  |
| `src/lang/en.ts`, `src/lang/sq.ts`                                                                                                 | Translations, namespace `profile`                                                                                                                                                                                               |
| `test/panel.ts`                                                                                                                    | A real core `Panel` (SQLite memory users, `MemoryAuthStore`, session + token guards) with the plugin                                                                                                                            |
| `test/sessions.test.ts`, `test/review.test.ts`, `test/followUps.test.ts`, `test/e3Review.test.ts`, `src/profileController.test.ts` | Real-panel session/token tests (`followUps`: parallel wrong passwords, a session renewed mid-request; `e3Review`: tokens and the new password on fail-closed, a lost rotation race, 409 on sign-out-others); handler unit tests |
| `src/client/styles.test.ts`                                                                                                        | Every client `className` utility (also inside `cn(...)`) must exist in `@maxal_studio/kratosjs-react/styles.css` (E3)                                                                                                           |

`package.json` declares `"kratosjs": { "client": "@maxal_studio/kratosjs-plugin-profile/client" }`, so `virtual:kratos-client` bundles the client.

## Public API (`src/index.ts`)

- `new ProfilePlugin({ userEntity = 'User' })` — the only option. `register()` stores `{ userEntity, driver: panel.getDriverKind() }` in module state (two panels share it).
- `ProfilePage`, `ProfileEditorBlock` (for apps that place the block themselves).

## User entity contract

Needs `firstname`, `email`, `password` (the bcrypt hash); optional `lastname`, `phone`, `profileMediaImage` (a media field). Only `firstname`, `lastname`, `email`, `phone`, `profileMediaImage` are read or written (`PROFILE_FIELDS` `:28`, `EDITABLE_FIELDS` `:39`): the hash, a role or anything else never reaches the browser. Text fields: string or `null`, ≤ 255 chars (`400 invalid_field`). Email: trimmed, lowercased, `EMAIL_PATTERN` (`400 email_invalid`), unique ignoring case (`409 email_taken`; `findEmailOwners` `:222` matches older rows saved with their case).

## Routes (all `adminRoute(panel)`, JSON only; `src/ProfilePlugin.ts:59-94`)

| Route                                  | Handler (`src/profileController.ts`) | Behaviour                                                                                                                                                                                                                                                                                                  |
| -------------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /profile`                         | `viewProfile` `:286`                 | The editable fields; `profileMediaImage` as `{ key, bucket, url }`                                                                                                                                                                                                                                         |
| `POST /profile/update`                 | `updateProfile` `:357`               | Saves the fields; a new email needs `currentPassword` (`400 email_needs_password`), or fresh auth `email.change` for a user without a password; a new avatar needs the plugin's receipt                                                                                                                    |
| `POST /profile/change-password`        | `changePassword` `:455`              | `newPassword` = `confirmPassword` (8–72 bytes), and `currentPassword` or fresh auth `password.change`; then `rotateSession`, `revokeOtherSessions(req, { tokens: true })`; `data: { sessionsEnded, tokensRevoked, signedOut }`                                                                             |
| `POST /profile/avatar`                 | `uploadAvatar` `:306`                | `{ file: base64, contentType }`, PNG/JPEG/WebP/GIF ≤ 5 MB (magic bytes checked, SVG refused), `bodyLimit: '8mb'`; `req.uploadMedia()` under `avatars/` (`resourceSlug: 'profile'`, `fieldName: 'profileMediaImage'`); answers `{ key, bucket, url, receipt }` (HMAC receipt for user + bucket + key, 24 h) |
| `GET /profile/sessions`                | `listSessions` `:529`                | `{ sessions, tokens }`: active, not rotated sessions of every guard of the user source (no ids; this one `current`), and the user's tokens                                                                                                                                                                 |
| `POST /profile/sessions/revoke-others` | `revokeOtherSessions` `:561`         | `revokeOtherSessions(req)` (tokens kept): `{ sessions, signedOut: false }`; core's 409 `session_rotated` is the answer                                                                                                                                                                                     |
| `POST /profile/tokens/:id/revoke`      | `revokeToken` `:584`                 | `tokens.revoke(id, { users, id })`; `404 token_not_found` for another user's token                                                                                                                                                                                                                         |

Error codes (`fail()` `:20`, `{ success: false, message, code }`): `unauthorized` 401, `user_not_found` 404, `all_fields_required`, `password_mismatch`, `password_too_short`, `password_too_long`, `current_password_invalid`, `email_invalid`, `email_needs_password`, `invalid_field`, `image_required`, `invalid_image` 400, `email_taken` 409, `image_too_large` 413, `too_many_attempts` 429 (with `Retry-After`), `token_not_found` 404; core's `fresh_auth_required` 403 (sent through `sendError`).

## Auth integration

- **Current password** (`checkCurrentPassword` `:67`): core's per-user `password` factor budget, `factor:password:<source>:<id>` (`panel.auth().factors`, shared with sign-in and `POST /auth/confirm`): `reserve` → `verifyPassword` → `succeeded` on the right password (a wrong one is already counted; no `release`: every reserved attempt is checked). One atomic count before the check, so of parallel wrong guesses at most `max` are checked (E3; before, `blocked` → `failed` let every parallel guess through; `test/followUps.test.ts`, with a slowed `verifyPassword`).
- **Fresh auth** (`checkFresh` `:98`): `assertFreshAuth(req, 'password.change' | 'email.change')`, both in core's `DEFAULT_FRESH_AUTH_ACTIONS`.
- **Other sessions** (`endOtherSessions` `:142`, E3): core's `revokeOtherSessions(req, { tokens })`, which keeps the session whose id hash the request presented (never matched by time; core drops the user's session cache entries, so `auth({ cacheMs })` needs no `clearCache()` from the plugin, and emits one `session_revoked { sessions, tokens }`). After `rotateSession` the request's handle is the new id, so the old id (in its 10 s grace) is counted in `sessionsEnded` too. A password change passes `tokens: true` (no `tokens.list`/`revoke` loop, so no per-token `token_revoked` events) and fails closed (`endEverySession` `:157`, `revokeSessions({ users, id })`, `signedOut: true`, no `csrfToken`; the client reloads; the new password is saved either way) in two cases: the presented id was renewed by another request a moment before (core's 409 `session_rotated`), or `rotateSession` answered null (another request renewed the id between the check and the rotation: core's in-memory handle is then the old id without `rotatedAt`, so `revokeOtherSessions` would end the successor and keep the old id alive in its grace while answering `signedOut: false`; E3 review, `test/e3Review.test.ts`). Neither can be caused from outside: it takes the user's own browser racing a request that rotates the session (`POST /auth/confirm`, `POST /auth/email-change/confirm`, an app's own `rotateSession`). "Sign out other sessions" keeps the tokens and answers the 409. Before E3 the plugin matched `createdAt`: two sign-ins in one millisecond ended every session, and a successor row made by a parallel rotation was kept as "this one".
- **Sessions list** (`sessionRows` `:118`): still marks `current` by `createdAt` + guard on a not-rotated row (core has no public "is this the request's session" for a listed row; `sessionHandleOf` is internal); two sign-ins in one millisecond mark neither.
- **Tokens**: `auth.tokens.list({ users, id })` for the list; `tokens.revoke(id, { users, id })` for one.
- The user source is `req.auth.userSource` (`userSourceOf` `:58`).

## Gotchas

- Module-level config: two panels in one process share `userEntity`/driver.
- The avatar receipt is the plugin's own (not core's upload receipt): core's media delete routes don't accept it, and a file stored through core's `/media/upload` is refused by `POST /profile/update`.
- Upload access hooks (`registerMediaUploadAccessCheckHook`) see `resourceSlug: 'profile'`, `fieldName: 'profileMediaImage'`: an app that restricts uploads must allow that pair.
- The panel never scans plugin code (see the `.k-*` contract in `docs/modules/pkg-react.md`): a Tailwind class core's own code does not use has no CSS. E3 found `max-w-3xl`, `min-h-[320px]` (`ProfileEditorBlock.tsx`) and `hover:text-danger` (`AvatarUpload.tsx`); the width and loading height are inline styles now, the remove link hovers `text-fg`. `src/client/styles.test.ts` keeps it that way.

## Dependency on core

Peers: `@maxal_studio/kratosjs ^5.0.0`, `@maxal_studio/kratosjs-react ^5.0.0`, `react ^19`. No runtime dependencies. Dev: `@mikro-orm/sqlite 7.2.16`, `vitest ^4`.
Core server imports: `Plugin, Panel, KratosRequest, KratosReply, adminRoute, Page, t, primaryKeyWhere, HttpError, sendError, hashPassword, verifyPassword, MediaSigner, AuthService, StoredSession, DriverKind`. Panel methods: `registerTranslations, registerPage, registerCustomBlock, route, getDriverKind, getAuthService` (`factors.reserve`/`succeeded`, `assertFreshAuth`, `rotateSession`, `revokeOtherSessions`, `revokeSessions`, `getStore().sessions.listForUser`, `tokens`, `getGuard`, `getPanelGuard`).
Tests run against the **installed** core (`node_modules/@maxal_studio/kratosjs`, `/testing` subpath for `InMemoryHttpAdapter`, `MemoryAuthStore`, `createTestClient`): install core's packed tarballs with `npm install --no-save <core.tgz> <react.tgz>`.

## Build / test

```sh
cd /Users/dajanvulaj/Sites/kratosjs-plugin-profile
npm run build                          # rm -rf dist && tsc server + client
npm test                               # vitest run
npx vitest run test/sessions.test.ts   # real panel: password change ends sessions and tokens, Security tab routes
npx vitest run test/review.test.ts     # cacheMs, two sign-ins in one millisecond
npx vitest run test/followUps.test.ts  # parallel wrong passwords (reserve), a session renewed mid-request (fail closed)
npx vitest run test/e3Review.test.ts   # fail closed: tokens end, new password saved, lost rotation race; 409 on sign-out-others
npx vitest run src/profileController.test.ts
```
