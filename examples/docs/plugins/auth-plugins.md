---
title: Auth Challenge Plugins
---

# Auth Challenge Plugins

An auth challenge plugin adds a verification step to the login flow — like two‑factor
authentication — using only the public extension surface. It needs two halves:

1. **Server**: register an `AuthChallengeProvider` (and, usually, enrollment routes + a
   side entity to store state).
2. **Client**: register a UI component under `authChallenges` keyed by the same challenge
   `type`. The host `LoginPage` renders it when the server returns that challenge.

Core knows nothing about the specific challenge — see
[Extending the Login Flow](/authentication/extending-login) for the mechanism. The worked
example below is `@maxal_studio/kratosjs-plugin-2fa`, a published plugin you can install as
is (see [Official Plugins](/plugins/official#two-factor-authentication)).

## Server: register the challenge

```ts
import { Plugin, Panel, AuthUser, AuthHookContext, adminRoute } from '@maxal_studio/kratosjs';

export class TwoFactorPlugin extends Plugin {
	getName() {
		return '2fa';
	}

	register(panel: Panel): void {
		// Store the secret on a side entity keyed by userId — never modify the host User.
		panel.registerEntities([
			/* UserTwoFactor */
		]);
		panel.registerMigrations([
			/* CreateUserTwoFactor (SQL only) */
		]);

		panel.registerAuthChallenge({
			type: '2fa-totp',
			isRequired: async (user: AuthUser, ctx: AuthHookContext) => {
				const record = await findSecret(ctx.getEm(), user.id);
				return !!record && record.enabled;
			},
			verify: async (user, payload, ctx) => {
				const record = await findSecret(ctx.getEm(), user.id);
				const code = (payload as { code?: string })?.code;
				return !!record && typeof code === 'string' && verifyTotp(code, record.secret);
			},
			getChallengeData: () => ({}), // nothing sensitive
		});

		// Enrollment routes. `adminRoute(panel)` applies the base path + auth middleware,
		// so these run only for an authenticated user (req.authUser) — with the
		// request-scoped ORM context available. (`registerRoute` is the deprecated alias.)
		panel.route('post', '/auth/2fa/setup', adminRoute(panel), (req, reply) => {
			/* 409 while 2FA is on; otherwise return a new secret + QR */
		});
		panel.route('post', '/auth/2fa/enable', adminRoute(panel), (req, reply) => {
			/* verify + enable */
		});
		panel.route('post', '/auth/2fa/disable', adminRoute(panel), (req, reply) => {
			/* verify a current code, then remove */
		});
	}
}
```

Key rules:

- Register the challenge **after** `panel.auth(...)` (the plugin's `register()` runs during
  `panel.start()`, which is after `auth()`).
- The challenge runs for every sign-in method of the guard (a method cannot skip it), on a
  pending sign-in that core keeps in its store: the plugin keeps no sign-in state of its own.
  `ctx.guard` tells `isRequired` which guard the user signs into.
- Never send the secret to the client from `getChallengeData`.
- Changing or removing an active factor needs proof of that factor (a current code), not just
  a signed-in session: refuse a new setup while one is active, and require a code to turn it
  off. Otherwise a stolen session can replace the user's authenticator.
- Setting a factor up, turning it off and replacing its backup codes also need a recent sign-in
  or confirmation: call `panel.auth().assertFreshAuth(req, '2fa.setup')` (or `'2fa.disable'`,
  `'2fa.regenerate'`) before checking the code, so a refused request does not use the code up.
- Count wrong codes on core's budget, one per user per factor, shared with sign-in and
  `POST /auth/confirm`: `panel.auth().factors.reserve(...)` **before** checking the code (it
  answers the seconds to wait, or null), then `succeeded(...)` on a right code (`'totp'`, the
  user source, the user id); a wrong code is already counted. `reserve` is one atomic count, so
  of many requests sent at once at most the budget's worth are checked; `blocked(...)` then
  `failed(...)` lets every parallel guess through. `release(...)` gives an attempt back only when
  the code was not checked after all.
- Store challenge state on a side entity keyed by user id — the same convention the
  permissions plugin uses for its role relation. Do not patch the host `User` entity.

## Client: register the challenge UI

The plugin's `/client` entry exports a manifest. The challenge component receives
`AuthChallengeProps` and calls `onSubmit` with whatever payload the server's `verify`
expects.

```tsx
// src/client/TwoFactorChallenge.tsx
import { useState } from 'react';
import { Button, Input, Label, ErrorAlert, type AuthChallengeProps } from '@maxal_studio/kratosjs-react';

export function TwoFactorChallenge({ onSubmit, onCancel, error, errorCode, submitting }: AuthChallengeProps) {
	const [code, setCode] = useState('');
	// An expired or locked step can't be retried: say so, and offer only "Back to sign in".
	const stepOver = errorCode === 'challenge_expired' || errorCode === 'challenge_locked';
	return (
		<form
			onSubmit={e => {
				e.preventDefault();
				onSubmit({ code: code.replace(/\s/g, '') });
			}}>
			{error && <ErrorAlert message={error} />}
			<Label htmlFor="code" required>
				Authentication code
			</Label>
			<Input
				id="code"
				value={code}
				onChange={e => setCode(e.target.value)}
				inputMode="numeric"
				autoComplete="one-time-code"
				invalid={!!error && !stepOver}
			/>
			<Button type="submit" loading={submitting} disabled={stepOver}>
				Verify
			</Button>
			<Button type="button" variant="ghost" onClick={onCancel}>
				Back to sign in
			</Button>
		</form>
	);
}
```

```ts
// src/client/index.ts
import { definePluginClient } from '@maxal_studio/kratosjs-react/plugin';
import { TwoFactorChallenge } from './TwoFactorChallenge';

export default definePluginClient({
	name: '2fa',
	authChallenges: { '2fa-totp': TwoFactorChallenge },
});
```

`AuthChallengeProps`:

| Prop                | Description                                                                                                                                                                                                 |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `data`              | Non‑secret data the server sent with the challenge.                                                                                                                                                         |
| `onSubmit(payload)` | Submit the user's response; resolves when verified.                                                                                                                                                         |
| `onCancel()`        | Abandon the challenge and return to the login form.                                                                                                                                                         |
| `error`             | Verification error to display, if any.                                                                                                                                                                      |
| `errorCode`         | The error's code: `challenge_expired` or `challenge_locked` (the step is over: offer only "Back to sign in"), `too_many_attempts` (wait; the message says how long), anything else a wrong answer to retry. |
| `submitting`        | Whether a verification request is in flight.                                                                                                                                                                |

Don't disable the submit button until the answer looks complete, and don't set `maxLength`
on a code field: a pasted `123 456` gets cut. Check the answer on submit and say what is
missing at the field.

## Confirming with the factor (step-up)

Register the factor as a confirm method too, so `POST /auth/confirm` and
`requireFreshAuth(panel, { methods: ['totp'] })` can use it:

```ts
panel.registerConfirmMethod({
	name: 'totp',
	challengeTypes: ['2fa-totp'], // that sign-in step counts as a confirmation and shares the budget
	isAvailable: async user => !!(await findSecret(panel.getEm().fork(), user.id))?.enabled,
	verify: async (user, payload) => checkTotpOnly(user.id, (payload as { code?: string })?.code),
});
```

The admin panel's confirm dialog renders the challenge's client component (the one for
`'2fa-totp'`) **without `data`**: show backup or recovery options only when the sign-in step
sends them in its data (the 2FA plugin sends `{ recovery: true }`), and refuse them in
`verify`: a one-time recovery code is a way back in, not proof for step-up.

For the same reason, a sign-in step answered with a recovery code should not make the session
fresh for the factor. The step's `verify` can answer a `ChallengeVerdict` instead of `true`:

```ts
verify: async (user, payload, ctx) => {
	const code = (payload as { code?: string })?.code ?? '';
	if (await useRecoveryCode(user.id, code)) return { passed: true, confirms: 'recovery' }; // stamps 'recovery', not 'totp'
	return checkTotpOnly(user.id, code); // true stamps the confirm method ('totp')
},
```

`confirms: false` stamps nothing; the name of another confirm method (`'password'`) is never
stamped. The 2FA plugin does this: after a recovery-code sign-in,
`requireFreshAuth(panel, { methods: ['totp'] })` still asks for a code.

## Wiring it into an app

```ts
// server
import { TwoFactorPlugin } from '@maxal_studio/kratosjs-plugin-2fa';
panel
	.auth({
		/* ... */
	})
	.plugins([new TwoFactorPlugin({ issuer: 'My App', encryptionKey: process.env.TWO_FACTOR_KEY })]);
```

```ts
// client (admin entry)
import { mountAdminPanel } from '@maxal_studio/kratosjs-react';
import twoFactorClient from '@maxal_studio/kratosjs-plugin-2fa/client';

mountAdminPanel({ plugins: [twoFactorClient] });
```

That is the entire contract. A different challenge (email code, captcha, SMS) is another
`AuthChallengeProvider` + client component — no core changes required.

## Self-service enrollment page

A challenge is only useful if users can turn it on. A plugin can ship its own settings page
the same way any plugin does — a server `Page` that renders a custom block, plus the block's
client component (see [Creating Plugins](/plugins/creating-plugins) and
[Custom Components](/plugins/custom-components)).

The 2FA plugin registers a **"Two-factor authentication"** page under a **Security** navigation group:

```ts
// server: a Page returning a custom block
export class TwoFactorPage extends Page {
  static slug = '2fa';
  static label = 'Two-factor authentication';
  static navigationGroup = 'Security';
  static async blocks() { return [TwoFactorSetupBlock.make().columns(12)]; }
}

// in the plugin's register(panel):
panel.registerCustomBlock('two-factor-setup');
panel.registerPage(TwoFactorPage);
panel.route('get', '/auth/2fa/status', adminRoute(panel), (req, reply) => /* { enabled } for req.authUser */);
```

The block's client component calls the same authenticated `/auth/2fa/*` routes to enroll
(scan QR + confirm a code), report status, and disable — registered in the client manifest's
`blocks`, exactly like any custom block. Call them with `authenticatedFetch(url, options,
apiBaseUrl)` from `@maxal_studio/kratosjs-react`: it sends the session's CSRF token
(`X-Kratos-CSRF`) on writes, which a plain `fetch` would leave out (`419 csrf_mismatch`).
