# Relations, tabs, badges and cell links (5.6.0)

Seven requests from the first large admin on KratosJs, which wants to show what waits for people. In the order of need.

Rules: no new dependency, no breaking change (an app that sets nothing new sees the same), access checks stay on the
server, everything works with several instances behind a load balancer.

## 1. A relation's list uses `localKey`

`listRelated` filters `foreignKey` by the parent's record id; `localKey` counts only when a record is added.

- `RelationController.handleRelationData` already loads and authorizes the parent. It passes
  `parentValue: parentRecord[localKey]` in `RelationQueryParams`, beside `parentId` (hooks keep reading that). `Resource.listRelated`
  puts both back after the hooks, as `parentId` today.
- Adapter: `'parentValue' in params` → `foreignKey` = that value, or `[]` (matches nothing) for `null`/`undefined`. Else as today.
  So the hooks, `dataFilter` and `onRead` run the same for an empty list.
- A `localKey` that is no property of the parent (a mistake that had no effect until now): the record id is used as before, with one
  warning per relation in the log. How to tell: the adapter's metadata (a small `hasField?(name)` on `DataAdapter`, optional).
- Adding a record: a parent whose `localKey` value is empty gets 400 (`core:relation.no_key`). Today the server then stored the record id
  in a column that means something else.
- `localKey` on a masked field stays refused at start.

## 2. `readOnly` and `headerActions` in a relation's entry

- `readOnly: true`: `POST …/relations/:name` answers 403; `/relations` carries the flag; the panel shows no "Add", no edit, delete, bulk delete
  and no editable cells in that table. The related resource's own row and bulk actions stay. The related resource's own routes are
  not changed: who may edit a payout there may still do so by opening it. The docs say so and point to the resource's own rights.
- `headerActions: false`: the related table's header actions are not shown.

## 3. `tab` in a relation's entry

`tab?: string | null`: the tab the related table opens on, `null` for "All". Unset: the table's own default. A key the user's table does
not have: the table's own default. New prop `initialTab` on `TableRenderer`.

## 4. Tabs by key, and the list's state in the address

- The browser sends `tab: 'late'` with the list, widget and export requests. `sanitizeListQuery` finds the tab in the table the user sees and
  takes its rules (as `queryBuilders.__activeTab`, so nothing after it changes). Rules may hold `new Date()`: they are never compared.
- An unknown key answers 400 with code `tab_unknown` and a text that says to reload. Open pages from before the update still send
  `__activeTab` with rules; that stays accepted, and the schema keeps the rules.
- Address of a resource's list page: `?tab=late&page=3&sort=-createdAt&filter.status=open`. `tab=` (empty) is "All" when the table has a default
  tab. Only what differs from the table's defaults is written. A filter value is text; anything else, and text that would read as something
  else, is JSON (`filter.created={"from":"2026-01-01"}`).
- **Not in the address: the search text and query-builder rules.** They often hold personal data (an email), and addresses end up in server
  logs and histories. A reload loses them, as today.
- Reading: names the table does not have are ignored; the server checks the rest as always. `filter.*` in the address replaces the filters'
  defaults.
- Writing: `replaceState` with the current `history.state`, so Back leaves the list instead of undoing filters. The list page remembers its
  last address; closing a record restores it (`restorePageUrl`). A navigation to the same page with another address (a dashboard line, the menu)
  starts the table again from that address.
- Relation tables and table blocks don't touch the address.
- `deeplink({ resource: 'refunds', tab: 'late' })` opens the list on a tab.

## 5. Fresh badges

- When the window comes to the front (`visibilitychange` to visible, `focus`), badges older than 60 seconds are asked for again.
- `panel.navigation({ badgesEvery: '5m' })` (or seconds, at least 30): also at that interval, only while the page is visible. In `/meta` as
  `navigation.badgesEvery` (seconds).
- **An interval must not keep a session alive.** Those requests carry `X-KratosJs-Background: 1`; the auth service then does not extend the idle
  time. The header can only make a session shorter, so it needs no trust. An expired session ends as with any request.
- Spread: the interval starts at a random part of itself, so many open panels don't ask at once.

## 6. One failing badge, and naming what changed

- Each badge on its own: an error is logged with the slug and answers `null`.
- `refreshBadges: true | string[]`: slugs of resources and pages. The server drops only their cached badges (and the action's own resource), sends
  `X-KratosJs-Refresh-Badges: refunds,payouts`, and the browser asks for `?resources=…&pages=…` and merges the answer.
- A slug that does not match `[A-Za-z0-9_-]+` is left out of the header.

## 7. Links in cells without a function

- `deeplink({ resource: 'games', idField: 'gameRow', edit? })`. `idField` may be a path (`game.id`).
- The server computes the ids: a row carries `__links: { [column]: id }`, from the stored row after `dataFilter` and before masks and formatters.
  So the field needs no column, no `extraFields`, and a formatted column doesn't break the link. `listedFields` reads the field too.
  A row without a value shows plain text. A masked `idField` is refused at start.
- **Hidden from people who can't open the target**: the table's schema answer drops `deeplink` when the user may not view that resource
  (`checkOperationAccess` 'read') or page (`pageAccessCheck`), and so `__links` is not sent. For every kind of deeplink. The text of the cell stays.
- The link gets a real address, so it opens in a new tab.

## Tests

Core: relation list by `localKey` (a value, null, unknown, forged by a hook), 403 on a read-only relation, tab by key (unknown, hidden by
`tableSchemaFilter`, a rule with today's date, export and widgets), background requests don't extend a session, one failing badge, named
refresh, links (path, formatted, masked, refused target). Admin: address round trip, back and close, relation props, badge timing, links.

## Docs

`relations.md`, `tabs.md`, `navigation-badges.md`, `navigation.md`, `text-column.md`, `image-column.md`, `actions.md`, module docs, skill, changelog.

## Decisions after the review

1. `localKey` that is the parent's primary key (unset, `id`, `_id` or its real name): nothing changes, the list filters by the id
   as before. Only another `localKey` uses the parent's value, converted to the foreign key's type.
2. A `localKey` value of `null`: no rows, adding is refused (400). A known property that is missing from the record (hidden, lazy) is
   read from the entity; if it still cannot be read: no rows and one log line, never the record id. A loaded relation is reduced to its key.
3. `idField` paths select their first part; a bare key counts when the rest of the path is the target's primary key. A hidden or
   unknown field is refused at start.
4. One function decides which links a user may follow. The schema, the list and the relation answers use it, on the columns the user sees.
5. The address is read into the first state, not in an effect. It is written only while the list itself is open, and contains `tab`, `page`
   (not while a search or a rule is active, as those are not in it), `perPage` when changed, `sort`, and select, ternary and date filters;
   a custom filter only with `inUrl()`. A cleared default is written as `filter.x=`.
6. A `dataUrl()` table keeps getting the tab's rules (`__activeTab`), a resource's list gets the tab's key.
7. Read-only relations show plain values instead of editable cells.
8. `changed` badges are computed again for the asking user only; the header names only what the user sees.
9. `deeplink` takes exactly one of `id`, `idField` and `tab` (or none of them with `url`).
