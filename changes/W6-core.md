### Action needed

- **An export must name its export action** (5.0, wave 6): `POST /:slug/export` without `action` answers `400 export_action_required` when the table has a header or bulk action that `exportsTo()` that format, so the action's `visible`/`disabled` conditions and `requireFreshAuth()` can no longer be skipped by leaving the name out. The admin client always sends it; a custom client sends `{ action: '<name>' }`. A table without export actions still exports as plain `'export'`. (Gamnoid #8, #12)
- **`table().exportable(false)` is refused by core for every exporter** with `403 export_disabled` (the code the CSV plugin uses), not only by the CSV plugin. (Gamnoid #12)
- **Row and bulk actions need records**: `POST /:slug/actions` for a row or bulk action without `recordIds` (or with `[]`) answers `400 records_required`; before, the action's per-record conditions ran once without a record and could pass. Header actions run without records as before. (Gamnoid #7)
- **Page widget blocks follow the access of their resource**: a `WidgetBlock` whose widget belongs to a resource the user can't read (`checkOperationAccess`), or that the resource's `tableSchemaFilter` hides from the user (the permissions plugin's widget grants), is left out of the page answer, tabs included. Widget render functions are still not scoped by `scope` hooks: filter per user or tenant inside them. (Gamnoid #41)
- **A `ConfirmMethod` whose `verify` throws counts as a failed attempt** (it spends the factor's budget; an `HttpError` keeps its answer, anything else answers `401 verification_failed` and is logged). A sign-in challenge of a confirm method's factor that throws spends the budget too. Return `false` for a wrong answer. (Gamnoid #38)

### Added

- `oauth.google()` is a step-up confirm method for users with a Google identity: `POST /auth/confirm/start { method: 'google', redirect }` answers `{ status: 'redirect', url }` (Google with `prompt=login&max_age=0`, bound to the session that started it); the callback checks the account is the user's own (`confirm_identity_mismatch`) and that the ID token's `auth_time` is after the start (`reauthentication_required`), both counted in the factor budget, then gives the session that started it a new id (as `POST /auth/confirm` does: the callback sets the new session cookie, the old id stays unconfirmed for its grace period) and comes back with `?kratos_auth=confirmed`. `POST /auth/confirm` refuses it with `400 confirm_use_start`. GitHub has no re-login parameter and is not a confirm method: GitHub-only users need `emailCode()`. The admin's confirm dialog shows such a method as a "Sign in with Google" button. (Gamnoid #8, #3, #16)
- `ConfirmMethod.label` and `ConfirmMethod.redirect`, `ConfirmMethodContext.reply`; `GET /auth/confirm` and `fresh_auth_required` list `label` and `redirect: true`; `AuthApiClient.startRedirectConfirm(method, redirect)` in the React client. (Gamnoid #8)
- A production `start()` warns for each OAuth method without `redirectUri` (its callback URL is otherwise built from the request's `Host` header); the docs now say to set it in production. (Gamnoid #3)
- `"engines": { "node": ">=22.17.0" }` in every published package (MikroORM 7's own floor); a test checks each range is a `>=` floor that Node 24.11.0 and the running Node satisfy.

### Fixed

- Global search built the record title and featured image from the full row, so `recordTitleAttribute` (or a title function) could show a column the user's table hides; hidden columns are left out first. (Gamnoid #30)
- Google ID-token checks fetched the JWKS twice when the cache had expired and the token's `kid` was unknown; one fetch per call now. (Gamnoid #16)
- Password sign-in with an unknown email spent no factor budget, so with `loginAttempts.perIdentifier` above `factorAttempts.max` an account answered `429` sooner than an unknown address, telling them apart; unknown addresses spend a budget of their own. (Gamnoid #38)
- Stale comments and module docs said the permissions plugin adds `role` through `extendUser`; it wraps the user source's `serialize`. (Gamnoid #29)
- Docs: `migration:create --initial` fails once the app has booted (KratosJs's own migration is recorded); the database guide and the skill give the order that works. (G1a review)
