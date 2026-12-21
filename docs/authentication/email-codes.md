---
title: Email codes and password reset
---

# Email codes, password reset and email change

Three sign-in pieces that send mail. KratosJs does not send the mail itself: you pass a `send`
function that hands the message to your mailer (nodemailer, an email API; `mailer` below). `send` runs **after** the answer
is sent, so the answer takes as long whether the address has an account or not; a `send` that
throws is logged.

## Sign in with an email code: `emailCode()`

```typescript
import { emailCode, password } from '@maxal_studio/kratosjs';
import { mailer } from './mailer'; // your own

panel.auth({
	secret: process.env.AUTH_SECRET!,
	users: { default: entityUsers({ entity: User }) },
	methods: [
		password(),
		emailCode({
			send: ({ to, code, purpose }) =>
				mailer.send({
					to,
					subject: purpose === 'confirm' ? 'Confirm it is you' : 'Your sign-in code',
					text: `Your code: ${code}`,
				}),
		}),
	],
});
```

1. `POST /auth/email-code` `{ email }` (with the pre-session CSRF token) → `{ status: 'sent' }`,
   whether or not the address has an account. A code is mailed only to a user (or to anyone
   with `onNewUser`).
2. `POST /auth/login` `{ provider: 'emailCode', email, code }` signs in, through hooks,
   `canSignIn` and challenges like any method.

| Option                    | Default                          | What                                                                      |
| ------------------------- | -------------------------------- | ------------------------------------------------------------------------- |
| `send`                    | required                         | `({ to, code, expiresAt, user, guard, purpose: 'sign_in' \| 'confirm' })` |
| `length`                  | `6`                              | Digits, 4–10                                                              |
| `ttl`                     | `'10m'`                          | How long a code is valid, at most `'1h'`                                  |
| `maxAttempts`             | `5`                              | Wrong answers before the code is locked (`429 code_locked`)               |
| `limits`                  | see below                        | Send and failure limits                                                   |
| `onNewUser`               | none                             | `(email, { guard, users, req }) => user \| null`: sign up by email code   |
| `guards`, `name`, `label` | every session guard, `emailCode` | Which guards offer it, the method name, the button text                   |

Each new code replaces the last. Only a keyed hash of the code is stored (in
`kratos_auth_codes`); a code is used once.

**Limits** (in `kratos_auth_counters`, shared by every instance), the same shape for
`passwordReset()`:

```typescript
emailCode({
	send,
	limits: {
		sendsPerAddress: 5, // per sendWindow ('1h')
		sendsPerIp: 20,
		failuresPerAddress: 10, // per failureWindow ('24h'), across codes
		failuresPerIp: 50,
	},
});
```

Over a limit the answer is `429 too_many_attempts` with `Retry-After`.

## Password reset: `passwordReset()`

```typescript
import { passwordReset } from '@maxal_studio/kratosjs';

methods: [
	password(),
	passwordReset({
		send: msg => {
			if (msg.kind === 'password_reset') {
				const link = `https://example.com/admin/login?reset_token=${msg.token}&email=${encodeURIComponent(msg.to)}`;
				return mailer.send({ to: msg.to, subject: 'Reset your password', text: link });
			}
			if (msg.kind === 'password_changed')
				return mailer.send({ to: msg.to, subject: 'Your password was changed', text: '…' });
			if (msg.kind === 'email_change')
				return mailer.send({ to: msg.to, subject: 'Confirm your new email', text: msg.token });
			if (msg.kind === 'email_changed')
				return mailer.send({ to: msg.to, subject: 'Your email was changed', text: msg.newEmail });
		},
	}),
];
```

1. `POST /auth/password-reset` `{ email }` → `{ status: 'sent' }` (always). A user gets a
   `password_reset` message with a 40-character token.
2. `POST /auth/password-reset/confirm` `{ email, token, password }` → `{ status: 'reset' }`.
   The password is hashed (bcrypt cost 12), **every session and token of the user is revoked**,
   and a `password_changed` message goes to the user. A wrong or used token is
   `400 invalid_reset_token`; a short password `400 password_too_short`.

The admin login page shows "Forgot your password?" and handles links that open it with
`?reset_token=…&email=…`. Options: `ttl` (`'30m'`, at most 30 minutes), `minLength` (8), `cost`
(12), `maxAttempts` (5), `limits`, `emailChange` (`true`), `guards`, `name`. `passwordReset()`
is not a sign-in method (it has no login button); the user source must have `setPasswordHash`
(`entityUsers()` has it).

## Changing the email address

With `passwordReset()` (unless `emailChange: false`), a signed-in user changes their email in
two steps:

1. `POST /auth/email-change` `{ email }` needs a [recent confirmation](/authentication/step-up)
   (`email.change`) and mails an `email_change` token to the **new** address. A taken address
   gets the same answer and no mail.
2. `POST /auth/email-change/confirm` `{ email, token }` sets the email, mails `email_changed` to
   the **old** address, and gives the session a new id (`{ status: 'changed', csrfToken }`).

Events: `password_reset_requested`, `password_reset_failed`, `password_reset_completed`,
`email_change_requested`, `email_changed` (ids only).

## Next Steps

- [Step-up (confirm it's you)](/authentication/step-up)
- [OAuth](/authentication/oauth)
