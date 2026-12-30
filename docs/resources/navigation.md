---
title: Navigation
---

# Navigation

Every resource and page a user may open has an entry in the sidebar. This page is about finding an entry among many:
groups, their order, folding them, and the search.

## Groups and order

```typescript
export class OrderResource extends BaseResource {
	static slug = 'orders';
	static label = 'Order';
	static pluralLabel = 'Orders';
	static icon = 'ShoppingCart';
	static navigationGroup = 'Shop'; // the heading it is listed under
	static navigationSort = 10; // the lowest first
}
```

Pages take the same properties. Entries without a number come after those with one, by name. A group stands where its first entry would. An entry without a group stands alone, and
`static hidden = true` keeps an entry out of the sidebar and the search (its page can still be opened by its address).

## Folding groups

A click on a group's heading closes or opens it (Enter or Space on the keyboard). The browser remembers it for each user
and panel. By default every group is open at first; `panel.navigation()` changes that:

```typescript
panel.navigation({
	collapsed: true, // every group is closed at first
	groups: { Shop: { collapsed: false } }, // but this one is open
});
```

Leave `collapsed` out to close only some: `panel.navigation({ groups: { Logs: { collapsed: true } } })`. The names are those
in `navigationGroup`; outside production a name no resource or page has is logged as a warning.

- What a user chose wins over these defaults. A changed default reaches everyone who did not choose otherwise.
- Opening a page opens its group, wherever the page was opened from.
- A closed group with a [badge](./navigation-badges.md) inside shows a dot in the most urgent colour (red, yellow, a colour
  of your own, blue, green, gray). Its tooltip names the entries.

With [translated](../i18n/backend.md) group names give a function: it runs for each request, so `t()` answers in the user's language.

```typescript
panel.navigation(() => ({ groups: { [t('app:nav.logs')]: { collapsed: true } } }));
```

## Badges

An entry can show a count or a label (see [Navigation Badges](./navigation-badges.md)). `panel.navigation({ badgesEvery: 300 })`
asks for them again every five minutes while the page is visible.

## Search

The search at the top (⌘K or Ctrl+K) finds entries of the sidebar as well as records. Pages come first and appear while
typing; Enter opens the selected result, the arrow keys choose another. It finds an entry by its label, its group and its
slug, in any order of the words, without regard to case or accents: `shop ref` finds Refunds in the group Shop.

Name other words people look for with `navigationKeywords`, on a resource or page:

```typescript
export class RefundResource extends BaseResource {
	static slug = 'refunds';
	static navigationKeywords = ['chargeback', 'money back'];
}
```

The search shows what the sidebar shows and nothing more: an entry the user may not open is not in it, and its keywords
are not sent to the browser. Records are found by their
[`globallySearchableAttributes`](./creating-resources.md); without a searchable resource the search finds pages only.
