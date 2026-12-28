# Security

A checklist for running a KratosJs panel in production. Most items are defaults; the list
says what each protects and where to change it.

## Before you go live

| Check                                            | Why                                                                                                                     | Where                                                                                            |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `NODE_ENV=production`                            | turns on HSTS and `Secure`/`__Host-` cookies, hides raw 500 messages, refuses weak secrets and a panel without `auth()` | your process manager                                                                             |
| A random app secret of 32+ characters            | keys session ids, tokens, CSRF, media receipts and private-file links; production refuses a weak one                    | `auth({ secret: process.env.AUTH_SECRET })`, `openssl rand -hex 32`                              |
| No seeded demo admin                             | the CLI seeds `ADMIN_SEED_*` only outside production; remove any hard-coded login of yours                              | `src/seedAdminUser.ts`                                                                           |
| `trustProxy` set to the proxies in front         | otherwise `req.ip` is the proxy's and sign-in limits count every user as one client                                     | [Behind a proxy](/backend/http-adapters#deploying-behind-a-proxy)                                |
| CORS only for origins you own                    | no CORS headers by default; a listed origin can call the API with the user's cookie                                     | [CORS](/backend/http-adapters#cors)                                                              |
| Body limits sized per route                      | 1mb by default (uploads 50mb); raise only the routes that need it                                                       | [Per-route body limits](/backend/http-adapters#per-route-body-limits)                            |
| `npm audit --omit=dev` clean                     | the release checks of KratosJs run it; run it on your app too                                                           | CI                                                                                               |
| Every `panel.route()` that needs a user has auth | `panel.route()` is public unless you add `{ auth: 'required' }` or `adminRoute(panel)`                                  | [API Routes](/backend/api-routes), [Protected routes](/authentication/overview#protected-routes) |

## What the panel does for you

- **Security headers** on every answer: `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`, `Cross-Origin-Opener-Policy:
same-origin`, HSTS in production, and a Content-Security-Policy: `default-src 'none';
frame-ancestors 'none'` on API answers and files, and on HTML (the admin client, Views)
  a policy that runs scripts from this origin only, with no inline script. JSON answers are
  `Cache-Control: no-store`. Change them with `panel.http({ securityHeaders })` or per route;
  see [Security headers](/backend/http-adapters#security-headers).
- **JSON-only bodies**: the panel API, `/auth/*` and your routes answer `415` to any body that
  is not JSON, so a form on another site can't post one they read. Plain HTML forms opt in per
  route with `{ body: 'form' }`; see
  [Request bodies](/backend/http-adapters#request-bodies-json-or-forms-on-opt-in-routes).
- **Sessions in your database**: the browser holds only a random session id in an HttpOnly
  cookie (`__Host-` and `Secure` in production, `SameSite=Strict` for the admin panel); the
  session ends after 2 hours idle or 12 hours. Nothing a script can read holds a credential.
- **Writes need a CSRF token**: every write a session cookie authenticates needs the
  session's token (`419 csrf_mismatch`), and writes from other sites or without `Origin` are
  refused (`403 cross_site_request`). See
  [Writes from other sites](/backend/http-adapters#writes-from-other-sites-csrf).
- **Sign-in limits**: 10 failed sign-ins per email and 100 per IP in 15 minutes answer `429`
  (`auth({ loginAttempts })`), and two-step challenges are limited too. The counts live in the
  database, so every instance shares them. Passwords over 72 bytes are refused, and an unknown
  email takes as long to answer as a wrong password. See
  [Sign-in attempt limits](/authentication/overview#sign-in-attempt-limits).
- **Sessions you can end**: every request loads the user again, so `canSignIn` blocks a
  disabled user at once, and `panel.auth().revokeSessions({ id })` ends a user's sessions and
  tokens after a password or role change. See [Ending sessions](/authentication/overview#ending-sessions).
- **API tokens only where you open them**: personal access tokens are hashed at rest, carry
  abilities and expire, and only routes with `{ guard: 'api' }` accept them, never the admin
  API. See [API tokens](/authentication/overview#api-tokens).
- **Your own apps never see a password**: with the [OAuth server](/authentication/oauth-server) they sign in through the
  browser, only at the addresses you registered, with PKCE and refresh tokens that work once; a stolen one that is used
  a second time signs the app out.
- **Only what the form and table declare**: create and update save only the form's fields
  (`disabled()`, `readOnly()` and `hidden()` fields and fields a plugin locks are dropped unless
  `.dehydrated()`), select values must be among the options, lists filter and sort only by
  declared filters and sortable columns, and pages are at most 100 rows (or the table's largest page size).
- **Row scoping**: the data filter hook and the resource's find hooks apply to reads, updates,
  deletes, actions, exports and global search, so a hidden record can't be changed by id.
- **Populated relations** send only fields that don't look like secrets (no password hashes or
  tokens); list the fields you need with `populate([{ path, select: 'name email' }])`.
- **Media**: files can't be written, read or deleted outside the adapter's folder, names are
  random, a delete needs the upload's receipt, HTML/SVG uploads download instead of rendering,
  and `visibility('private')` files are served only through short-lived signed links. See
  [Media → Authorization & hooks](/media/overview#authorization-hooks).
- **Errors**: unexpected errors answer `Internal server error` with a request id; the message,
  stack and SQL go to the log only. See [Errors](/backend/errors).

## Things only you can decide

- **Who may do what.** Resource flags (`canCreate`, `canDelete`, …) and the access hooks
  (`registerCapabilitiesFilterHook`, `registerActionAccessCheckHook`,
  `registerPageAccessCheckHook`, `registerDataFilterHook`) or the
  [permissions plugin](/plugins/official) decide what each user may see and change. Several action
  access hooks add up (yours and the plugin's): all must allow the action. Of the other hooks a
  panel holds one each, and the last one registered wins.
- **Which values staff should not see on every screen**: mask emails, phone numbers and account numbers with
  [`static maskedFields`](/resources/masked-fields); a permitted user can look at one for a short time, and it is logged.
- **Rate limits on your own routes**: `panel.route(..., { rateLimit: { limit, windowSeconds } })`
  ([API Routes](/backend/api-routes)).
- **What your pages load from elsewhere**: the default policy allows this origin and your
  media adapters only. Add a CDN, fonts or an analytics script with
  `securityHeaders.adminCsp(base)`, or per route; see
  [Views → Security headers](/backend/views#security-headers).
- **Who can reach an internal panel**: a VPN, or the proxy's allow-list, plus
  [`panel.http({ allowIps })`](/backend/http-adapters#serving-only-some-clients-allowips) as a
  second line.
- **Two-factor sign-in** for staff: the [2FA plugin](/plugins/official).
- **Backups and secrets storage**: outside the framework.

## Next steps

- [Deployment](/backend/deployment): proxy, health checks, shutdown, logs
- [Testing](/backend/testing): sign in and call the API from your tests
