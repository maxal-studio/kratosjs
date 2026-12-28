# Plan: the three open features from Gamnoid (2026-12-28)

Status: the owner chose **all three** (2026-12-28). All three are built, in 5.4.0. Each has a detailed,
reviewed plan next to this one (`2026-12-28-1-…`, `-2-…`, `-3-…`), which wins over this overview.

Recommended order: 1, then 2; 3 only when an app needs it.

## 1. Views without client JavaScript (`hydrate: false`), small

For sign-in, consent, legal and landing pages: only server-rendered HTML and CSS.

- `reply.view('SignIn', props, { hydrate: false })` per page; `views({ hydrate: false })` for a whole site.
- The answer has no page payload, no entry script and no `modulepreload`; stylesheets and `<Head>` tags stay. A page's
  own CSS needs a `<link>` in development too, where Vite adds it with a script today.
- No CSRF cookie unless the page asks for the token (a hidden `_csrf` field for a form). Without it, an anonymous page
  may be cached.
- Works under `default-src 'none'; style-src 'self'`. Limits to document: no click handlers, no client router; forms are
  plain posts and errors come back with `back({ errors })`.
- Tests: production and development build, a form round trip with the token, the strict CSP in a real browser, the same
  page with and without the option.

## 2. Reveal of a masked field, medium

Hard part (security review M7): a value counts as masked only if **every** way out masks it. So the mask belongs to the
resource, not to a column.

- `static maskedFields = { email: mask.email({ reveal: { ttl: '60s', freshAuth: '5m' } }) }`.
- Masked on the server in list, view, form, relation tables and selects, global search, export and the record of an
  action's answer. Not searchable, sortable or filterable unless the field says so (each can be used to guess the value).
  A form field that was not changed must never save the mask over the stored value.
- `POST /:resource/:id/reveal { field }`: the resource's own find hooks and `dataFilter`, a permission of its own, an
  optional recent sign-in, a limit per user in the shared store, `no-store`. The audit entry is written **before** the
  value is sent; if that fails, nothing is revealed.
- The page shows the value, counts down and masks it again. The time limit is a help for the screen, not protection: the
  value has reached the browser.
- Also needs: the logging plugin records reveals (without the value), the permissions plugin offers the permission. Both
  plugins get a release.

## 3. OAuth 2.0 authorization server for native apps, large

Lets an app's own desktop or phone client sign users in through the website. A mistake here gives away accounts.

- `panel.auth({ oauthServer: { clients, scopes, consentView } })` on top of token guards; routes for authorize, token and
  revoke, and the metadata document (RFC 8414).
- Authorization code with PKCE S256 only; no implicit or password grant. Redirect addresses match exactly, with the
  loopback port free (RFC 8252); custom schemes only in reverse-domain form.
- Codes live about a minute, are bound to client, redirect address, challenge and user, and are used once: one atomic
  update in the auth store, right with several servers. Using a code twice revokes what it gave out.
- Refresh tokens rotate; using an old one again revokes the family. Scopes become token abilities.
- New tables and migrations (codes, grants, refresh families), a consent page (uses 1), a page for users to disconnect
  apps, limits, audit events. Written against OAuth 2.0 Security Best Current Practice (RFC 9700), then an independent
  security review before release.
- Not included: OpenID Connect, dynamic client registration, third-party apps.
