# Plan 3: OAuth 2.0 authorization server for an app's own native clients

Status: reviewed 2026-12-28; the section "After the review" below wins over the text above it. Core in 5.4.0 when ready, otherwise 5.5.0. An independent security review before release.

## Goal

A desktop or phone app signs its user in through the website: the system browser opens, the user signs in with whatever
the site offers (password, email code, Google, two-factor), approves, and the app gets tokens for the API. Standards:
RFC 6749, 7636 (PKCE), 8252 (native apps), 7009 (revocation), 8414 (metadata), 9207 (`iss`), 9700 (security BCP).

Not included: OpenID Connect, client secrets, dynamic registration, third-party apps, implicit/password/device grants.

## API

```ts
panel.auth({
	secret,
	users: { players: entityUsers({ entity: Player }) },
	guards: { web: sessionGuard({ users: 'players' }), app: tokenGuard({ users: 'players' }) },
	oauthServer: oauthServer({
		issuer: 'https://example.com', // an https origin (http://localhost in development)
		signInWith: 'web', // the session guard the user approves with
		issue: 'app', // the token guard the access tokens belong to
		scopes: { 'library:read': 'See your game library', 'library:write': 'Change your game library' },
		clients: [
			{
				id: 'launcher',
				name: 'Example Launcher',
				redirectUris: ['http://127.0.0.1/callback', 'com.example.launcher:/callback'],
				scopes: ['library:read', 'library:write'],
			},
		],
		accessTokenTtl: '1h',
		refreshTokenTtl: '30d', // unused that long: signed out
		grantTtl: '180d', // at most
		consentView: 'OAuthConsent', // or (req, reply, ctx) => …
	}),
});
panel.route('get', '/api/library', { guard: 'app', abilities: ['library:read'] }, handler); // nothing new here
```

Scopes are the token's abilities. `'*'` cannot be a scope. The user source, `canSignIn` and the guard's `grantable`
apply as for any token. The token guard named in `issue` is reserved: `tokens.create()` refuses it.

## Routes (at the site's root)

| Route                                         | What                                                                     |
| --------------------------------------------- | ------------------------------------------------------------------------ |
| `GET /.well-known/oauth-authorization-server` | metadata                                                                 |
| `GET /oauth/authorize`                        | check, sign in when needed (`loginPath?redirect=`), consent page         |
| `POST /oauth/authorize`                       | allow or deny (session + CSRF), then 303 to the client                   |
| `POST /oauth/token`                           | `authorization_code`, `refresh_token`; form-encoded; no cookies, no CSRF |
| `POST /oauth/revoke`                          | ends the whole grant; always 200                                         |

`path: '/oauth'` is configurable. Under `/auth`, with a session of `signInWith`: `GET /auth/connected-apps` and
`POST /auth/connected-apps/:id/disconnect`. In code: `panel.auth().oauth.grants.list(user)` / `.revoke(id, user)`.

## Authorize

1. Repeated parameters → error. Unknown `client_id` or a redirect address that does not match → a 400 page, **never** a
   redirect. Every other error goes to the client with `error`, `state` and `iss`.
2. `response_type=code`, `code_challenge_method=S256` and a 43-character `code_challenge` are required. `scope` is
   required, each name declared by the server and allowed for the client.
3. Redirect addresses are compared as strings, exactly. One exception: `http://127.0.0.1` and `http://[::1]` take any
   port. `localhost` is refused at start. Custom schemes must be reverse-domain (`com.example.app:/…`). `https` addresses
   are allowed; fragments, user info and wildcards are not.
4. The consent page is always shown for loopback and custom-scheme addresses (another program can claim them, RFC 8252
   §8.6). For `https` ones `consent: 'once'` may skip it when a live grant covers the scopes.
5. The page is a view without JavaScript (plan 1), never framed. The form carries the request again; the POST checks all
   of it again, so nothing is stored between the two and any server can answer. CSP `form-action` gets the redirect's
   origin or scheme for that answer (browsers apply it to the redirect too).

## Codes, tokens, grants

- **Grant**: one approval on one device. Everything issued belongs to it; ending it ends everything.
- **Code**: 32 random bytes, stored as a keyed hash with client, redirect address, challenge, scopes and grant; valid 60
  seconds, once. It is claimed first by one conditional update, then client, redirect address and verifier are checked: a
  wrong attempt spends the code. A second use ends the grant.
- **Access token**: a row of the token guard (`kjs_…`), 1 hour. A refresh deletes the previous one.
- **Refresh token**: 32 random bytes, keyed hash, used once; each use gives a new one. A used one that comes again ends
  the grant (no grace period: the app must refresh one at a time and store the answer first; documented).
- Refresh loads the user again: gone or refused by `canSignIn` ends the grant.
- `revokeSessions`, `revokeOtherSessions({ tokens: true })`, `forgetUser`, a password reset, and `tokens.revoke()` of an
  access token of a grant all end the grants too. Without that a refresh token would survive a password reset.

## Storage

A separate `OAuthServerStore` (the public `AuthStore` contract is untouched, so an app's own store still works): MikroORM
(SQL and MongoDB) and memory (tests), with one contract suite. Tables, created **only** when `oauthServer` is configured:
`kratos_oauth_grants`, `kratos_oauth_codes`, `kratos_oauth_refresh_tokens` (each row names the access token issued with
it). Used codes and refresh tokens stay until they expire, to notice a second use. Exports for apps that run their own
schema: `oauthServerEntities(kind)`, `oauthServerMigrations(dialect)`. Pruned with the auth store.

Races, all decided in the database: `claimCode` and `claimRefresh` are conditional updates; `issue()` writes the tokens
only while the grant exists (one transaction on SQL that locks the grant row; on MongoDB insert, then check the grant,
then remove again), so a grant ended at the same moment leaves no live token.

## Events and limits

`oauth_authorized`, `oauth_denied`, `oauth_grant_revoked { reason: 'user' | 'client' | 'code_reused' | 'refresh_reused' |
'signed_out' | 'user_refused' }`, all with ids only; the logging plugin records them. Failed token requests are counted
per IP in the shared counters.

## Tests

The whole flow on every adapter; each parameter wrong, missing and repeated; redirect tricks (ports, userinfo, encoded
characters, case, trailing slash, `127.0.0.1.evil.com`); PKCE missing, plain, wrong; code used twice, expired, by another
client; parallel exchanges and refreshes (one wins) on SQLite, PostgreSQL, MySQL and MongoDB, and across processes; grant
ended during an exchange; every way of revoking; secret rotation; a user disabled in between; consent CSRF and framing;
start-time refusals; a real browser with a small loopback client.

## Docs

`docs/auth/oauth-server.md` (menu entry), `docs/modules/oauth-server.md`, auth module docs, the skill, CHANGELOG. CLI: an
example in the generated README only if the plan's review finds it useful.

## As built (2026-12-28)

Built in 5.4.0 as "After the review" says, with these differences; `docs/modules/oauth-server.md` describes the result.

- Every value carries the grant's id, and is found by it. The access tokens are a list of at most 5 hashes in the row.
- A refresh token is a MAC of grant id, number and a random seed in the row, so no refresh hash is stored. Within
  `refreshGrace` the last used token gets the **same** current refresh token again: an app that refreshes twice at once
  stays signed in, and nothing has to be replaced.
- An old sign-in shows a page with the button "Sign in again", which ends the session first. Without it a login page that
  sends signed-in users back would loop.
- One more reason of `oauth_grant_revoked`: `too_many`.

## After the review (these rules win)

**Storage: one row per grant**, `kratos_oauth_grants`, and nothing else. It holds the code hash, its expiry and used-at;
the current and previous refresh hash with a generation number; the current and previous access-token hash with their
expiries; client, user source, user id, scopes, redirect address, challenge, times. Exchange, refresh and revoke are each
**one** conditional update or delete, on SQLite, PostgreSQL, MySQL and MongoDB, without a transaction. The token guard
named in `issue` finds its `kjs_` tokens in this row, never in `kratos_access_tokens`, so the personal-token limits and
lists are not touched. The refresh token carries the grant id and generation with a MAC: an old genuine one proves reuse
although it is no longer stored. A used code is remembered for 10 minutes. A grant whose code was never exchanged ends
with the code and is not listed. At most 20 grants per user (the oldest unused one ends). Hashes are looked up under every
configured secret. An app with its own `AuthStore` and no ORM passes its own `OAuthServerStore`, or the start is refused.

**Refresh.** `client_id` is required and must match; the scope may only narrow; the client's scopes, `grantable` and
`canSignIn` are checked again; a client removed from the configuration loses its grants. Grace period
`refreshGrace: '30s'` (0 turns it off): the immediately previous token works again while its successor is unused, and the
successor is replaced. The previous access token is not deleted, it expires.

**Signing in.** `oauthServer.loginPath`; the start is refused when `signInWith` is not the panel guard and no login path
is set (the admin's page signs into the panel guard only: an endless loop). Order: check the client and the redirect
address (400 page), the parameters, sign in, a **recent** sign-in (`oauth.authorize` in the fresh-auth list, on by default;
when it is too old the user signs in again), and only then answer errors by redirect (RFC 9700 §4.11.2). Authorize passes
`kratos_auth*` parameters on to the login page. `state` up to 512 characters. A `SameSite=Strict` guard gets a warning at
start.

**Consent page.** A built-in page in plain HTML by default (no views needed, its own CSP, framing refused and token always
on, whatever the panel's settings are); `consentView` names a view instead. Only this site's own origin may post it, not
the trusted CORS origins. `form-action` gets the redirect's origin, or `http:` for `[::1]` (Chrome refuses an IPv6
source). `consent: 'once'`, a configurable `path` and the function form of `consentView` are dropped.

**Token and revoke endpoints** are a route kind of their own: raw form pairs (a repeated parameter is an error), JSON
refused, no CSRF or Origin check, no cookies, `Cache-Control: no-store`. The query of authorize is parsed in core from
`req.url` for the same reason. All root routes are registered as `auth` routes, so `viewsOnly()` keeps them.

**Revocation.** `logout({ everywhere })`, "sign out others" and `revokeSessions({ tokens: false })` keep personal tokens
today and keep connected apps too: documented, and the connected-apps list is there. After the insert of a grant the
approving session is checked again (a "revoke all" at the same moment). `grants.list` and `revoke` default to the issuing
guard's user source.

**Metadata** also says `token_endpoint_auth_methods_supported: ["none"]` and
`authorization_response_iss_parameter_supported: true`. Documented: the issuer is an origin, so a site behind a stripped
path prefix is not supported; dropping an old secret signs the apps out; one refresh at a time.
