---
title: OAuth
---

# OAuth Sign-in (GitHub, Google)

::: tip
This page is about signing in **to** your site with another account. To let your own desktop or phone app sign in through
your site, see [Sign-in for Your Apps](./oauth-server.md).
:::

`oauth.github()` and `oauth.google()` add "Sign in with GitHub / Google" buttons. A provider
account signs in only when it is **linked** to a user: KratosJs keeps the provider's account id
(never the email) in the `kratos_identities` table. An account that is not linked yet goes to
your `onNewIdentity` (create a user, or refuse), or, for Google, can link by a verified email.
OAuth runs the same pipeline as a password sign-in: hooks, `canSignIn` and every challenge, so a
user with two-factor still needs their code.

```typescript
import { oauth, password } from '@maxal_studio/kratosjs';

panel.auth({
	secret: process.env.AUTH_SECRET!,
	users: { default: entityUsers({ entity: User }) },
	methods: [
		password(),
		oauth.github({
			clientId: process.env.GITHUB_CLIENT_ID!,
			clientSecret: process.env.GITHUB_CLIENT_SECRET!,
		}),
		oauth.google({
			clientId: process.env.GOOGLE_CLIENT_ID!,
			clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
			link: 'verifiedEmail', // see "Linking by email" below
		}),
	],
});
```

Register the **callback URL** with the provider:
`https://<your host><basePath>/auth/oauth/<name>/callback`, for example
`https://example.com/kratosjs/api/auth/oauth/github/callback`. Set `redirectUri` to that URL
in production: without it the callback URL is built from each request's `Host` header, which a
proxy may change, and a production `start()` warns for each method that has none. KratosJs
uses `fetch` only (no SDK).

## Options

| Option                     | Default                                | What                                                                                                                     |
| -------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `clientId`, `clientSecret` | required                               | The OAuth app's credentials                                                                                              |
| `redirectUri`              | from the request                       | The callback URL registered with the provider                                                                            |
| `scopes`                   | see below                              | The scopes to ask for (GitHub `read:user user:email`, Google `openid email profile`)                                     |
| `onNewIdentity`            | none (refuse)                          | `(profile, { guard, users, req }) => user \| null` for an account that is not linked: create a user, or `null` to refuse |
| `link`                     | `'never'`                              | Google only: `'verifiedEmail'` links an unlinked account to the user with that verified email                            |
| `allowPrivileged`          | `false`                                | Google: let `link: 'verifiedEmail'` link users with a required challenge (2FA) or `isPrivileged`                         |
| `isPrivileged`             | none                                   | Google: `(user) => boolean`, users who must never link by email (admins)                                                 |
| `hostedDomain`             | none                                   | Google: only accounts of this Workspace domain (`hd` claim checked)                                                      |
| `notify`                   | none                                   | `({ kind: 'identity_linked' \| 'identity_unlinked', provider, user, guard }) => void`: send the user an email            |
| `timeout`                  | `'10s'`                                | How long one request to the provider may take (token, user, emails, JWKS); answers over 1 MiB are refused too            |
| `guards`, `name`, `label`  | every session guard, `github`/`google` | Which guards offer it, the method name, the button text                                                                  |

`profile` is `{ provider, subject, email, emailVerified, emailAuthoritative, name?, avatarUrl?,
login?, authTime?, raw }`. GitHub's `email` is the primary **verified** address (or another
verified one), never an unverified one; with none, sign-in answers `email_not_verified`.

::: warning onNewIdentity creates, it does not find
Return a **new** user from `onNewIdentity`, never an existing one looked up by `profile.email`:
that is linking by email, and an address a provider calls verified is not proof the person
still owns it (a GitHub secondary address, a Google account made with a work address years
ago). An existing user links from a signed-in session (below), or with Google's
`link: 'verifiedEmail'` and its limits.
:::

```typescript
oauth.github({
	clientId: process.env.GITHUB_CLIENT_ID!,
	clientSecret: process.env.GITHUB_CLIENT_SECRET!,
	// Players sign up with GitHub; admins never do
	guards: ['web'],
	onNewIdentity: async (profile, { users }) =>
		profile.email ? em.fork().create(Player, { email: profile.email, name: profile.name ?? profile.login }) : null,
});
```

## Linking by email (Google)

With `link: 'verifiedEmail'`, a Google account that is not linked yet signs in as the user with
the same email when Google says the email is verified (`email_verified: true`) **and Google is
the authority for the address** (`profile.emailAuthoritative`): a `@gmail.com` address, or a
Workspace account whose `hd` is the address's own domain. A Google account made with an address
of another domain was checked once, when it was created; whoever had that mailbox then may not
have it now, so it is not linked by email (it goes to `onNewIdentity`). It never links:

- on the panel guard (admins link from their profile instead, below);
- a user with a required challenge (2FA) or for whom `isPrivileged(user)` is true, unless
  `allowPrivileged: true` (answer: `link_refused`);
- an unverified email, or one Google is not the authority for (the account goes to
  `onNewIdentity`).

GitHub accepts only `link: 'never'`: GitHub's emails are not proven by the identity it returns.

## Linking from a signed-in session

A signed-in user links an account themselves. This is a separate flow, bound to the session that
started it, and needs a [recent confirmation](/authentication/step-up) (`identities.link`):

| Route                                    | Does                                                                                          |
| ---------------------------------------- | --------------------------------------------------------------------------------------------- |
| `GET /auth/identities`                   | `{ identities: [{ provider, emailAtLink, createdAt }] }` of the signed-in user                |
| `POST /auth/identities/:provider/link`   | `{ redirect? }` → `{ url }`: send the browser there; it comes back with `?kratos_auth=linked` |
| `POST /auth/identities/:provider/unlink` | → `{ status: 'unlinked' }`                                                                    |

## Confirming with Google (step-up)

`oauth.google()` is also a [confirm method](/authentication/step-up) for users who have a
Google identity: the dialog's "Sign in with Google" sends the browser to Google with
`prompt=login&max_age=0`, so Google asks for the password again, and the callback accepts it
only when the ID token's `auth_time` is after the confirmation started and the Google account
is the one linked to the user. The browser comes back to the page with `?kratos_auth=confirmed`
and the request can be sent again. GitHub has no way to ask for a new sign-in, so
`oauth.github()` is not a confirm method: give GitHub-only users `emailCode()` (or a password),
or they get `403 enrolment_required` on routes that need a recent confirmation, linking and
unlinking included.

An account already linked to another user answers `identity_in_use`. The callback checks that
the session which started the link is still the browser's session, so a link started in one
browser can't be finished in another.

Unlinking the **last way a user can sign in** is refused with `409 last_sign_in_method`: the user
keeps a password (with `password()` on the guard), email codes (`emailCode()` on the guard and an
address), or an identity of another provider the guard offers. (Taken as recommended in the 5.0
review; owner to confirm.)

## The flow

1. The login page posts `POST /auth/oauth/<name>/start` `{ redirect }` (with the pre-session
   CSRF token) and gets `{ url }`.
2. KratosJs keeps PKCE (S256), `state` and (Google) `nonce` in a **flow row** of the auth store
   for 10 minutes, and its id in an HttpOnly, SameSite=Lax cookie `kratos_oauth_flow`. The row
   is used once; starting again replaces it (one flow per browser).
3. The provider brings the browser to the callback. KratosJs checks the state against the
   browser's flow and the RFC 9207 `iss`, exchanges the code, and for Google verifies the ID
   token: RS256 only, signature against Google's JWKS (cached, refetched for an unknown key at
   most once a minute), `iss`, `aud`, `azp`, `exp`, `iat`, `nonce`.
4. It signs in and redirects to `redirect` (a path on this site, or an origin listed in
   `auth({ oauthRedirectOrigins })`; a path whose dot segments resolve to `//another-host` is
   refused at the start with `400 invalid_redirect`). A two-factor step comes back as `?kratos_auth=challenge`;
   the admin client continues it.

Failures are redirects too, with `?kratos_auth_error=<code>`: `access_denied`,
`invalid_state` (expired, used, or another browser), `invalid_issuer`, `invalid_request`,
`invalid_id_token`, `jwks_unavailable`, `wrong_domain` (`hostedDomain`), `email_not_verified`,
`identity_not_linked`, `link_refused`, `identity_in_use`, `link_session_mismatch`,
`provider_error` (including a provider that timed out or answered too much), `sign_in_failed`,
and a sign-in refusal's own code (`account_disabled`, ...). The admin login page shows them.

Events: `signed_in` (method `github`/`google`), `sign_in_failed`, `identity_linked`,
`identity_unlinked`.

## Moving from 4.x `GitHubAuthProvider`

`new GitHubAuthProvider()` throws in 5.0: it matched users by email. If your users table keeps
GitHub ids, copy them into identities once, then use `oauth.github()`:

```sql
INSERT INTO kratos_identities (user_source, user_id, provider, subject, email_at_link, created_at)
SELECT 'default', id, 'github', CAST(github_id AS TEXT), email, CURRENT_TIMESTAMP
FROM users WHERE github_id IS NOT NULL;
```

`user_source` is the key of your `users` config (`default` with one source), `subject` GitHub's
numeric account id as text (use `CHAR` instead of `TEXT` on MySQL). Without stored ids, let users
link GitHub from their profile while signed in with a password.

## Next Steps

- [Email codes and password reset](/authentication/email-codes)
- [Step-up (confirm it's you)](/authentication/step-up)
- [Authentication Overview](/authentication/overview)
