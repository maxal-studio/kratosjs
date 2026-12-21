---
title: OAuth
---

# OAuth Sign-in

KratosJs 5.0.0 has **no OAuth sign-in in core yet**. The 4.x `GitHubAuthProvider` matched a
GitHub profile to a user by email through `findUser`; 5.0 replaces it with sign-in by stored,
linked identities, which is not released yet.

- `auth({ providers: [new GitHubAuthProvider(...)] })` **throws** in 5.0 when `panel.auth()`
  is called. Remove it until the replacement ships, or stay on 4.x if GitHub sign-in is the
  only way your users sign in.
- The replacement is planned for a later 5.x release as `oauth.github({ link, onNewIdentity })`.
  A GitHub account will sign in only when its GitHub id is linked to a user (stored in the
  `kratos_identities` table), not by matching an email. `link` says what happens with an
  account that is not linked yet (by default nothing: `onNewIdentity` creates a user or refuses),
  and linking an account to an existing user will be a separate, signed-in step. It will run
  the same pipeline as a password sign-in: hooks, `canSignIn` and every challenge, so a user
  with two-factor still needs their code.
- The `kratos_identities` table and the `oauthRedirectOrigins` option already exist for it;
  neither does anything in 5.0.0.

Until then, another way to sign in can be added with
[`defineSignInMethod`](/authentication/extending-login#custom-sign-in-methods).

## Next Steps

- [Email & Password](./email-auth.md) - the default sign-in method
- [Authentication Overview](./overview.md) - sessions, guards and tokens
