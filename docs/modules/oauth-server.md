# Module: OAuth server (`src/auth/oauthServer/`)

## Purpose

An OAuth 2.0 authorization server for the owner's own native apps (since 5.4): authorization code with PKCE, rotating
refresh tokens, revocation, metadata, a consent page and the list of connected apps. On with
`auth({ oauthServer: oauthServer({ ... }) })`; without it there are no routes and no table. User page:
`docs/authentication/oauth-server.md`. Design: `docs/plans/2026-12-28-3-oauth-server-plan.md`. Standards: RFC 6749, 7636,
7009, 8252, 8414, 9207, 9700. Not included: OpenID Connect, client secrets, registration, third-party apps.

## Files

- `options.ts`: `oauthServer()`, `resolveOAuthServer(definition, guards, production)`: every check that needs no database.
- `redirectUri.ts`: which addresses can be registered, the exact comparison (any port on loopback), the answer's address,
  the CSP `form-action` source.
- `OAuthServer.ts`: grants without HTTP: `approve`, `exchange`, `refresh`, `authenticate`, `revokeToken`, `end`, `revoke`,
  `endForUser`, `list`.
- `routes.ts`: `/oauth/authorize`, `/oauth/token`, `/oauth/revoke`, the metadata; `connectedAppsRoutes` under `/auth`.
- `consentPage.ts`: the built-in pages (no views needed) and their headers.
- `store.ts` (contract), `mikroOrmStore.ts`, `memoryStore.ts`, `schema.ts` (table, entities, migrations), `contract.ts`
  (`runOAuthServerStoreContract`).
- Wiring: `AuthService` (tokens of the reserved guard, `revokeSessions`, `forgetUser`, `oauth.grants`), `Panel`
  (`oauthServerStore`, `checkOAuthServer`, pruning), `src/http/pipeline.ts` (root routes **before** the panel's own: with
  an empty base path `/:resource/:id` would match them), `src/http/bodies.ts` (`repeatedFormKeys`).

## One row per grant

`kratos_oauth_grants` holds a whole approval: client, user, scopes, the code's hash, the refresh token's number and seed,
the live access tokens' hashes. Exchange and refresh are **one** conditional update (`advance(id, version, patch)`),
ending is one delete, on every database and without a transaction, so several servers can't disagree and a grant ended at
the same moment gives out nothing.

| Value         | Form                             | In the row                            |
| ------------- | -------------------------------- | ------------------------------------- |
| code          | `<grant id>.<43 random>`         | keyed hash; 60 seconds                |
| access token  | `<guard prefix>_<grant id>_<40>` | keyed hash, expiry, scopes; 5 at most |
| refresh token | `kjr_<grant id>.<number>.<mac>`  | the current number and a random seed  |

A refresh token is the MAC of grant id, number and the row's seed: the database alone can't make one, nor the secret
alone. A genuine token with an old number proves that it was used before, so old ones needn't be kept. Within
`refreshGrace` the last one gets the **same** current refresh token again and a new access token: an app that lost the
answer, or refreshed twice at once, stays signed in. The previous access token isn't deleted; it expires.

A wrong attempt (client, address, verifier) spends the code. A second use within 10 minutes ends the grant, so two
parallel exchanges of one code can end it: an app sends it once. Grants whose code was never exchanged aren't listed.

## Request rules

- `client_id` or `redirect_uri` wrong, missing or repeated: a 400 page, never a redirect. Everything else goes to the
  client, but only once the user is signed in recently (RFC 9700 §4.11.2: no open redirector).
- The query is parsed from `req.url` and repeated form keys come from `parseFormBody`: adapters differ in what they do
  with repeated names.
- The form carries the request again and the POST checks all of it again; nothing is stored between the two. It takes
  this site's own `Origin` only (not trusted CORS origins) and the session's CSRF token.
- "Sign in again" is a button that ends the session: a login page may send a signed-in user straight back, which would
  loop. A session **created** within the time counts as recent whatever `freshAuth.signInCounts` says.
- After the insert of a grant the approving session is looked up again: "sign out everywhere" ends sessions first, then
  grants.
- The token and revoke endpoints read no cookies and need no CSRF token; form bodies only. Failures are counted per IP in the auth store's
  counters; over the limit only failures get 429, so nobody can block the valid requests of a shared address.
- The pages send `Referrer-Policy: same-origin`; `no-referrer` would make the browser send `Origin: null` with the form.

## The reserved guard

Tokens of the guard named in `issue` are found in grants only: `tokens.create()` refuses it, a row of it in
`kratos_access_tokens` doesn't work, and it is not "the only token guard" that `tokens.create()` falls back to. Its
tokens carry `req.auth.token.clientId`; `token.id` is the grant's id, so `tokens.revoke(id)` ends the grant.

`tokens.create({ req })` refuses a request of a connected app: a personal token would outlive the grant.

## Gotchas

- Everything that decides whether a grant, session or token is alive is read from the primary database
  (`FROM_PRIMARY` in both MikroORM stores); a lagging read replica would keep ended ones alive.
- User ids come from the session's row (`userIdOf`), not from `req.auth.user`, which the app's serializer shapes.
- The grace period can hide a thief who refreshes within 30 seconds after the app, each time: accepted, as in other
  servers with a grace period; `refreshGrace: 0` closes it.
- A client id that comes back into the configuration brings its unexpired grants back.

- `revokeOtherSessions()`, `logout({ everywhere })` and `revokeSessions(user, { tokens: false })` keep connected apps, as
  they keep personal tokens.
- A client removed from the configuration: its tokens are refused and hidden; the rows go when they expire.
- The issuer is an origin. A site behind a stripped path prefix isn't supported.
- An app with its own `AuthStore` and no ORM passes `store`, or the start is refused.

## Tests

- `test/oauthServer/flow.test.ts`: requests, consent, code, token endpoint, refresh.
- `test/oauthServer/ending.test.ts`: connected apps, every way of ending access, limits, secret rotation, the reserved
  guard.
- `test/oauthServer/config.test.ts`, `redirectUri.test.ts`.
- `test/oauthServer/consentView.test.ts`: your own page. `replica.test.ts`: reads go to the primary database.
- `test/oauthServer/store.test.ts`: the store contract in memory, on SQLite and MongoDB, and with `TEST_POSTGRES_URL` /
  `TEST_MYSQL_URL` there too.
- `src/http/testing/authContract.ts`: the flow on every HTTP adapter.
