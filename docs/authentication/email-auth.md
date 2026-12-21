---
title: Email Auth
---

# Email & Password Sign-in

Email and password is the **default** sign-in method, `password()`. With a user source that
reads your user entity, the minimal setup is:

```typescript
import { Panel, entityUsers } from '@maxal_studio/kratosjs';
import { User } from './entities/User';

const panel = Panel.make('admin')
	.orm(/* ... */)
	.resources([UserResource])
	.auth({
		secret: process.env.AUTH_SECRET!,
		users: { default: entityUsers({ entity: User }) },
		// methods: [password()] is the default
	});
```

The admin login page posts `{ provider: 'password', email, password }` to `POST /auth/login`
(`'email'`, the 4.x name, still works). On success the session cookie is set and the answer is
`{ status: 'authenticated', user, csrfToken }`.

What `password()` does:

- **Looks the email up case-insensitively** (`Ada@Example.com` finds `ada@example.com`), and
  loads the password field even when the entity marks it `lazy: true`.
- **Checks the bcrypt hash.** An unknown email is checked against a dummy hash, so the answer
  takes as long and doesn't reveal which emails have accounts. Wrong email or password:
  `401 { code: 'invalid_credentials' }`.
- **Refuses a password over 72 bytes** (`400 { code: 'password_too_long' }`): bcrypt reads
  only the first 72, so a longer one would be accepted with any ending.
- **Rehashes old hashes**: new hashes use cost 12; a stored hash of a lower cost is replaced
  on the next good sign-in.
- **Limits failed attempts** per email and per IP (see
  [Sign-in attempt limits](/authentication/overview#sign-in-attempt-limits)), then runs
  `canSignIn`, the [login hooks and challenges](/authentication/extending-login) and creates the
  session.

## Field names

The defaults assume these properties on the user entity: `email`, `password`, `firstname`,
`lastname`, `profileMediaImage`, `role`. Map any that differ with `fields`:

```typescript
entityUsers({
	entity: User,
	fields: { image: 'avatar', firstname: 'givenName', lastname: 'familyName' },
});
```

## Customizing the returned user

To expose extra columns or reshape the user returned to the client, use `extendUser` /
`serializeUser` on the user source. They apply to every sign-in method, so they're documented
once in [Customizing the returned user](/authentication/overview#customizing-the-returned-user).

## Overriding the defaults

**Cost and limits**: pass them to the method.

```typescript
import { entityUsers, password } from '@maxal_studio/kratosjs';

panel.auth({
	secret: process.env.AUTH_SECRET!,
	users: { default: entityUsers({ entity: User }) },
	methods: [password({ cost: 13, limits: { perIdentifier: 5, windowSeconds: 900 } })],
});
```

**Custom password verifier** (a hash that is not bcrypt): pass `verifyPassword` to the user
source. No rehashing happens then.

```typescript
entityUsers({ entity: User, verifyPassword: async (plain, hash) => myCompare(plain, hash) });
```

**Custom credential check** (an external identity store, say): `validateCredentials` replaces
both the lookup and the check. Return the raw user, or `null`. The 72-byte rule, the attempt
limits, `canSignIn` and the challenges still apply.

```typescript
password({
	validateCredentials: async (email, plain) => {
		const user = await directory.authenticate(email, plain); // your own service
		return user ? panel.getEm().findOne(User, { externalId: user.id }) : null;
	},
});
```

**Custom user lookup by id** (used on every request): `findById` returns the raw entity; the
default is a primary-key `findOne` that works with numeric, UUID, string and ObjectId keys.

```typescript
entityUsers({
	entity: User,
	findById: async (id, { getEm }) => getEm().findOne(User, { id, deletedAt: null }),
});
```

**Another way to sign in**: write a sign-in method with `defineSignInMethod` (see
[Custom sign-in methods](/authentication/extending-login#custom-sign-in-methods)).

## Password hashing

Core exports `hashPassword` / `verifyPassword` (bcrypt-compatible `$2b$` hashes), so apps
don't need their own bcrypt dependency. Use `hashPassword` when creating or seeding users:

```typescript
import { hashPassword } from '@maxal_studio/kratosjs';

em.create(User, { email, password: await hashPassword(plainPassword) /* ... */ });
```

`hashPassword` uses cost 12 by default (pass a second argument to change it) and throws on a
password over 72 bytes. Hashes made with a lower cost, by 4.x for instance, keep working and
are upgraded at sign-in.

## Seeding an admin user

```typescript
// src/seedAdminUser.ts
import { hashPassword, type Panel } from '@maxal_studio/kratosjs';
import { User } from './entities/User';

export async function seedAdminUser(panel: Panel, email: string, password: string): Promise<void> {
	const em = panel.getOrm().em.fork();
	if (await em.findOne(User, { email })) return;

	em.create(User, {
		firstname: 'Admin',
		email: email.toLowerCase(),
		password: await hashPassword(password),
		active: true,
		createdAt: new Date(),
	});
	await em.flush();
}
```

Use `panel.getOrm().em.fork()` for seeding outside the HTTP request context. Take the
password from the environment, never from the code.

## Next Steps

- [Extending the Login Flow](./extending-login.md) - hooks, custom methods, two-factor
- [Authentication Overview](./overview.md) - sessions, guards, tokens and protected routes
