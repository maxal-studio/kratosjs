# Navigation: find a menu, fold the groups (5.6.0)

Asked by the owner while using an admin with about 60 pages in several groups:

1. The search at the top also finds entries of the menu on the left.
2. The menu's groups can be folded, with an option for all of them, or for each one, to be folded at first.

## Rules it must keep

- The search shows what the sidebar shows and nothing more: the entries of `/meta` after `authorize()` and the plugin's
  `metadataFilter`, without `hidden` ones. No new endpoint, no new access check.
- `/meta` names no group the user can't see.
- Works by keyboard and with a screen reader. Works when no resource is globally searchable (then nothing is sent to the server).
- No new dependency. No breaking change.

## Server (core)

- `static navigationKeywords?: string[]` on `BaseResource` (with `getNavigationKeywords()`) and on `Page`: extra words the
  search finds the entry by. In `/meta` as `navigationKeywords`, only when set.
- `panel.navigation(options | () => options)`. The function form runs for each request, so names from `t()` match the
  request's language. The last call wins.

    ```ts
    panel.navigation({
    	collapsed: true, // every group is closed at first (default false)
    	groups: { Shop: { collapsed: false }, Logs: { collapsed: true } }, // by the name in navigationGroup
    });
    ```

- `/meta` answers `navigation: { collapsedGroups: string[] }`: the names of the groups **in this user's answer** that start
  closed. Computed after `metadataFilter`, from what is left. Left out when empty.
- Outside production, a `groups` name that no resource or page has is logged once (a typo does nothing otherwise).

## Admin (kratosjs-react)

- New `src/navigation/navigation.ts`, pure and tested: `navigationElements(resources, pages)` (the order the sidebar shows today,
  moved out of `Sidebar.tsx`) and `searchNavigation(elements, query)`.
- Matching: in the browser, at once, no debounce. Lower case, without diacritics (`e` finds `ë`). Every word typed must be in the
  label, singular label, group, a keyword or the slug. Rank: label starts with it, a word of the label starts with it, label
  contains it, keyword, group, slug; then sidebar order. At most 8.
- `GlobalSearch`: a "Pages" section above the records. The first result is selected, so Enter opens it. Records arrive
  later below and don't move the selection. An answer that comes after a newer query is dropped (today it can overwrite). A
  failed search says so (today it says "no results"). Texts that are still English literals get keys. Opening a page closes open
  drawers. Input is a `combobox` with a `listbox`, focus stays in the palette and goes back where it was; Escape goes through
  `useEscape`, so only the palette closes.
- The search button is shown whenever the sidebar has an entry or records can be searched.
- Sidebar entries become real links (`<a href>`): open in a new tab, copy the address.
- Groups: the heading is a button with `aria-expanded`/`aria-controls` and a chevron.
    - What the person chose is kept in `localStorage`, by panel id and user id, as group name → open/closed; only choices are
      stored, so a changed default still reaches everyone who did not choose. Broken or blocked storage: the defaults.
    - Opening a page opens its group; at most one group is open for that reason alone. The heading stays an ordinary toggle: a
      user may close the open page's group, and its heading then shows that the page is inside. (The review found a heading that
      does nothing confusing, and groups that pile up open worse.)
    - A closed group with a badge inside shows a dot, in the most urgent colour (red, yellow, own colour, blue, green, gray), and its
      accessible name lists them ("Refunds: 3"). A badge of `0` counts as none.
- After a change of page the active entry is scrolled into view in the sidebar.
- A language change changes group names, so the choice is per name; a group renamed or in another language starts with its default.

## Not in this version

A choice kept on the server for all of a person's devices (columns and layout are in the browser too), nested groups, recent pages.

## Tests

- Core: collapsedGroups by option, per group, function form with a locale, not for groups filtered away or before sign-in; keywords in
  `/meta`; the warning.
- Admin: matching and ranking; search without global search sends no request; hidden entries not found; late answers dropped; keyboard;
  groups open, close, remembered per user, active group open, dot; links have an href with the panel's base path.
- Browser: an app with about 60 entries, dark and light, narrow and wide.

## Docs

New page `docs/resources/navigation.md` (groups, order, folding, keywords, badges link), sidebar entry, tables in resources and pages
overview, `docs/modules/panel.md`, `resource.md`, `pkg-react.md`, skill (`resources.md`, `pages.md`, panel options), CLI template if it
sets navigation, CHANGELOG 5.6.0.

## Changed by the review

- The selection is kept by key, records carry the text they were searched for, so a late answer is never shown for a newer text.
- ⌘K opens above record views only, not above a form or a question.
- A page opened from the search first closes the drawers and puts the address back, so Back returns to the page.
- Group names are looked up in a `Map` (a group called "constructor" crashed the sidebar).
- `/meta` also leaves out pages that the `pageAccessCheck` hook refuses, and `globalSearchAvailable` counts only the user's resources.
