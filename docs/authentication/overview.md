---
title: Overview
---

# Authentication

KratosJs provides built-in authentication support with JWT tokens and multiple authentication providers.

## Configuration

Configure authentication in your panel. With `userEntity` set, the email/password
credential check and the user lookup are provided by default:

```typescript
import { EmailAuthProvider } from '@maxal_studio/kratosjs';
import { User } from './entities/User';

panel.auth({
	jwt: {
		secret: process.env.JWT_SECRET!, // at least 32 random characters: openssl rand -hex 32
		accessTokenExpiry: '15m',
		refreshTokenExpiry: '7d',
	},
	// Enables the default validateCredentials + getUserById.
	userEntity: User,
	providers: [new EmailAuthProvider()],
});
```

`EmailAuthProvider` is the default provider. You can override `validateCredentials`, pass your
own `getUserById`, map field names with `userFields`, or add more providers. See
[Email & Password](/authentication/email-auth) for the email-specific overrides and
[OAuth](/authentication/oauth) for OAuth providers.

## Customizing the returned user

What the client (and `req.user` on protected routes) receives about the logged-in user is
produced in **one place**, for **every** provider (email, OAuth, custom) and **every** endpoint
(login, `/auth/me`, refresh). Providers only verify identity and return the raw user entity —
you never touch a provider to add a field.

### `extendUser` — add a few fields (recommended)

The common case is exposing an extra column or two. `extendUser` returns fields that are
**merged over** the default user, so you don't re-declare `id`/`email`/`name`/`avatarUrl`:

```typescript
panel.auth({
	jwt: {
		/* ... */
	},
	userEntity: User,
	extendUser: user => ({
		department: user.department, // <-- extra column, added in ONE place
		theme: user.theme,
	}),
});
```

### `serializeUser` — replace the whole shape

When you need full control (rename fields, compute `name` differently, drop defaults), replace
the serializer outright:

```typescript
panel.auth({
	jwt: {
		/* ... */
	},
	userEntity: User,
	serializeUser: async (user, { resolveMediaUrl }) => ({
		id: String(user.id),
		email: user.email,
		name: `${user.firstname} ${user.lastname}`,
		avatarUrl: await resolveMediaUrl(user.profileMediaImage),
	}),
});
```

> **Where the fields land.** The serialized user is returned in the login response, by
> `/auth/me`, and is **encoded in the access token** — so `req.user` on protected routes carries
> exactly the same fields. Because the token is signed (not encrypted) and rides on every
> request, keep `serializeUser` / `extendUser` output identity-sized and non-secret; it refreshes
> on each token renewal.

## JWT Configuration

- **`secret`**: the key every token is signed with. Use at least 32 random characters
  (`openssl rand -hex 32`). With `NODE_ENV=production` the panel refuses to start with a
  shorter secret or a placeholder from an example; elsewhere it warns. Access, refresh and
  challenge tokens are signed with separate keys derived from it (HS256 only), so one kind
  never passes as another.
- **`accessTokenExpiry`**: lifetime of access tokens (default `'15m'`).
- **`refreshTokenExpiry`**: lifetime of refresh tokens (default `'7d'`).

Lifetimes are a number of seconds or a string: `'90s'`, `'15m'`, `'12h'`, `'7d'`, `'2w'`,
`'1y'`, `'90 days'`. An unknown unit fails at start (3.x silently used 15 minutes for the
cookie while the token kept its own lifetime).

## Sign-in attempt limits

Failed password sign-ins are counted per email (or username) and per client IP. Past the limit,
`POST /auth/login` answers `429 { code: 'too_many_attempts' }` with a `Retry-After` header,
even for the right password, until the window ends. Each attempt is counted before the
password is checked, so parallel requests can't get more guesses than the limit; a successful
sign-in clears the email's count and takes back its IP's.

```typescript
panel.auth({
	jwt,
	userEntity: User,
	loginAttempts: { perIdentifier: 10, perIp: 100, windowSeconds: 900 }, // the defaults
	// loginAttempts: false, // off (e.g. a proxy or WAF limits sign-ins)
});
```

Set `panel.http({ trustProxy })` behind a load balancer, or every user shares the proxy's IP.
With several instances, share the counts through a
[rate-limit store](/backend/http-adapters#rate-limit-store). Two-factor codes have their own
limit (`challengeAttempts`, see [Extending the Login Flow](/authentication/extending-login)).

## Who may sign in

`canSignIn` runs on every password and OAuth sign-in with the user entity. Return `false` to
refuse (`403 { code: 'account_disabled' }`):

```typescript
panel.auth({ jwt, userEntity: User, canSignIn: user => user.active && !user.deletedAt });
```

With `userEntity` (the default user lookup), `canSignIn` also runs on `POST /auth/refresh`
and `GET /auth/me`: once you deactivate a user, their session ends when the current access
token expires (15 minutes by default), with no session-version column needed. To end it at
once, also call `panel.revokeSessions(userId)` (see below).

`GET /auth/me` and `/auth/refresh` answer `401` when the user lookup no longer finds the user
(deleted, refused by `canSignIn`, or your own `getUserById` returns `null`), instead of
echoing the token. A custom `getUserById` should return `null` for a disabled account itself.

## Ending sessions

Tokens are stateless, so a deleted refresh token cookie is all "sign out" does by default. To
end every session of a user (after a password change, a role change, or disabling the
account), give the user an integer session-version column:

```typescript
@Property({ default: 0 })
tokenVersion: number = 0;

panel.auth({ jwt, userEntity: User, userFields: { sessionVersion: 'tokenVersion' } });

await panel.revokeSessions(user.id); // refresh tokens issued before stop working
```

Refresh tokens carry the version; a bumped version makes `/auth/refresh` answer `401`, so the
user signs in again once the access token expires (15 minutes by default). The admin client can
end every session of the signed-in user with `POST /auth/logout` and `{ "everywhere": true }`.

To end the other sessions but keep the current browser signed in (a password change in a
route of your own), renew its session after revoking:

```typescript
const auth = panel.getAuthManager()!;
await panel.revokeSessions(req.authUser!.id);
await auth.renewSession(reply, req.authUser!); // fresh cookies with the new version
```

The profile plugin does this on a password change.

## Authentication Providers

KratosJs supports multiple authentication providers:

- [Email Auth](/authentication/email-auth) - Email and password authentication
- [OAuth](/authentication/oauth) - OAuth providers (GitHub, Google, etc.)

## Multi-step login

Login can pause for an extra verification step — like two‑factor authentication — added by a
plugin, not the provider. When a step is required, `POST /auth/login` returns
`{ status: 'challenge', challenge }` instead of a session, and no auth cookie is set until
the user completes it at `POST /auth/challenge`. See
[Extending the Login Flow](/authentication/extending-login) for the hook lifecycle, the
challenge protocol, and the discriminated `LoginResult` shape, and
[Auth Challenge Plugins](/plugins/auth-plugins) for building one (2FA as the example).

## Token Refresh

The frontend automatically handles token refresh when access tokens expire. The refresh happens transparently using the refresh token stored in cookies.

Cookie-authenticated writes, refresh and logout from **another site** are refused (CSRF); see
[Writes from other sites](/backend/http-adapters#writes-from-other-sites-csrf). Before sign-in,
`GET /meta` returns only the panel's branding (title, icon, favicon) for the login page; the
navigation and the badges need a signed-in user, and a badge is only computed for resources the
user may view.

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

For a route outside the base path (a site page, a webhook that also accepts a session), pass
`{ auth: 'required' }` (401 without a valid token) or `{ auth: 'optional' }` (`req.authUser`
when signed in):

```typescript
panel.route('get', '/account', { auth: 'required' }, (req, reply) => reply.view('Account', { user: req.authUser }));
```

See [`panel.route()`](/backend/views#panel-route-—-one-route-primitive) for every option.

## Next Steps

- [Email Auth](/authentication/email-auth) - Set up email/password authentication
- [OAuth](/authentication/oauth) - Set up OAuth providers
