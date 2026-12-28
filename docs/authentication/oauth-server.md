---
title: Sign-in for Your Apps
---

# Sign-in for your own apps

Since 5.4. A desktop or phone app of yours can sign its users in **through your website**. The app opens the system
browser, the user signs in there with whatever your site offers (password, email code, Google, two-factor) and allows the
app, and the app gets tokens for your API. The app never sees the password, and a new sign-in method on the site works in
every app at once.

This is an OAuth 2.0 authorization server for native apps: authorization code flow with PKCE, rotating refresh tokens,
revocation and metadata. It is for **your own** apps, listed in your code. It has no OpenID Connect (`id_token`), no
client secrets and no registration for apps of other people.

::: tip Not what you are looking for?
"Sign in with Google" on your site is [OAuth](./oauth.md). A script or a server that calls your API needs a
[personal access token](./overview.md#api-tokens). A web app on the same site uses the session cookie.
:::

## Setting it up

```typescript
import { entityUsers, oauthServer, sessionGuard, tokenGuard } from '@maxal_studio/kratosjs';

panel.auth({
	secret: process.env.APP_SECRET!,
	users: { players: entityUsers({ entity: Player }) },
	guards: {
		web: sessionGuard({ users: 'players' }), // the website
		app: tokenGuard({ users: 'players' }), // the apps
	},
	oauthServer: oauthServer({
		issuer: 'https://example.com',
		signInWith: 'web',
		issue: 'app',
		loginPath: '/login',
		scopes: {
			'library:read': 'See your game library',
			'library:write': 'Change your game library',
		},
		clients: [
			{
				id: 'launcher',
				name: 'Example Launcher',
				redirectUris: ['http://127.0.0.1/callback', 'com.example.launcher:/callback'],
				scopes: ['library:read', 'library:write'],
			},
		],
	}),
});

// The API of the apps: a scope is an ability of the token
panel.route('get', '/api/library', { guard: 'app', abilities: ['library:read'] }, handler);
```

| Option            | What                                                                                                                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `issuer`          | Your site's origin, without a path. `https`, or `http://localhost:3000` while developing.                                                                                                        |
| `signInWith`      | The session guard users approve with.                                                                                                                                                            |
| `issue`           | The token guard of the apps' tokens. Both guards must have the same `users`. The guard takes no other tokens: `tokens.create()` refuses it, so give personal access tokens a guard of their own. |
| `scopes`          | Name → the sentence the user reads before they allow it. `'*'` can't be a scope.                                                                                                                 |
| `clients`         | Your apps. A client's `id` is public; there is no secret, because an installed app can't keep one.                                                                                               |
| `loginPath`       | The page that signs in with `signInWith`. Left out, it is the admin's login page, which works only when `signInWith` is the panel guard.                                                         |
| `accessTokenTtl`  | Default `'1h'`.                                                                                                                                                                                  |
| `refreshTokenTtl` | Default `'30d'`: an app nobody opened for this long is signed out.                                                                                                                               |
| `grantTtl`        | Default `'180d'`: after this long the user signs in again, whatever happens.                                                                                                                     |
| `refreshGrace`    | Default `'30s'`, see [Refreshing](#refreshing).                                                                                                                                                  |
| `consentView`     | The name of a view for [your own page](#your-own-consent-page).                                                                                                                                  |
| `store`           | Your own `OAuthServerStore`. Only needed when the panel has no `panel.orm(...)`.                                                                                                                 |

Wrong options stop the panel at start, with a sentence that says what to change.

### Your login page

A signed-out user is sent to `loginPath?redirect=/oauth/authorize?…`. After signing in, the page must go **there**. In a
view, `reply.intended()` does it, and the client router's sign-in form does it by itself; "Sign in with …" buttons keep
the same `redirect`. See [Views](../backend/views.md).

### Redirect addresses

They are compared character by character, with one exception: `http://127.0.0.1` and `http://[::1]` match on any port,
because an app takes a free one.

| Address                          | For                                                                                                                        |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `http://127.0.0.1/callback`      | Desktop apps, which listen on a port of the computer for a moment. `localhost` is refused: it can lead to another program. |
| `com.example.launcher:/callback` | Phone apps, and desktop apps with a registered scheme. The scheme must be a reversed domain.                               |
| `https://app.example.com/oauth`  | Phone apps with universal links (iOS) or app links (Android). The safest for phones.                                       |

## In the app

Use a maintained library when there is one for your platform: AppAuth on
[iOS](https://github.com/openid/AppAuth-iOS) and [Android](https://github.com/openid/AppAuth-Android), and
`flutter_appauth` for Flutter. The endpoints are in `https://example.com/.well-known/oauth-authorization-server`.

In Electron or Node it is short enough to write:

```typescript
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';

const SITE = 'https://example.com';

export async function signIn(openInBrowser: (url: string) => void) {
	const verifier = randomBytes(32).toString('base64url');
	const state = randomBytes(16).toString('base64url');

	// Listen on a free port of this computer, for the browser to come back to
	const server = createServer().listen(0, '127.0.0.1');
	await new Promise(resolve => server.once('listening', resolve));
	const redirectUri = `http://127.0.0.1:${(server.address() as { port: number }).port}/callback`;

	const answer = new Promise<URLSearchParams>(resolve => {
		server.on('request', (req, res) => {
			const url = new URL(req.url!, redirectUri);
			if (url.pathname !== '/callback' || url.searchParams.get('state') !== state) {
				res.writeHead(404).end();
				return;
			}
			res.end('You can close this window and go back to the app.');
			resolve(url.searchParams);
		});
	});

	openInBrowser(
		`${SITE}/oauth/authorize?${new URLSearchParams({
			response_type: 'code',
			client_id: 'launcher',
			redirect_uri: redirectUri,
			scope: 'library:read library:write',
			state,
			code_challenge: createHash('sha256').update(verifier).digest('base64url'),
			code_challenge_method: 'S256',
		})}`,
	);

	const params = await answer;
	server.close();
	if (params.get('iss') !== SITE) throw new Error('The answer came from another site');
	if (params.has('error')) throw new Error(params.get('error_description') ?? params.get('error')!);

	return requestTokens({
		grant_type: 'authorization_code',
		code: params.get('code')!,
		redirect_uri: redirectUri,
		code_verifier: verifier,
	});
}

export async function requestTokens(params: Record<string, string>) {
	const response = await fetch(`${SITE}/oauth/token`, {
		method: 'POST',
		body: new URLSearchParams({ client_id: 'launcher', ...params }), // a form, not JSON
	});
	const body = await response.json();
	if (!response.ok) throw new Error(body.error);
	return body as { access_token: string; expires_in: number; refresh_token: string; scope: string };
}
```

Open the **system browser** (`shell.openExternal(url)` in Electron), not a window of your app: the user sees the real
address, and is often signed in there already. Add a time limit and a "Try again" button; a user can close the browser.

Keep the refresh token in the system's secret store (`safeStorage` in Electron, Keychain, Keystore), and send the access
token as `Authorization: Bearer …`.

### Refreshing

When an access token is over, or the API answers 401:

```typescript
tokens = await requestTokens({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token });
```

Every refresh gives a **new refresh token**, and the old one is used up. Store the new one before you do anything else,
and let one refresh run at a time.

- An app that lost the answer (the network broke, the computer went to sleep) can send the same token again within
  `refreshGrace` and gets the same new one.
- A used token that comes later means that somebody has a copy, so the app is signed out: `invalid_grant`, and the user
  signs in again.
- Within the grace period the old token still works, so a copy that is used right after the app's own refresh isn't
  noticed. `refreshGrace: 0` closes that gap; then an app that loses an answer has to sign in again.
- Sign in again only on `invalid_grant`. On a network error, `429` or `5xx`, try again later with the same token.

`scope` in a refresh asks for fewer scopes for the next access token.

### Signing out

```typescript
await fetch(`${SITE}/oauth/revoke`, { method: 'POST', body: new URLSearchParams({ token: tokens.refresh_token }) });
```

It ends the app's access at once, and its access tokens with it. The answer is 200 for any token.

## What the user sees

The page names the app, the account and the scopes, with "Allow" and "Cancel". It is always shown: another program on the
same computer could claim to be your app. When the last sign-in is more than five minutes ago, the user signs in again
first. That is `oauth.authorize` in the [step-up list](./step-up.md#the-default-list), where you can change or turn it
off. With `methods` there, a user whose sign-in has none of them can't connect an app.

### Connected apps

Give your users a list on their account page. With a session of `signInWith`:

| Route (under `${basePath}/auth`)      | Answer                                                                         |
| ------------------------------------- | ------------------------------------------------------------------------------ |
| `GET /connected-apps`                 | `{ apps: [{ id, clientId, name, scopes, createdAt, lastUsedAt, expiresAt }] }` |
| `POST /connected-apps/:id/disconnect` | `{ status: 'disconnected' }`, or 404                                           |

In your code:

```typescript
const apps = await panel.auth().oauth.grants.list({ id: player.id });
await panel.auth().oauth.grants.revoke(apps[0].id, { id: player.id });
```

A user can have 20 connected apps; the next one signs out the app that was unused for longest.

### Your own consent page

```typescript
oauthServer({ consentView: 'OAuthConsent' /* … */ });
```

```tsx
import type { OAuthConsentProps } from '@maxal_studio/kratosjs';

export default function OAuthConsent({ step, client, user, scopes, action, fields }: OAuthConsentProps) {
	return (
		<form method="post" action={action}>
			{Object.entries(fields).map(([name, value]) => (
				<input key={name} type="hidden" name={name} value={value} />
			))}
			<h1>{step === 'signin' ? `Sign in again to connect ${client.name}` : `Connect ${client.name}?`}</h1>
			<p>Signed in as {user.email}</p>
			{step === 'consent' && scopes.map(scope => <p key={scope.name}>{scope.description}</p>)}
			<button name="decision" value={step === 'signin' ? 'signin' : 'allow'}>
				{step === 'signin' ? 'Sign in again' : 'Allow'}
			</button>
			<button name="decision" value="deny">
				Cancel
			</button>
		</form>
	);
}
```

It is a [page without JavaScript](../backend/views.md): plain HTML and your stylesheets. It can't be framed, and its form
goes to your site only.

## Ending access

| This                                                                                                | Connected apps                                                                 |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `revokeSessions(user)`, a password reset, `forgetUser(user)`                                        | signed out                                                                     |
| `canSignIn` refuses the user, or the user is gone                                                   | refused at once, signed out at the next refresh                                |
| A client or a scope removed from the configuration                                                  | refused at once                                                                |
| Less allowed by `grantable`                                                                         | lost at the next refresh, an hour later at most by default                     |
| `logout({ everywhere: true })`, "sign out other devices", `revokeSessions(user, { tokens: false })` | stay connected                                                                 |
| A new `secret`                                                                                      | stay connected while the old one is in the list; signed out when it is removed |

"Sign out everywhere" keeps connected apps, as it keeps personal access tokens: show the list of connected apps next to
that button, or call `revokeSessions(user)` behind it.

To sign out everybody from one app, give the client a new `id` (and the app with it). Don't use an old `id` again: the
apps connected to it would work again.

Events for your log: `oauth_authorized`, `oauth_denied` and `oauth_grant_revoked` with a `reason` (`user`, `client`,
`code_reused`, `refresh_reused`, `signed_out`, `user_refused`, `too_many`). `code_reused` and `refresh_reused` can mean a
stolen token. The [logging plugin](../plugins/official.md) records them.

## In production

- **The table.** KratosJs adds `kratos_oauth_grants` to the database as it adds the
  [session tables](../database/overview.md). With your own migrations (`migrate: false`), add
  `...oauthServerMigrations('postgresql')` to the list; with your own ORM, `...oauthServerEntities('sql')` to its entities.
- **Several servers** need nothing more: everything is in the database, and every change is one atomic operation there.
- **The address.** `/oauth/*` and `/.well-known/oauth-authorization-server` are at the root of the site, not under the
  panel's path. Let your proxy pass them on.
- **Failed requests.** After 100 failed token requests in 15 minutes an IP address gets 429 for the next failures. Valid
  requests always work, whoever else uses the address.
- **`sameSite: 'strict'`** on the `signInWith` guard makes a user who comes from another site look signed out. The panel
  warns at start; use `'lax'`, the default.
- Tests: `MemoryOAuthServerStore` from `@maxal_studio/kratosjs/testing`. It is used by itself next to `MemoryAuthStore`.

## Next steps

- [Authentication](./overview.md): guards, API tokens, ending sessions
- [Step-up](./step-up.md): when a recent sign-in is needed
- [Views](../backend/views.md): your login and account pages
