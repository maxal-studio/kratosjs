---
title: Navigation Badges
---

# Navigation Badges

You can show a **badge** (e.g. a count or label) next to a resource or page in the sidebar. Badges are loaded from the **GET /meta/badges** endpoint and can include an optional **color**. A closed group shows a dot for the badges inside (see [Navigation](./navigation.md)).

## Defining a badge on a resource

Implement the optional static method **`getNavigationBadge()`** on your resource class. It can be async and has access to the request context via `getRequestContext()` from `RequestContextStorage`. Return an object with **`value`** (string or number) and optional **`color`**, or `null` to hide the badge.

### Return type

- **`value`**: The text or number shown in the badge (e.g. a count, or a label like `"New"`).
- **`color`** (optional): Either a semantic name or a CSS color.
    - Semantic names: `'blue'`, `'green'`, `'red'`, `'yellow'`, `'gray'` (mapped to Tailwind styles in the frontend).
    - Or any CSS color (e.g. `'#3b82f6'`, `'rgb(59, 130, 246)'`) for custom styling.

### Example: count of active users

```typescript
import { BaseResource, type NavigationBadge } from '@maxal_studio/kratosjs';
import { User } from '../entities/User';

export class UserResource extends BaseResource {
	static slug = 'users';
	static entity = User;
	static label = 'User';
	static pluralLabel = 'Users';
	static icon = 'Users';
	static navigationGroup = 'User Management';
	static navigationSort = 1;

	/**
	 * Navigation badge: count of active users with optional color
	 */
	static async getNavigationBadge(): Promise<NavigationBadge | null> {
		const em = this.getPanel().getEm();
		const value = await em.count(this.entity, { active: true });
		return { value, color: 'blue' };
	}

	// ... form(), table(), etc.
}
```

The sidebar will show the badge to the right of the resource label (e.g. **Users** with a blue pill showing the count).

### Example: custom color

```typescript
static async getNavigationBadge(): Promise<NavigationBadge | null> {
	const em = this.getPanel().getEm();
	const count = await em.count(this.entity, { status: 'pending' });
	if (count === 0) return null;
	return { value: count, color: 'red' };  // or color: '#ef4444'
}
```

### Example: text label instead of a number

```typescript
static async getNavigationBadge(): Promise<NavigationBadge | null> {
	const em = this.getPanel().getEm();
	const count = await em.count(this.entity, { seen: false });
	return count > 0 ? { value: 'New', color: 'green' } : null;
}
```

## Pages

Pages support the same API. Add **`getNavigationBadge()`** to your page class:

```typescript
import { Page, type NavigationBadge } from '@maxal_studio/kratosjs';

export class DashboardPage extends Page {
	static slug = 'dashboard';
	static label = 'Dashboard';
	static icon = 'LayoutDashboard';

	static async getNavigationBadge(): Promise<NavigationBadge | null> {
		// e.g. fetch count from API or getRequestContext()
		return { value: 3, color: 'yellow' };
	}

	static async blocks() {
		return [
			/* ... */
		];
	}
}
```

## How badges are loaded

- **Initial load**: The admin panel fetches **/meta** and **/meta/badges** in parallel, then merges badge values (and colors) into the sidebar data.
- **After a change**: After create, update, delete, or an action that returns `refreshBadges`, the admin asks for the badges again. From your own route, send the response header **`X-KratosJs-Refresh-Badges: true`**.
- **When the user comes back**: Badges older than a minute are asked for again when the browser window or tab comes to the front.
- **On a timer**, if you ask for it (see [Keeping badges up to date](#keeping-badges-up-to-date)).

- **Only some badges**: `GET /meta/badges?resources=orders,users&pages=inbox` answers just those
  (an empty list, `pages=`, answers none of that kind).

A badge that throws is left out and logged; the other badges are shown.

Building the badge answer builds no form or table (only the navigation the user sees), and the
badges run in parallel.

## Keeping badges up to date

For a panel that stays open all day, ask for the badges every few minutes:

```typescript
panel.navigation({ badgesEvery: 300 }); // seconds; from 30 up to a day
```

Only a page that can be seen asks. Such a request does not count as activity of the user: a session still ends after its idle time.

An action can name the resources and pages whose badges it changed, so that only these are asked for:

```typescript
static actions(): Record<string, ActionHandler> {
	return {
		approve: async ({ records, em }) => {
			// ...
			return { message: 'Approved', refreshBadges: ['refunds', 'inbox'] };
		},
	};
}
```

`refreshBadges: true` asks for all of them.

## Caching a badge

A badge is computed on every `/meta/badges` request, and the admin client asks again after every
save. For a badge that runs a costly query, set **`navigationBadgeTtl`** (seconds) on the resource
or page: its badge is kept per user and locale for that long.

```typescript
export class OrderResource extends BaseResource {
	static navigationBadgeTtl = 30;

	static async getNavigationBadge(): Promise<NavigationBadge | null> {
		const count = await this.getPanel().getEm().count(this.entity, { status: 'pending' });
		return count > 0 ? { value: count, color: 'red' } : null;
	}
}
```

A create, update or delete of that resource through the panel (also a relation record created
under it) drops its cached badge at once, so the refresh after a save shows the new value; an
action drops its resource's badge, those it names in `refreshBadges`, or every cached badge when it returns `refreshBadges: true`.
A badge that counts **other** resources' records follows their changes within its TTL; after
writes your own code makes, call `panel.invalidateNavigationBadges(slug)` (or without a slug for
all) when the badge must update at once. The cache is per server process. With several of them, the user who made a change
sees it at once whichever process answers next; other users see it within the TTL.

No changes are required on the frontend for a new resource or page badge; defining **`getNavigationBadge()`** on the backend is enough.

## Type import

Use the **`NavigationBadge`** type for the return type of `getNavigationBadge()`:

```typescript
import type { NavigationBadge } from '@maxal_studio/kratosjs';

static async getNavigationBadge(): Promise<NavigationBadge | null> {
	// ...
}
```

## Summary

| Item        | Description                                                                                    |
| ----------- | ---------------------------------------------------------------------------------------------- |
| **Method**  | Optional `static getNavigationBadge?(): Promise<NavigationBadge \| null \| undefined>`         |
| **Return**  | `{ value: string \| number; color?: string }` or `null`                                        |
| **Color**   | Semantic: `'blue'`, `'green'`, `'red'`, `'yellow'`, `'gray'` — or any CSS color                |
| **Context** | Use `getRequestContext()` from `RequestContextStorage` if you need the current user or request |
| **Cache**   | Optional `static navigationBadgeTtl = seconds` (per user and locale, dropped on writes)        |
