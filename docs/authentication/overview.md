---
title: Overview
---

# Authentication

KratosJs signs users in with **sessions**: after a sign-in the browser holds an opaque random
id in an HttpOnly cookie, and the session itself lives in your database. Nothing about a user
is kept in a token the browser can read, every request loads the user again, and a session
you delete ends on the user's next request. API clients use **personal access tokens**
instead, on routes you open to them.

## Configuration

```typescript
import { entityUsers } from '@maxal_studio/kratosjs';
import { User } from './entities/User';

panel.auth({
	secret: process.env.AUTH_SECRET!, // at least 32 random characters: openssl rand -hex 32
	users: { default: entityUsers({ entity: User }) },
});
```

That is the whole setup for an admin panel: users sign in with email and password (the
[`password()` method](/authentication/email-auth), the default), the admin panel and its API
accept the session, and the admin client handles the rest.

- **`secret`**: every key KratosJs needs comes from it (session ids, tokens, CSRF tokens,
  media receipts, private-file links, `panel.deriveKey()`). With `NODE_ENV=production` the
  panel refuses to start with a secret shorter than 32 characters or a placeholder from an
  example; elsewhere it warns. To rotate it, pass `[current, ...previous]`: new values use the
  current secret and values made with a previous one still verify, so nobody is signed out
  until you drop the previous one.
- **Where sessions live**: in your database, through `panel.orm()`, in five `kratos_*` tables
  that KratosJs creates and migrates (see
  [Tables KratosJs keeps in your database](/database/overview#tables-kratosjs-keeps-in-your-database-5-0)).
  A restart or a second instance signs nobody out. Pass `store` to keep them elsewhere.
- **A panel without sign-in**: with `NODE_ENV=production`, `start()` refuses a panel without
  `panel.auth(...)`, because its admin API would be open to anyone. Call `panel.auth(false)`
  when the panel has no sign-in on purpose (behind a VPN, say).
- **Upgrading from 4.x**: a 4.x config (`jwt`, `userEntity`, `providers`) still works and logs a
  one-time warning per option; `GitHubAuthProvider` (use [`oauth.github()`](/authentication/oauth))
  and `userFields.sessionVersion` throw. Pass
  your old `JWT_SECRET` value as `secret`: every user signs in once after the upgrade
  (sessions are new), but keys derived from the secret, such as the 2FA plugin's encryption
  key, stay the same.

## Users, guards and sign-in methods

| Piece                                             | What it is                                                                                                                    |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| **User source** (`users`)                         | Where one kind of user lives. `entityUsers({ entity })` reads a MikroORM entity; `defineUserSource(...)` wraps anything else. |
| **Guard** (`guards`)                              | How a request proves who it is: `sessionGuard({ users })` (a cookie) or `tokenGuard({ users })` (`Authorization: Bearer`).    |
| **Sign-in method** (`methods`)                    | How a user proves who they are at `POST /auth/login`: `password()` by default, or your own with `defineSignInMethod`.         |
| **Panel guard** (`panelGuard`, default `'admin'`) | The session guard the admin panel and its API accept. Tokens never reach the panel API.                                       |

Leave `guards` out and you get one session guard, `admin`, over your only user source (with
several sources, name the guards). A user is
always "a user of a source", so an admin and a customer with the same id never meet.

### Session lifetimes and the cookie

A session ends after **2 hours** without a request or **12 hours** after sign-in, whichever
comes first. The cookie is `kratos_<guard>_session` (`kratos_admin_session`), HttpOnly,
`SameSite=Strict` for the panel guard (`Lax` for the others), and `__Host-` prefixed and
`Secure` in production and on HTTPS requests (set `panel.http({ trustProxy })` behind a TLS
proxy). Change them on the guard:

```typescript
import { entityUsers, sessionGuard } from '@maxal_studio/kratosjs';

panel.auth({
	secret: process.env.AUTH_SECRET!,
	users: { default: entityUsers({ entity: User }) },
	guards: { admin: sessionGuard({ users: 'default', idle: '30m', absolute: '8h' }) },
});
```

Durations are seconds or a string: `'90s'`, `'15m'`, `'12h'`, `'7d'`, `'2w'`.

Every request reads its session and loads the user, so a revoked session, a disabled account
or a changed role applies to the next request. `cacheMs` caches both in the process for that
long (other instances may then lag by as much).

## Customizing the returned user

What the client receives about the signed-in user is made in **one place**, the user source,
for every sign-in method and every endpoint: the sign-in answer, `GET /auth/me`,
`req.authUser` in your routes and `auth.user` in views. The default is `id`, `email`, `name`
(first + last name), `avatarUrl`, and `role` when the entity has one.

### `extendUser`: add a few fields (recommended)

```typescript
panel.auth({
	secret: process.env.AUTH_SECRET!,
	users: {
		default: entityUsers({
			entity: User,
			extendUser: user => ({ department: user.department, theme: user.theme }),
		}),
	},
});
```

### `serializeUser`: replace the whole shape

```typescript
entityUsers({
	entity: User,
	serializeUser: async (user, { resolveMediaUrl }) => ({
		id: String(user.id),
		email: user.email,
		name: `${user.firstname} ${user.lastname}`,
		avatarUrl: await resolveMediaUrl(user.profileMediaImage),
	}),
});
```

The serialized user is sent to the browser (`/auth/me`, views' shared props), so keep it
non-secret. It is built on every request, not stored, so a change shows on the next request.
Property names other than `email`, `password`, `firstname`, `lastname`, `profileMediaImage` and
`role` are mapped with `fields` (see [Email & Password](/authentication/email-auth#field-names)).

## Who may sign in

`canSignIn` runs on every sign-in **and every request**. Return `false` to refuse: a sign-in
gets `403 { code: 'account_disabled' }`, and a signed-in user is signed out at once.

```typescript
entityUsers({ entity: User, canSignIn: user => user.active && !user.deletedAt });
```

## Ending sessions

```typescript
const auth = panel.auth(); // the auth API, once panel.auth({ ... }) is configured

await auth.revokeSessions({ id: user.id }); // every session, access token and connected app of the user
await auth.revokeSessions({ id: user.id }, { tokens: false }); // sessions only
await auth.revokeOtherSessions(req); // every session of the request's user but this one ("sign out other devices")
await auth.revokeOtherSessions(req, { tokens: true }); // ... and every access token of the user
await auth.listSessions({ id: user.id }); // for a "where you're signed in" page
await auth.rotateSession(req, reply); // a new id for this request's session (returns the new CSRF token)
await auth.forgetUser({ id: user.id }); // sessions, tokens and linked identities of a user you delete yourself
```

They take effect on the user's next request. `{ id }` is a user of the panel guard's source;
pass `{ users: 'players', id }` for another source. Deleting a user through its resource
forgets their sessions by itself. The admin client signs out of every browser with
`POST /auth/logout` and `{ "everywhere": true }`.

`revokeOtherSessions(req)` keeps the request's own session (found by its id, never by when it
was created) and ends the user's other sessions of every guard, sign-ins half done included. It
answers `401` for a request without a session (a token) and `409 session_rotated` when the
request came with an id another request renewed a moment ago. Call it from a `POST` route
(the session's CSRF token is checked there); it asks for no fresh sign-in itself, so add
`freshAuth` to the route if ending the other sessions should need one.

`revokeSessions` ends the current browser's session too. After a privilege change of the
signed-in user themself (a role change), `rotateSession` is enough: the old id keeps working
for 10 seconds, for requests already in flight.

## Sign-in attempt limits

Failed password sign-ins are counted per email and per client IP. Past the limit,
`POST /auth/login` answers `429 { code: 'too_many_attempts' }` with a `Retry-After` header,
even for the right password, until the window ends. Each attempt is counted before the password
is checked, so parallel requests can't get more guesses than the limit; a successful sign-in
clears the email's count and takes back its IP's.

```typescript
panel.auth({
	secret: process.env.AUTH_SECRET!,
	users: { default: entityUsers({ entity: User }) },
	loginAttempts: { perIdentifier: 10, perIp: 100, windowSeconds: 900 }, // the defaults
	// loginAttempts: false, // off (e.g. a proxy or WAF limits sign-ins)
});
```

The counts live in the auth store (your database), so every instance shares them and a restart
does not reset them. Set `panel.http({ trustProxy })` behind a load balancer, or every user
shares the proxy's IP. Two-factor codes have their own limit (`challengeAttempts`, see
[Extending the Login Flow](/authentication/extending-login#attempt-limits)).

## CSRF

Every write that a session cookie authenticates needs the session's CSRF token in the
`X-Kratos-CSRF` header (or a `_csrf` field of a form post): `419 { code: 'csrf_mismatch' }`
without it. A write that another site made the browser send is refused first
(`403 { code: 'cross_site_request' }`), and so is a cookie write with neither `Origin` nor
`Sec-Fetch-Site`. No cookie the page can read holds the token: it comes in the answers of
`/auth/login`, `/auth/me` and `/auth/csrf`, and in the views' shared `csrfToken` prop. The
admin client and the views router send it for you. Requests with `Authorization: Bearer`
need no token. See [Writes from other sites](/backend/http-adapters#writes-from-other-sites-csrf).

## The sign-in routes

Under the panel's base path (`/kratosjs/api` by default):

| Route                  | Does                                                                                                                 |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `GET /auth/providers`  | The sign-in buttons of the guard                                                                                     |
| `GET /auth/csrf`       | `{ csrfToken }`: the session's, or before sign-in one bound to this browser                                          |
| `POST /auth/login`     | `{ provider: 'password', email, password, guard? }` → `{ status: 'authenticated', user, csrfToken }`, or a challenge |
| `POST /auth/challenge` | `{ type, payload, guard? }`: the next step of a [multi-step sign-in](/authentication/extending-login)                |
| `GET /auth/me`         | `{ user, csrfToken }`, or `401` (with a pre-session `csrfToken` in `details`)                                        |
| `POST /auth/logout`    | `{ everywhere?, guard? }`                                                                                            |

Sign-in methods add their own routes: `POST /auth/email-code` ([email codes](/authentication/email-codes)),
`POST /auth/password-reset` and `/password-reset/confirm`, `POST /auth/email-change` and
`/email-change/confirm`, `POST /auth/oauth/:provider/start` and `GET …/callback`
([OAuth](/authentication/oauth)), `GET /auth/identities` and `POST /auth/identities/:provider/link|unlink`.
`GET /auth/confirm`, `POST /auth/confirm/start` and `POST /auth/confirm` are the
[step-up](/authentication/step-up) routes. `GET /auth/csrf` also answers `pendingCsrfToken` and
`pendingChallenge: { type }` while a sign-in waits for a challenge (after OAuth, or a reload).

`guard` defaults to the panel guard. Every write needs the CSRF token, `/auth/login` included
(the pre-session token from `/auth/csrf`), so another site can't sign a browser into an
account of its choosing. Before sign-in, `GET /meta` returns only the panel's branding for the
login page.

## API tokens

For scripts, mobile apps and other servers, add a token guard. Its personal access tokens
(`kjs_<id>_<secret>`) are sent as `Authorization: Bearer`, carry **abilities**, expire, and are
only accepted by routes that name the guard: never by the admin panel's API.

```typescript
import { adminRoute, entityUsers, sessionGuard, tokenGuard } from '@maxal_studio/kratosjs';

panel.auth({
	secret: process.env.AUTH_SECRET!,
	users: { default: entityUsers({ entity: User }) },
	guards: {
		admin: sessionGuard({ users: 'default' }),
		api: tokenGuard({ users: 'default' }), // maxLifetime '90d', maxPerUser 20 by default
	},
});

// A signed-in admin creates a token for themself. The plain text is shown once.
panel.route('post', '/tokens', adminRoute(panel), async (req, reply) => {
	const token = await panel.auth().tokens.create({
		guard: 'api',
		req,
		name: 'CI',
		abilities: ['scores:write'],
		expiresIn: '30d',
	});
	reply.json({ token: token.plainText, expiresAt: token.expiresAt });
});

// A route for the token guard: 401 without a valid token, 403 missing_ability without the ability
panel.route('post', '/api/scores', { guard: 'api', abilities: ['scores:write'] }, (req, reply) => {
	reply.json({ by: req.authUser!.id, token: req.auth!.token!.name });
});
```

- Only a keyed hash of a token is stored. `tokens.list({ id })` lists a user's tokens (never
  their secrets) and `tokens.revoke(tokenId, { id })` revokes one of theirs;
  `revokeSessions` revokes them all.
- `abilities` default to none; `'*'` grants everything, and only when you pass it. A session
  holds every ability. `req.auth.can('scores:write')` checks one in a handler.
- Creating a token from a request (`tokens.create({ req })`) needs a
  [recent confirmation](/authentication/step-up) (`tokens.create`), so a token can't mint
  another one by default. A token created by a request that is itself authenticated by a token
  (with `tokens.create` turned off) can grant only what that token has. Creating is limited to 10 tokens an hour per user.
- A request with an `Authorization: Bearer` header is checked against token guards only: an
  invalid token is `401`, never a fallback to the cookie. Other schemes (the `Basic` header of a
  password-protected staging proxy) are ignored.

## Several kinds of users

A public site with its own accounts gets its own user source and session guard, next to the
admins':

```typescript
panel.auth({
	secret: process.env.AUTH_SECRET!,
	users: {
		admins: entityUsers({ entity: User }),
		players: entityUsers({ entity: Player }),
	},
	guards: {
		admin: sessionGuard({ users: 'admins' }),
		web: sessionGuard({ users: 'players' }),
		api: tokenGuard({ users: 'players' }),
	},
});
panel.views({ guard: 'web' }); // views sign players in (viewAuth, auth.user, csrfToken)
```

Players sign in at `POST /auth/login` with `guard: 'web'`. A sign-in method signs into every
session guard unless you name them: `methods: [password({ guards: ['admin'] })]` keeps password
sign-in to the admins.

## Auth events

`panel.auth().on(event, listener)` reports what happened, with ids only (never a password, a
code, a token or a session id), for an audit log or alerts:

```typescript
panel
	.auth()
	.on('signed_in', ({ guard, userId, method, ip }) => console.log('signed in', { guard, userId, method, ip }));
panel
	.auth()
	.on('sign_in_failed', ({ reason, step, userId, ip }) =>
		console.log('sign-in failed', { reason, step, userId, ip }),
	);
```

Events: `signed_in`, `sign_in_failed` (`reason`: `invalid_credentials`, `account_disabled`,
`rate_limited`, …), `signed_out`, `challenge_passed`, `challenge_failed`, `session_revoked`,
`token_created`, `token_revoked`, `identity_linked`, `identity_unlinked`, `fresh_auth_passed`,
`fresh_auth_failed`, `password_reset_requested`, `password_reset_failed`,
`password_reset_completed`, `email_change_requested`, `email_changed`, and with an
[OAuth server](/authentication/oauth-server) `oauth_authorized`, `oauth_denied` and `oauth_grant_revoked`. Listeners are awaited in order; one that throws is logged and
never fails the request. `on()` returns a function that removes the listener.

## Multi-step login

Sign-in can pause for a verification step, like two-factor authentication, added by a plugin
for every sign-in method. `POST /auth/login` then answers `{ status: 'challenge', challenge,
csrfToken }` and no session exists until the user completes the step at `POST /auth/challenge`.
See [Extending the Login Flow](/authentication/extending-login), and
[Auth Challenge Plugins](/plugins/auth-plugins) for building one (2FA as the example).

## Protected Routes

Routes added with `panel.route()` are **public** unless you add auth. For an admin API route
(under the panel's base path, signed-in users only), use `adminRoute(panel)`. It fails closed:
without `panel.auth()` it answers `401` (`code: 'auth_not_configured'`). Pass
`adminRoute(panel, { auth: 'optional' })` to let anonymous requests through:

```typescript
import { adminRoute } from '@maxal_studio/kratosjs';

panel.route('post', '/custom-endpoint', adminRoute(panel), async (req, reply) => {
	const userId = req.authUser!.id; // the signed-in user
	reply.json({ ok: true });
});
```

For a route outside the base path, pass `{ auth: 'required' }` (401 without a session) or
`{ auth: 'optional' }` (`req.authUser` when signed in). Both accept the panel guard; name
others with `{ guard: 'web' }` or `{ guard: ['admin', 'api'] }`:

```typescript
panel.route('get', '/account', { auth: 'required' }, (req, reply) => reply.view('Account', { user: req.authUser }));
```

`req.auth` tells which guard and user source authenticated the request, and holds the session's
times or the token's name and abilities. See
[`panel.route()`](/backend/views#panel-route-—-one-route-primitive) for every option, and
[Testing](/backend/testing) to sign in from your tests.

## Next Steps

- [Email & Password](/authentication/email-auth) - the `password()` method, field names, hashing
- [Extending the Login Flow](/authentication/extending-login) - hooks, custom sign-in methods, challenges
- [OAuth](/authentication/oauth) - GitHub and Google sign-in, linked identities
- [Email codes and password reset](/authentication/email-codes) - `emailCode()`, `passwordReset()`, email change
- [Step-up](/authentication/step-up) - `requireFreshAuth`, `POST /auth/confirm`
- [Sign-in for your apps](/authentication/oauth-server) - desktop and phone apps that sign in through your site
