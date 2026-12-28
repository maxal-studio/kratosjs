# Sign-in for your own desktop and phone apps (5.4+)

The site as an OAuth 2.0 server (code + PKCE, rotating refresh tokens) for **your own** native apps. Not for "Sign in with
Google" (`oauth.google()` in `references/auth.md`), scripts (personal access tokens) or other people's apps. No OpenID
Connect, no client secrets.

```ts
panel.auth({
	secret: process.env.APP_SECRET!,
	users: { players: entityUsers({ entity: Player }) },
	guards: {
		web: sessionGuard({ users: 'players' }),
		app: tokenGuard({ users: 'players' }), // reserved: tokens.create() refuses it
	},
	oauthServer: oauthServer({
		issuer: 'https://example.com', // origin only; http://localhost:3000 in development
		signInWith: 'web', // session guard, same `users` as `issue`
		issue: 'app',
		loginPath: '/login', // needed unless signInWith is the panel guard (admin login page)
		scopes: { 'library:read': 'See your game library' }, // name → what the user reads
		clients: [
			{
				id: 'launcher',
				name: 'Example Launcher',
				redirectUris: ['http://127.0.0.1/callback', 'com.example.launcher:/callback'],
				scopes: ['library:read'],
			},
		],
	}),
});
panel.route('get', '/api/library', { guard: 'app', abilities: ['library:read'] }, handler); // scope = ability
```

- **Login page**: gets `?redirect=/oauth/authorize?…` and must go there after sign-in (`reply.intended()` in a view).
- **Redirect addresses** are compared exactly; only `http://127.0.0.1` and `http://[::1]` take any port. `localhost`,
  wildcards, fragments and schemes that aren't a reversed domain stop the start.
- **Endpoints** (site root): `GET /oauth/authorize`, `POST /oauth/token`, `POST /oauth/revoke` (forms, not JSON),
  `/.well-known/oauth-authorization-server`.
- **The app**: opens the system browser, never a web view; checks `state` and `iss`; stores the new refresh token of
  every refresh first, one refresh at a time; signs in again only on `invalid_grant`.
- **Lifetimes**: `accessTokenTtl` 1h, `refreshTokenTtl` 30d unused, `grantTtl` 180d, `refreshGrace` 30s. A used refresh
  token after the grace period ends the grant.
- **A recent sign-in** is needed to allow an app: `freshAuth: { require: { 'oauth.authorize': false } }` turns it off.
- **Connected apps** for an account page: `GET ${basePath}/auth/connected-apps`, `POST …/connected-apps/:id/disconnect`;
  in code `panel.auth().oauth.grants.list(user)` / `.revoke(id, user)`.
- **Ending**: `revokeSessions(user)`, a password reset and `forgetUser` sign the apps out; `logout({ everywhere })` and
  `{ tokens: false }` don't.
- **`consentView: 'OAuthConsent'`**: your own page (props `OAuthConsentProps`), rendered without JavaScript: post every
  entry of `fields` plus a button `decision` = `allow` | `deny` (`signin` | `deny` when `step === 'signin'`).
- **Own migrations** (`migrate: false`): add `oauthServerMigrations('postgresql')`. Own ORM: `oauthServerEntities('sql')`.
- **Events**: `oauth_authorized`, `oauth_denied`, `oauth_grant_revoked` (`reason`).
- In `req.auth.token` there is a `clientId`.
