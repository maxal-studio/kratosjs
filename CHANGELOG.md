# Changelog

## 5.6.1 (unreleased)

No action needed. **Update if some of your users may not see everything**: the first fix concerns 5.6.0 and older versions.

### Fixed

- **Security: the list of a relation sent fields that a `dataFilter` hook had taken out of the rows**, which is how the permissions plugin
  hides them. The resource's own list was right. It concerns what is not a column of the related table: `extraFields()` and the relations
  that `populate()` loads, and a value that a hook of your own blanks. The titles of global search leave such fields out now too.
- **A table with `grouping()` answered 500 on PostgreSQL.** It works there as on SQLite, MySQL and MongoDB.
- The table schema no longer names the metrics of a grouped table whose columns are hidden from the user.

## 5.6.0 (2027-01-01)

**Update if some of your users may not see everything**: the first two fixes close ways around the rights of a role, which are in 5.5.0 and
older too. Nothing in your code has to change for them, but look at the third fix if a relation of yours has a `localKey` other than the id.
The official plugins work unchanged; permissions 5.2.2 adds the fields of `view()` to its editor. Finding your way in a large admin, seven wishes of an app's
panel, and a check of the whole admin for ease of use: by keyboard, with a screen reader, in both themes, on a phone, in other
languages.

### Added

- **The search at the top finds pages too**: every entry of the sidebar by its label, group and slug, before the records and
  without waiting for the server. It is there also when no resource is globally searchable. Add more words with
  `static navigationKeywords = ['chargeback']` on a resource or page.
- **The sidebar's groups can be closed.** The browser remembers it for each user. `panel.navigation({ collapsed: true, groups: {
Shop: { collapsed: false } } })` says which are closed at first. A closed group with a badge inside shows a dot in its colour.
  See the new Navigation page.
- **Sidebar entries are links**: open one in a new tab, or copy its address. The browser tab is named after the page.
- **A form with changes asks before it closes**, and before the browser tab does. When the session ends while you type,
  the sign-in appears above the page and your input is still there afterwards.
- **A list keeps its tab, filters, sort and page in the address** (`/orders?tab=late&filter.status=open`), so a reload, Back
  and a link you send show the same rows. The search text, custom filters and query-builder rules are never in it;
  `filter.inUrl(false)` takes a filter out, `inUrl()` puts a custom one in.
- **Relations that only show: `readOnly: true`** in a `relations()` entry. No Add, edit or delete buttons, plain values instead of
  inputs, and the server refuses to add a record through it. `headerActions: false` hides the related table's header actions there,
  and `tab: 'open'` (or `null` for "All") says on which tab it opens.
- **A resource without a form has a page for its records**: "View" shows the columns of the table there, with their formatters, links and
  masks, instead of "No fields to display". `static view()` gives the page fields of its own, for any resource. Both follow what the
  user may see.
- **`TextBlock`** for pages: text with a title, a tone and a link.
- **`Action.submitLabel('Close now')`**: the button of an action's form. It has the action's label by default; before, every one said
  "Submit".
- **Dotted columns**: `TextColumn.make('author.name')` reads a populated relation.
- **Entities with a primary key of several properties** can be opened, edited, deleted and used in actions and relations. Their
  key is one text, `red~ann`, in addresses and in `__key`.
- **Links in cells by a field of the row: `deeplink({ resource: 'games', idField: 'game.id' })`.** The server reads the id, so it needs
  no column of its own. `deeplink({ resource: 'refunds', tab: 'late' })` opens a list on a tab. A link is shown only to a user who may
  open its target, and has a real address, so it can be opened in a new browser tab.
- **Sidebar badges stay up to date.** They are asked for again when the window comes to the front, and with
  `panel.navigation({ badgesEvery: 300 })` every five minutes while the page is visible, without keeping an idle session alive.
  An action can name what changed: `refreshBadges: ['refunds']`.
- Data adapters of your own: `isPrimaryKey`, `hasProperty`, `readProperty` and `isLoadedInLists` have defaults, so nothing needs to change.
  Overwrite them, and `relationKeyNames`, for `localKey` and `idField` on other fields. New with defaults too: `recordKey`,
  `toColumnValues` and `explainError`.
- Colour tokens for text: `--kratos-accent-text`, `--kratos-danger-text`, `--kratos-success-text`, `--kratos-warning-text`.
  They have enough contrast on every surface; `--kratos-danger` and the others stay the colours of filled areas.

### Fixed

- **Security: the schema of a page was given to users who may not open it.** The list answered 403, but the form and table schemas did not: they
  told the names of columns, fields and actions, and the choices of filters and selects with `options(async …)`, which are often rows of
  the database. Both answer 403 now, before anything is looked up. A user who may create records but not read them still gets the form.
- **Security: a column hidden from a user could still be used to filter, sort and search**, which can give away its values. A filter, a
  query-builder constraint or default rule, and the default sort of a hidden column are no longer offered to that user, and are refused or
  ignored when sent: in lists, relations, exports and widgets, by any name of the field and through related records. The list
  still opens in its default order, which the server applies itself. A shown column no longer searches in a hidden one, nor sorts by its
  field. A related record in a row no longer carries the hidden field either (the salary of a `manager`) unless a column shows it there
  (`manager.salary`), nor does a record's title. A column that you declare `.hidden()` and the hook takes away is no longer in the rows. A filter on a field that is not a column stays,
  unless a hook hides the field in the form. Tabs stay as you wrote them, so check that none tells more than the user may
  see. It concerns apps with the permissions plugin or a `tableSchemaFilter` hook of their own.
- The search box is gone for a user who sees none of the columns it looks in; it found every row.
- **A relation whose `localKey` is not the id listed the wrong records.** It filtered by the parent's id, while a record added there
  got the value of `localKey`. Both use the parent's value now, converted to the type of the foreign key.
- **A relation's list left out the related table's own `queryBuilder()` rules.** They apply now, as in its own list: with a rule
  "not archived", archived records are gone from the relation too.
- **An empty number, date or relation in a form answered 500** on PostgreSQL (MySQL and SQLite stored a 0 or an empty text), and so did a
  number changed in one. Every value is now made what its column holds, and one that can't be answers 400 with its field: so do a value that is
  already taken and a related record that is gone. Deleting a record that others point to answers 409 `record_in_use`.
- **A column that a `tableSchemaFilter` hook takes away was still in the answers** of lists, relation lists and search when no
  `dataFilter` hook removed it too: as a field, through `extraFields`, inside a loaded relation, or as the title of the record.
  The permissions plugin removes a role's plain columns in both; what a dotted column showed stayed in the loaded relation.
- **A select without a placeholder sent its first option although nobody had chosen it**, and `required()` could not tell. It shows
  "Select..." now and sends an empty value.
- **`.color('danger')` on an action was black on the dark menu.** `danger`, `warning`, `success`, `primary` and `gray` are colours readable in
  both themes, also on header actions, which had none. CSS classes work as before.
- **Rows of an entity with a composite key sent their position as their key**, so a button could reach another record. A row without
  a key now has no buttons.
- **Fastify answered 414 to a key over 100 characters.** The limit is 2000 now. A key with `/`, `?` or `%` in it can be
  opened, on every adapter.
- **A malformed address (`/orders/%zz`) was answered by the web framework, not the panel**: without the security headers, with the address
  repeated or as an HTML page, and on Fastify also to clients outside `allowIps`; Koa passed the text on to the route. Every adapter answers 400
  `bad_address` now, and Fastify 414 `address_too_long` to a key over the limit, in the form of every other error.
- **"Discard your changes?" and other dangerous questions opened on the button that does it**, so Enter lost the input. They open on
  "Cancel".
- **The button of a form says "Create" or "Save"** instead of "Submit", and a message while typing names the field by its label, not by its key.
- A record without actions has no empty bar above it.
- **`Field.configureUsing` did not reach the forms of actions and page blocks.**
- **Smaller things on record pages and lists**: long values break instead of leaving the drawer, a bar with many actions wraps, `false` shows
  "No" and 0 shows 0, a filter without `label()` has its column's label, a `data:image/…` value is shown as a picture (not an SVG), "No
  records found" stands in the middle of what is seen, the menu of a row with many
  actions opens where there is room (it could run off the top of the window), and the first screen names the panel instead of KratosJs.
- **The rules of a tab were those of when the page was loaded.** A tab with `new Date()` in a rule showed yesterday's rows in a
  page left open. The page sends the tab's key now and the server applies the table's rules.
- **A badge that throws** no longer empties all of them: it is left out and logged.
- **With several server processes**, a badge with a TTL could show the old number to the user who had just changed it.
- **A number typed into an editable column was never saved**: the server answered 500. Text for a number property is now read
  as a number, in forms too, and other text answers 400 with the field.
- **`/meta` named pages that a `pageAccessCheck` hook refuses.** They could not be opened, but were listed.
- **One broken form took the whole admin down.** Its drawer now shows the error and can be closed.
- **Back in the browser** left the page and kept a record open above the wrong one. It closes the record now, and asks first when
  its form has changes.
- **Dates moved by a timezone.** A date-time picker showed a stored moment in UTC and saved the time typed as the server's; a day
  without a time could show as the day before. Moments are now shown and typed in the user's time and sent as moments, and a day
  stays that day. `DateTimePicker.timezone('America/New_York')`, which did nothing, now sets the timezone.
- **Forms lost input.** Text in the rich editor's HTML view, a tag typed but not confirmed, a form sent while a file uploads or
  after an upload that failed, an inline edit when the list was paged or reloaded. A colour field that was only looked at saved black.
  Reset left a tag being typed and a failed upload in the form.
- **Read-only fields that could be changed**: selects, tags, radio groups and checkboxes.
- **After a failed save** the form opens the tab, section or row with the first error and goes to the field. An error from the
  server stands at its field. A form or record that cannot be loaded says why and can be tried again.
- **By keyboard and screen reader**: row menus, selects, tags, sections, image previews, dates, sorting and dialogs. Escape closes one layer at a
  time, dialogs keep the focus and give it back, and every field, switch and picture has a name.
- **Tables**: the selection covers only rows on screen, so a bulk action no longer reaches rows of another page. Filters chosen but not
  applied one by one count when you press Done. "is one of" in a query builder sends a list, with choices to tick. The grid layout can be sorted.
  Links in cells have the link colour, the page size in use is among the choices, and the buttons at the end of a row share its colour.
- **Editable cells of a user who may not edit** show plain values. Before, they took input that the server refused.
- **Messages** stay while the pointer is on them, errors longer. Charts, badges, dangerous buttons and texts are readable in the dark theme.

## 5.5.0 (2026-12-29)

### Action needed

- **A disabled Repeater field that the form computes** (a line total set by `afterStateUpdated`) is no longer saved: mark it
  `.dehydrated()`, as outside a Repeater. See "locked fields in a Repeater" below.
- **A list outside its `minItems` or `maxItems`** is refused with a 400, also for requests that don't come from the admin.

Everything else works unchanged. The logging plugin 5.2.0 stores what a reveal's form asked for. Three plugins (logging 5.2.0, 2fa 5.0.2,
permissions 5.2.1) no longer need `@mikro-orm/migrations` to load.

### Fixed

- **Privacy: a user who can't see a masked field could try out its mask.** Sending `email: 'j••••••@example.com'` for a field
  hidden from the user's role answered 200 when the mask was right and 400 when it was wrong, which tells the first
  letter and the domain. Such a field is now dropped before anything is checked, on create, update, relation create and in
  action forms; a mask counts as unchanged only when it is what this user was shown.
- **Privacy: a rule such as `same:email` told whether a guess of a masked value is right.** In an edit form where the masked
  field was not sent, the rule compared with the stored value. It gets dots now, so only a new value can match.
- **Security: a request could unlock a locked field.** The conditions of `disabled()`, `readOnly()` and `hidden()` read every
  submitted value. Three ways to use that are closed:
    - A field the user's form doesn't have: with `amount` locked while `status` is approved, and `status` removed by field
      permissions, sending `status: 'draft'` saved a new amount. Such a value no longer counts; the stored one does.
    - A record locked by its own field: with `status` and `amount` both locked while `status` is approved, sending both saved
      both. A field can now be set only when the stored record, with the allowed changes, leaves it open.
    - Creating a related record: a condition on the foreign key now reads the real parent, not the one in the request.

    If a `beforeValidate` hook sets a field the form doesn't have in order to open another one: write that other field in
    `beforeCreate` or `beforeUpdate` instead. A field with a dot in its name (`meta.kind`), which is never saved, no longer opens
    another field on the server either.

- **Security: locked fields in a Repeater were not protected.** A `disabled()`, `readOnly()` or `hidden()` field of an item was
  saved when a request sent it. It now keeps the value the item has in the database, also when items are moved, and stays
  empty in a new item.
- **`minItems`, `maxItems`, `addable(false)` and `deletable(false)` were checked only in the browser.** The server refuses such a
  list too (`minItems` and `maxItems` of a TagsInput as well).
- **Conditions in a Repeater item read the item.** `when.field('kind')` read the form's `kind` in the browser and the item's on the
  server. Both read the item's own field, and the form for any other name; `same:` and `confirmed` rules too.
- **Fields in a section, group or tab inside a Repeater item** were edited outside the item, so their values were lost.
  `Repeater.schema()` now takes them in TypeScript too.
- **A switch marked `dehydrated(false)` that shows another field**: that field's value was silently not saved.
- **A field that its own new value locks** (`status` disabled once it is `paid`) could not be set to that value: the change was
  silently dropped.
- **Rules of a `dehydrated(false)` field** now run on the server as in the browser, so `confirmed` works with a confirmation field
  that is not saved.
- **A hidden field that is `required()`** was still required on create, so the form could not be saved. The same for a disabled one.
- **Rule conditions on a partial update** read the stored record for fields the request leaves out, as the conditions of
  `disabled()` do.
- **Options per request in the admin**: a select with `options(async …)` showed the options of the first opening until the next
  login. The form is asked for again on each opening.
- **The view of a record** hid or showed fields without looking at the rest of the record, left fields in a section inside a
  group empty, and showed no items for a Repeater directly in a tab.
- **Saving an edit opened from a record's view** closed the view too and left its address in the address bar. The view stays
  open and shows the saved record. The same for an action with a form.
- **Escape closes one layer.** In the admin page, Escape in a confirmation or in the "confirm it's you" prompt also closed
  the form behind it.

### Added

- **A reveal can ask for a reason: `mask.email({ reveal: { form: FormBuilder.make().schema([...]) } })`.** The eye button opens
  the form, the server validates it, and the `onReveal` hook gets the answers as `event.formData` (always there, `{}` without a
  form: a test that builds a `RevealEvent` by hand needs it for TypeScript). Needs kratosjs-react 5.5.0 too.

## 5.4.0 (2026-12-28)

No action needed. The official plugins work unchanged. Two have a new version for masked fields: logging 5.1.0
(`'reveal'` in `operations`) and permissions 5.2.0 (`reveal:<field>` as a permission).

### Fixed

- **A formatter on the `id` column broke the row's buttons.** The page sent the formatted text as the record's key, so an
  action, a delete or an inline edit did not find its record, or answered 500 with a `uuid` key. Rows now carry their
  stored key beside a formatted `id`, and the page uses it.
- **Buttons, inline edits and global search for a primary key that is not called `id`.** The list never sent the key when no
  column showed it, so the page used the row's position as the key: a button could reach another record, if one has that
  number as its key.
- **`formatStatesUsing` with a `Map`** finds a row by its stored key also when an earlier column has formatted `id`. In
  formatters of later columns `row._id` is the stored key.
- **A plain HTML form with an expired token** showed JSON to the visitor. On a `panel.route()` page route it now gets your
  error page, with the same status (419, or 403 for a post from another site). API clients still get JSON.
- **The views router keeps the `#anchor`** when it has to load the page as a document.
- **Error pages of a page route** are sent with `Cache-Control: no-store`, and `onResponse` hooks get the error.
- **With MikroORM read replicas**, sessions, tokens and sign-in codes were read from a replica: one that lags kept an ended
  session working. They are read from the primary database now.
- **Search in a relation list ignores columns the user's table hides**, as the main list did. Before, a user could find out
  whether such a column holds a text.

### Added

- **`column.needs('gross', 'tax')`**: the other fields a column's formatter reads. A list loads only what its columns
  show, so a formatter found them empty. Unlike the table's `extraFields()`, they are not sent to the browser.
- **Pages without JavaScript: `reply.view('Terms', props, { hydrate: false })`.** Plain HTML and stylesheets, no page data
  and no script, so sign-in, legal and landing pages work under `default-src 'none'; style-src 'self'`. An anonymous form
  asks for its token with `csrf: true`. Needs kratosjs-react 5.4.0 too.
- **Masked fields: `static maskedFields = { email: mask.email({ reveal: true }) }`.** The server sends `j••••••@example.com`
  instead of the value in lists, records, relations, titles, search, exports and save answers, for every resource on the
  entity. A user with the `reveal:email` permission can look at one value for 60 seconds; the `onReveal` hook records it
  first, and the number of looks is limited. See the new Masked Fields page. Needs kratosjs-react 5.4.0 too.
- **Sign-in for your own apps: `auth({ oauthServer: oauthServer({ ... }) })`.** A desktop or phone app signs its user in
  through your website, with every sign-in method the site has, and gets tokens for your API (OAuth 2.0 authorization
  code with PKCE, rotating refresh tokens, revocation, metadata). With a consent page, `GET /auth/connected-apps` for the
  user, three auth events and one new table, `kratos_oauth_grants`. Without the option there are no routes and no table.
  See the new "Sign-in for Your Apps" page. With your own migrations add `oauthServerMigrations(dialect)`.
- `revokeSessions()` and `revokeOtherSessions()` also return `connectedApps` when the option is set.

## 5.3.0 (2026-12-25)

Three findings from the first app on 5.2.0. No action needed, but look at the second fix if your app calls
`registerActionAccessCheckHook()`. The official plugins keep their versions and work unchanged.

### Fixed

- **A panel whose plugin failed to register started without it at the second `start()`** (new in 5.2.0). The first
  `start()` failed as it should; a second one, or `work()`, on the same panel skipped that plugin and every one after
  it: without the permissions or the two-factor plugin, for example. Every later call now fails with the same error, and
  a call made while plugins still register waits for them. To try again, build a new panel.
- **Every `registerActionAccessCheckHook()` hook has a say.** A panel held one, so the permissions plugin's silently
  replaced the app's. Now all of them must allow an action or export. An app hook that had no effect beside the plugin
  starts to refuse what it says it refuses.
- **Docs:** the jobs guide said that a role which may view the Jobs page may also use Retry and Cancel. With the
  permissions plugin it may not: the actions are granted by name, as for every resource.

### Added

- **`jobs({ canRun })`**: a gate every worker asks before it takes jobs or fires schedules, on every machine. Until it
  answers `true`, workers leave the store's jobs as they are. For a database restored from a backup, whose jobs would run
  again; the jobs guide has the steps.
- **`jobs({ admin: { freshAuth } })`**: retry, cancel, pause, resume and run now ask for a recent sign-in or
  confirmation, with the options of `requireFreshAuth()`.
- **CLI:** a new app's README, `.env.example` and Dockerfile cover background jobs: `make job`, `npm run worker`,
  `JOBS_IN_PROCESS` and `JOBS_CONCURRENCY` with SQL, `REDIS_URL` with MongoDB.
- **Skill:** its description names background jobs, workers and schedules, so assistants load it for them.

## 5.2.0 (2026-12-24)

Background jobs (issue #15). No action needed: an app that doesn't call `panel.jobs()` gets no tables, pages,
timers or Redis client. The official plugins keep their versions and work unchanged.

### Added

- **Background jobs and schedules.** `defineJob({ name, schema?, attempts, backoff, timeout, unique, handle })`,
  `job.dispatch(data, { delay | at, queue, priority, unique })`, `schedule(name, job).cron(expr, { tz })` /
  `.every(duration)`, registered with `panel.jobs({ jobs, schedules })`. Workers run in the web process
  (`runInProcess`) or in separate processes (`panel.work()`, graceful on `SIGTERM`). Any number of web and worker
  processes on any number of machines share one store, and every decision (who runs a job, retries, unique keys,
  schedule ticks) is made atomically there:
    - a claim spends a try, so a crashed worker's job is retried (after backoff) and can't run forever;
    - one claim at a time, fenced by a claim token: a worker that lost its claim writes nothing;
    - leases are renewed while a job runs (a slow job is not taken for a dead one), and a worker that cannot renew
      in time aborts the job itself before anyone else can claim it;
    - a store outage spends no tries on waiting jobs; `RetryLater` / `ctx.retryLater()` re-queues without spending one;
    - dispatch inside a MikroORM transaction is rolled back with it;
    - schedules fire once per tick across all workers, with DST handled the way cron does.
- **Drivers**, chosen in config only: `'database'` (default; the app's PostgreSQL, MySQL or SQLite, three
  `kratos_job*` tables created by KratosJs's migrations), `{ driver: 'redis', url }` (Lua scripts on the optional
  peer `@redis/client`; SQL apps get a transactional outbox table), `'sync'` (runs at dispatch, for tests and
  development). `panel.getJobs().fake()` records dispatches in tests. See `docs/jobs/drivers.md`.
- **Jobs pages** in the admin: Jobs (filter by state, retry, cancel), Schedules (pause, resume, run now), Workers.
  Closed by default: open them with `jobs({ admin: { access: user => … } })` or the permissions plugin (resources
  `kratos-jobs`, `kratos-job-schedules`, `kratos-job-workers`). Job data is never shown; error names are, messages
  only with `admin: { errorMessages: true }`; `jobs({ storeErrorMessages: false })` keeps them out of the store too.
- Packages: `@redis/client` (`^6.0.0`, tested with 6.4.0) is a new **optional** peer, loaded only by the Redis driver;
  an app on the database driver installs and starts without it. No new runtime dependency. KratosJs's own tests use
  `@redis/client` 6.4.0 and `@mikro-orm/postgresql` 7.2.14 as dev dependencies.
- Events on `panel.getJobs()`: `job.started`, `job.completed`, `job.retrying`, `job.failed` (`final`),
  `job.cancelled`, `worker.started`, `worker.stopped`. A job runs in the locale it was dispatched in.
- `jobsMigrations(driver)` and `jobsEntities(driver)` for apps with their own migrations or their own ORM.
- CLI: `kratosjs new` scaffolds `src/jobs/index.ts`, `src/worker.ts` and `npm run worker` for SQL apps;
  `kratosjs make job <Name>`.
- Resources: `static authorize(user, panel)` refuses a resource to a user (navigation, schema, list, record and
  action routes), and `panel.permissionsProvider(name)` tells core a plugin decides access. Used by the jobs pages;
  open to any resource.

### Fixed

- The admin's button for an action with an inline handler (`Action.make('pin').action(fn)`) did nothing: the schema
  said the action had no handler, so nothing was sent. The server has run inline handlers since 5.0. Row, bulk and
  header actions are fixed.

## 5.1.2 (2026-12-22)

No action needed. Apps made by `kratosjs new` can drop a `NODE_ENV=development` added to their `dev` script as a
workaround.

### Fixed

- The admin client and views work under `npm run dev` again. The panel runs the Vite dev server whenever `NODE_ENV`
  is not `production`, but the HTML pages' Content-Security-Policy let Vite through only with
  `NODE_ENV=development`. With `NODE_ENV` unset (what `tsx watch src/index.ts` gives every scaffolded app and the
  examples) the HMR websocket and the React refresh preamble were refused: an admin entry with its own components
  (slots) rendered a blank page (`@vitejs/plugin-react can't detect preamble`) and views pages did not hydrate. The
  policy now follows the dev server: relaxed exactly while it serves the admin client or views, strict in production
  and when there is no dev server. The development policy also gets `worker-src 'self' blob:`, for the worker
  Vite's client starts to wait for a restarted server (`Creating a worker from 'blob:…' violates … script-src`).
  `resolveDocumentSecurityHeaders()` takes `development` to say whether the dev server serves; without it, any
  `env` but `production` counts.

## 5.1.1 (2026-12-22)

From Gamnoid's staging stack. No action needed. The plugins keep their versions (`kratosjs-plugin-2fa` 5.0.1,
`kratosjs-plugin-permissions` 5.1.0).

### Fixed

- A widget defined only in a `Page`'s `blocks()` (or in a form submit's result `blocks`) gets its data. Before, the
  page answer looked every widget name up in the resources' `widgets()`, and a name none defined got `null` and a
  `Widget "<name>" not found in any resource` warning, so a dashboard built from page-own `StatsWidget`s showed "—"
  in every tile. A page-own widget now runs itself with no entity (name the entity in its query) and resolves its
  own `color()`. It belongs to no resource, so no resource access check applies: `pageAccessCheck` and
  `pageBlocksFilter` are its guards. A name a resource also defines keeps the resource widget, its data and its
  access rules (the first resource wins), as before. New: `WidgetBlock.getWidget()`.

## 5.1.0 (2026-12-22)

Four entries from Gamnoid's upgrade to 5.0.0 (milestone E0). No action needed: every change is opt-in or a fix.
The official plugins move with it: `kratosjs-plugin-2fa` 5.0.1 (works with core `^5.0.0`) and
`kratosjs-plugin-permissions` 5.1.0 (needs core `^5.1.0`).

### Added

- `auth({ freshAuth: { signInCounts } })`: what a sign-in counts as for step-up. `true` (default, as in 5.0) stamps
  the sign-in method and each passed challenge's factor; `false` stamps nothing, so a fresh-auth operation right after
  sign-in asks for `POST /auth/confirm`; a list keeps only those methods (`['password']`: a TOTP sign-in step is no
  `totp` step-up). With the default, a stolen password plus one observed TOTP code passes every fresh-auth check for
  `within` after signing in; set `['password']` or `false` when 2FA guards sensitive operations. A confirmation made
  after sign-in is now always stamped later than the session's `createdAt`. (Gamnoid E0 review)
- `panel.use(mw, { after: 'auth' })`: middleware that runs after the auth step, with `req.auth` and its session, so
  it can guard by session state (or rate-limit per user). On `panel.route()` routes it runs right after the route's
  auth, before its `freshAuth`, per-user limits and schema validation; it never runs for a request auth refused.
  (Gamnoid E0)
- `when`: declarative field conditions for `.hidden()`, `.visible()`, `.disabled()` and `.enabled()`
  (`when.field('status').eq('approved')`, `.in([...])`, `.filled()`, `.gt(10)`, …, `when.operation('view')`,
  `when.recordExists()`, `when.all/any/not`). They travel as data (`hiddenWhen`, `disabledWhen`), the admin client
  reads them without `new Function`, so they work under an admin CSP without `'unsafe-eval'`
  (`adminCsp: base => base.replace(" 'unsafe-eval'", '')`), and the server checks them when it drops the values of
  locked fields. Types `ConditionAst`, `FieldCondition`. A function condition under such a CSP is refused in the
  browser and counts as absent: switch it to `when`. (Gamnoid E0)

### Fixed

- `kratosjs-build-admin` (and `buildAdminClient()`, `kratosAdminVite()`, `kratosViewsVite()`) under pnpm: an app that
  does not install `react-hook-form` itself failed the production build with "failed to resolve import
  react-hook-form from …/kratosjs-react/…", because `resolve.dedupe` looked for it from the app root. A shared id
  (`react`, `react-dom`, `react-hook-form`) the app root cannot resolve is now aliased to the copy kratosjs-react
  resolves; ids the app installs are deduped as before. (Gamnoid E0)

### Security

- `kratosjs-plugin-2fa` 5.0.1: the code that signed in no longer disables 2FA or replaces the recovery codes. The
  settings routes take a code a second time only after a confirmation with it through `POST /auth/confirm` (the
  admin's confirm dialog sends the request again with the same code); the sign-in's own `totp` stamp no longer
  vouches for it. Before, a stolen password and one observed code could turn 2FA off within 90 seconds of signing
  in. (Gamnoid E0 review)

### Plugins

- `kratosjs-plugin-2fa` 5.0.1: the fix above. Peer `@maxal_studio/kratosjs@^5.0.0`.
- `kratosjs-plugin-permissions` 5.1.0: the role form's two `role` fields use `when.operation('view')` instead of
  function conditions, so the permissions pages work under an admin CSP without `'unsafe-eval'`. Peers
  `@maxal_studio/kratosjs@^5.1.0`, `@maxal_studio/kratosjs-react@^5.1.0`.

## 5.0.0 (2026-12-22)

Every theme of the 5.0 plan is built and merged on `main`: packaging (A), fail-closed resources and data (B),
actions, blocks and widgets (C), HTTP, admin and views security (D), the auth store (G1a), session and token guards
in place of JWT (G1b), sign-in methods and step-up (G2), the official plugins' 5.0 (E1, E2) and two rounds of review
fixes (waves 6 and 7). All `@maxal_studio/kratosjs-*` packages move to `5.0.0` in lockstep, and the official plugins
to `5.0.0` (see Plugins). Node 22.17 or later. Upgrade guide:
[Migrating to v5](https://docs.kratosjs.com/migration-v5).

"Gamnoid #n" names an entry of the issue list kept by Gamnoid, the first production app on KratosJs: 45 of its 49
entries are fixed in 5.0, #35 in part (no-hydration views come in 5.1), and #2, #9 and #15 move to 5.1.

### Action needed

- **S3 users install the AWS SDK themselves.** `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner`
  are no longer dependencies of `@maxal_studio/kratosjs`, only optional peers:
  `npm install @aws-sdk/client-s3 @aws-sdk/s3-request-presigner`. The core barrel no longer loads them;
  `S3MediaAdapter` imports them on its first upload, delete or signed URL, and that use fails with an
  error naming both packages when they are missing. Apps without S3 (and pnpm installs) start without
  them. (Gamnoid #26)
- **`S3MediaAdapter.getClient()` is async**: `const client = await adapter.getClient<S3Client>()`. The client is
  created on first use, after the SDK loads. Its declared type is the structural `S3ClientLike` (exported) unless you
  pass the SDK's `S3Client` as the type argument, so KratosJs's type declarations no longer import `@aws-sdk/*` and
  apps without the SDK type-check with `skipLibCheck: false`. (Gamnoid #26)

- **KratosJs keeps auth tables in your database**: `kratos_sessions`, `kratos_access_tokens`, `kratos_identities`, `kratos_auth_codes`, `kratos_auth_counters` (MongoDB: same collections, with unique and TTL indexes ensured at every start). With `panel.orm({ ... })` KratosJs adds their entities and runs their migration (`Migration20261221000000KratosAuthStore`, before plugin migrations); that needs `@mikro-orm/migrations`, otherwise start fails and asks for `{ updateSchema: true }`. With `panel.orm(existingOrm)`, add `...authEntities('sql' | 'mongo')` to your ORM's entities (start fails with that hint otherwise). If you run your own migrations (`{ migrate: false, updateSchema: false }`), add `...authMigrations('postgresql' | 'mysql' | 'mariadb' | 'sqlite')` to your list: start checks the tables and columns exist and runs no DDL. If your MikroORM CLI generates migrations by schema diff, do **not** list `authEntities()` in its config (a migration generated on an empty database would create the `kratos_*` tables a second time and fail at boot); keep `migrations: { dropTables: false }` there instead, so a diff never drops them (the CLI template does). On MySQL/MariaDB let the migration create the tables (`utf8mb4_bin`, exact comparisons); tables made by `updateSchema` take the database's case-insensitive collation. (plan section 3)
- **Sign-in is session and token guards, no more JWTs**: the admin panel and `panel.route()` routes sign in with an opaque session id in an HttpOnly cookie (`kratos_<guard>_session`, `__Host-` and `Secure` in production; idle 2 h, absolute 12 h) kept in the auth store; API clients use personal access tokens (`kjs_…`) of a `tokenGuard`. `panel.auth({ jwt, userEntity, userFields, providers, ... })` still works through a shim that maps each 4.x key and warns once; move to `panel.auth({ secret, users: { default: entityUsers({ entity: User }) }, guards, methods: [password()] })`. Keep the **same secret value** (`jwt.secret` → `secret`, `JWT_SECRET` → `AUTH_SECRET` in the CLI template): `deriveKey(purpose)` is byte-identical, so 2FA secrets, media receipts and signed URLs keep working; rotate with `secret: [current, ...previous]`. Every user signs in once after the upgrade; the old `kratosjs_access_token`/`kratosjs_refresh_token` cookies are ignored and cleared. (Gamnoid #4, #27)
- **Removed:** `POST /auth/refresh` (a 401 now means signed out), `AuthManager`/`getAuthManager()`, `jwt.ts`, `mintCsrfToken`/`verifyCsrfToken`/`CSRF_COOKIE`, `userFields.sessionVersion` (throws: use `panel.auth().revokeSessions()`), the `jsonwebtoken` dependency. Deprecated, kept for the shim: `AuthProvider`/`EmailAuthProvider` (`providers: [new EmailAuthProvider()]` maps to `password()`), `panel.revokeSessions(id)` (→ `panel.auth().revokeSessions({ id })`); `GitHubAuthProvider` throws (use `oauth.github()`, below). Plugins and apps that called `panel.getAuthManager()` use `panel.auth()` (`revokeSessions`, `rotateSession`, `listSessions`, `on`, `getStore`, `deriveKey`).
- **CSRF is bound to the session.** Every unsafe cookie request (panel API included) needs `X-Kratos-CSRF` (or `_csrf` on a `{ body: 'form' }` route) with the token from `/auth/login`, `/auth/me` or `GET /auth/csrf`, and an `Origin` or `Sec-Fetch-Site` from this site: a cookie write with neither header is now 403 `cross_site_request` (4.x let it through), a wrong token 419 `csrf_mismatch`. Sign-in itself needs the pre-session token of `GET /auth/csrf`. There is no readable CSRF cookie: views get the shared prop `csrfToken` (4.x: `csrf`). Bearer requests need no token. (Gamnoid #13)
- **An `Authorization: Bearer` header means token guards only**: a bad or unaccepted bearer is a 401 even when a valid cookie is present, and the panel API takes only the panel's session guard. Other schemes (`Basic` from a password-protected proxy) are ignored.
- **Auth hooks and answers:** `afterIssueTokens(user, session, ctx)` gets `{ guard, userSource, expiresAt, absoluteExpiresAt }` instead of the 4.x `AuthTokens`; `LoginResult` is `{ status: 'authenticated', user, csrfToken }` or `{ status: 'challenge', challenge: { type, data }, csrfToken }` (no `tokens`, no `challengeToken`: the pending sign-in is an HttpOnly cookie). Two session guards may not share a cookie name (`auth()` throws).
- **Production `start()` refuses** a panel without `panel.auth()` (an open admin API) unless `panel.auth(false)`, views-only panels excepted, and refuses `MemoryAuthStore` unless `NODE_ENV` is `development` or `test`. A secret shorter than 32 characters throws in production.
- **Password hashing:** `hashPassword` uses bcrypt cost 12 and throws over 72 bytes; `password()` rehashes lower-cost hashes on sign-in and refuses passwords over 72 bytes; emails match case-insensitively.
- **Login and challenge limits live in the auth store** (`kratos_auth_counters`), shared by every instance. A plugin's own `ChallengeAttemptLimiter` takes `() => panel.auth().getStore().counters`.
- **React client (`@maxal_studio/kratosjs-react`):** `AuthApiClient.refreshToken()` and the `AuthTokens` type are gone; `verifyChallenge(type, payload, csrfToken?)` and `login()` answer `{ status, user | challenge, csrfToken }`; `authenticatedFetch` sends the CSRF header, retries once on 419 and fires `kratosjs-unauthorized` on 401 (the provider signs the user out). Custom clients do the same.
- **Test client:** `createTestClient(panel).login({ email, password })` keeps its signature but fetches the pre-session CSRF token first, signs in with method `password` (4.x: `email`, still accepted) and returns the session (`user` or `challenge`, `csrfToken`); writes send `X-Kratos-CSRF` and an `Origin`. Its cookie jar keeps `Secure`/`__Host-` cookies over http but, like a browser, ignores a `__Host-` Set-Cookie without `Secure`. `actingAs(user, { guard })` and `withToken(token)` are new.
- **Minting a token from a request needs a recent confirmation**: `panel.auth().tokens.create({ req })` answers `403 fresh_auth_required` unless the session signed in or confirmed (`POST /auth/confirm`) within 5 minutes, and always for a request authenticated by a token, so a token can no longer mint tokens. Turn it off with `auth({ freshAuth: { require: { 'tokens.create': false } } })`; `tokens.create({ user })` from your own code is not checked. (Gamnoid #8, #38)
- **A custom `AuthStore` implements `deleteUser(userSource, userId)`**: it deletes the user's sessions, tokens and identities (one transaction where the store can) and returns the counts. Deleting a user through a resource now makes this one call. (G1b review carry-over)
- **Wrong answers count per user and per factor**, across password sign-in (when `loginAttempts` is on), `POST /auth/confirm` and the sign-in challenge of the same factor: 10 in 15 minutes lock that factor with `429 too_many_attempts`. Tune with `auth({ factorAttempts: { max, windowSeconds } })`. (Gamnoid #38)
- **GitHub sign-in is `oauth.github()`** (4.x `GitHubAuthProvider` still throws): users are found by their GitHub account id in `kratos_identities`, never by email. Copy stored GitHub ids into identities once (SQL in the OAuth docs). The OAuth start is `POST /auth/oauth/<name>/start` (the 4.x `GET /auth/oauth/<name>?redirect_uri=` is gone). (Gamnoid #3)
- **Tests of fresh-auth routes** sign in with `client.login()`: a session from `actingAs()` never counts as a recent confirmation.
- **A `ConfirmMethod` whose `verify` throws counts as a failed attempt** (it spends the factor's budget; an `HttpError` keeps its answer, anything else answers `401 verification_failed` and is logged). A sign-in challenge of a confirm method's factor that throws spends the budget too. Return `false` for a wrong answer. (Gamnoid #38)
- **A challenge `verify` that answers an object is judged by its `passed` field** (a truthy object passed before): return `true`/`false`, or the new `{ passed, confirms }` verdict. (E2 review, Gamnoid #38)

- **List filters fail closed.** The panel drops a filter the client sent empty (`''`, `null`, `[]`, a range with no ends) before the hooks run, so hooks see only filters that filter. Past that point the adapter skips only `undefined`: an empty array is `$in: []` (matches nothing), `null` is `IS NULL`, `''` is equality, a range with neither `from` nor `to` throws, and a relation filter (`author->name`) on an unknown or non-relation property throws instead of being dropped. `mergeWhere` turns an empty `{}` part into "match nothing". A hook that set `ctx.input.filters.owner = []` to hide everything now really hides everything; one that relied on empty values being ignored must delete the key instead. Scope rows with the new `scope` hook (see Added) rather than with filters. (Gamnoid #40)
- **Custom `DataAdapter`s must apply the scope**, or they serve rows out of it: `findById(id, options?)` and `findByIds(ids, options?)` take `AdapterReadOptions` (`{ scope?, refresh? }`) and must AND `options.scope` into their query; `list`, `listRelated` and `buildFiltersQuery` must AND `params.scope` (`QueryParams.scope`, a MikroORM where object) into the rows **and the count**. An empty scope `{}` must match nothing. `findById` must throw a database error instead of answering `null` (only a missing or malformed id is `null`). `MikroOrmAdapter.findById` now does so, and its `findByIds` no longer falls back to one query per id. (Gamnoid #40, #44)
- **`Resource.findManyById` rethrows** an error from `beforeFindById`/`afterFindById` or the database (a 429, a 403, a lost connection) instead of treating the record as missing; only a 404 still leaves the id out. (Gamnoid #44)
- **Relation lists run the list hooks.** `listRelated` runs `beforeList` → `beforeListRelated` → read → `afterList` → `afterListRelated`, so a `beforeList` that scopes a resource also scopes it inside a parent's relation panel. The parent id and relation are re-applied after the hooks. (Gamnoid #45)
- **Hooks and `dataFilter` see stored rows.** `afterCreate`, `afterUpdate`, `afterFindById`, `afterList` and `dataFilter` get the record as stored (every column), not the form- or table-filtered copy; the controllers cut the answer to the form fields / table columns afterwards. `Resource.create/update/findById/list` return stored rows too: code calling them directly and sending the result must cut it itself with the new `resource.formFields(record)` / `resource.tableColumns(rows)`. The rows are serialized like MikroORM's `toObject()`: `hidden: true` properties are never in them and `lazy: true` ones are not loaded. **Mark every secret column `hidden: true`** (the scaffolded `User` already does for `password`; check API keys, 2FA secrets, tokens): any other column now reaches hooks, `dataFilter` and `onRead`, and a logging or audit hook that persists `output.records` persists it. (Gamnoid #32)
- **`DataOperation` adds `'action'` and `'export'`.** `dataFilter` runs with `'action'` (5th argument `{ action }`) on the records a row or bulk action loads, and with `'export'` (`{ format }`) on exported rows, where it used to run with `'list'`/`'view'`. A `dataFilter` that switches on the operation must handle both; exhaustive switches over `DataOperation` stop compiling. (Gamnoid #31, #12)
- **List `total` is no longer rewritten.** When `dataFilter` removes rows from a list page, `pagination.total` stays the stored count and the answer carries `totalIsApproximate: true` (it used to be replaced by the page's remaining row count, which broke paging). Scope with `ctx.scope` to get exact totals. (Gamnoid #40)
- **Refusals keep their status.** An `onRead` refusal (and a list hook's `HttpError` other than 403/404) in global search answers the whole search with that error; it used to leave the resource out silently. "Export selected" answers 403 when `dataFilter` (`'export'`) removes a selected row, instead of exporting fewer rows. (Gamnoid #42, #31)
- **A scope with an `undefined` value throws.** A `scope` hook's result or a `ctx.scope` such as `{ tenant: user.tenantId }` for a user without `tenantId` refuses the read (500, logged) instead of matching every row. (Gamnoid #40)
- **`required` applies on update** to a field present in the payload: `{ name: '' }` on update now fails validation for a required `name`; a field left out is still not required. (Gamnoid #40)

- **`visible(fn)` and `enabled(fn)` now take effect** on form fields and table columns. In 4.x they serialized a closure over your function that neither the admin client nor the server could recompile, so the condition was ignored: the field was always shown, editable and saved. In 5.0 the condition runs: a field whose `visible(fn)` is false is hidden, one whose `enabled(fn)` is false is disabled (a table column too), and, as with `hidden(fn)` / `disabled(fn)`, a field hidden or disabled for the submitted values is **no longer saved** on create and update (its value is dropped) unless it has `.dehydrated()`. What to do: check each `visible(fn)` / `enabled(fn)` does what you want now that it runs, and add `.dehydrated()` to a field that must still be saved while hidden or disabled. (found while documenting the 5.0 plan)
- **An export must name its export action**: `POST /:slug/export` without `action` answers `400 export_action_required` when the table has a header or bulk action that `exportsTo()` that format, so the action's `visible`/`disabled` conditions and `requireFreshAuth()` can no longer be skipped by leaving the name out. Only custom clients are affected: the admin client always sends `action`. A custom client that posts to `POST /:slug/export` sends `{ action: '<name>' }` in the body when the table has an `exportsTo()` action for that format. A table without export actions still exports as plain `'export'`. (Gamnoid #8, #12)
- **`table().exportable(false)` is refused by core for every exporter** with `403 export_disabled` (the code the CSV plugin uses), not only by the CSV plugin. (Gamnoid #12)
- **Row and bulk actions need records**: `POST /:slug/actions` for a row or bulk action without `recordIds` (or with `[]`) answers `400 records_required`; before, the action's per-record conditions ran once without a record and could pass. Header actions run without records as before. (Gamnoid #7)
- **Page widget blocks follow the access of their resource**: a `WidgetBlock` whose widget belongs to a resource the user can't read (`checkOperationAccess`), or that the resource's `tableSchemaFilter` hides from the user (the permissions plugin's widget grants), is left out of the page answer, tabs included. Widget render functions are still not scoped by `scope` hooks: filter per user or tenant inside them. (Gamnoid #41)
- **An action's inline handler runs**: `Action.make('pin').action(async data => …)` (row, bulk or header) is run by `POST /:slug/actions` when the resource's static `actions()` has no handler of that name; a static handler of the same name still wins. Before, such a handler never ran and the action answered `404 handler_not_found`: check inline handlers left in old code before upgrading. The handler gets `ActionHandlerData` (`{ records, formData, user, request, em }`, like a static one): the `ActionHandler`/`BulkActionHandler` types of `Action.ts`/`BulkAction.ts` (the `/tablebuilder` exports) said `(row)` / `(rows)`. `ActionRegistry` is deprecated (core never reads it). (E2 review)

- **Panel routes take JSON only.** The panel API, `/auth/*` and every `panel.route()` / app route answer
  `415 unsupported_media_type` (in the panel's error shape, before the body is read) to a body that is not
  `application/json`: forms, multipart, `text/plain`, `application/*+json`, or a body without a `Content-Type`; a
  declared body over the route's limit gets `413` before it is sent. Koa and Hapi used to
  parse urlencoded forms. A route that takes an HTML form opts in with `panel.route(..., { body: 'form' })`.
  Requests without a body (GET, an empty POST) are unaffected, and on a shared app (Express/Fastify `{ app }`,
  NestJS) the app's own routes keep their parsers. (Gamnoid #13)
- **Stricter security headers by default**, on every response the panel's server answers (API, admin
  shell, views, static files, errors, 404s, on every adapter): `X-Frame-Options: DENY` (was `SAMEORIGIN`),
  `Referrer-Policy: same-origin` (was `strict-origin-when-cross-origin`), and a real
  `Content-Security-Policy`: `default-src 'none'; frame-ancestors 'none'` on API answers, files and errors,
  and on HTML documents (admin shell, views, `reply.html()`)
  `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: <media origins>; media-src (the same); connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`
  plus `media-src` with the same sources (the admin shell's `script-src` also has `'unsafe-eval'`, which the
  admin client needs for serialized resource functions; it lets a script the page runs turn strings into
  code, see the security-headers docs for when to remove it). A views page that loads scripts, fonts or images from another origin, or that is
  framed by your own site, needs `panel.http({ securityHeaders: { adminCsp: base => ..., frameOptions: 'SAMEORIGIN' } })`
  or a per-route `securityHeaders` option. `securityHeaders: false` still turns them all off. (Gamnoid #20)
- **JSON answers are `Cache-Control: no-store`** unless the handler set a `Cache-Control` (errors too). Views
  pages that carry `auth.user` or a CSRF token (the default: `views({ csrf })` is on) are `no-store` with
  `Vary: Cookie` (were `private, no-cache`). (Gamnoid #20)
- **The admin shell carries its settings as JSON**: `<script type="application/json" id="kratos-settings">`
  with `{ apiBasePath, panelPath, i18n }` replaces the inline script that set `window.__KRATOS_API_BASE_PATH__`,
  `window.__KRATOS_PANEL_PATH__` and `window.__KRATOS_I18N__`. Update `@maxal_studio/kratosjs-react` together with
  the server: the React client reads only the element (a global could be clobbered by injected HTML). A custom
  client that read those globals, or a custom shell that set them, reads/writes the element instead. (Gamnoid #39)
- **`InMemoryHttpAdapter` listens on `127.0.0.1`** unless `panel.http({ host })` sets one (it listened on every address). A test server reached from another host or container needs `panel.http({ host: '0.0.0.0' })`. (W6 merge flake)

### Added

- `kratosjs build-admin [--out-dir <dir>] [--config <file> | --no-config]` (CLI) and the
  `kratosjs-build-admin` bin of `@maxal_studio/kratosjs` (also `buildAdminClient()` from
  `@maxal_studio/kratosjs/vite`): build the admin client for production with KratosJs's own `vite` and
  `@vitejs/plugin-react`, so the app needs neither; installed plugin clients are composed into
  `virtual:kratos-client` as in development. New apps use it as `build:admin`, and their scaffolded
  `vite.config.mts` no longer imports `vite` (`export default kratosAdminVite();`). Existing apps that
  want to drop vite remove `import { defineConfig } from 'vite'` from that file. (Gamnoid #34)
- `panel.adminClient({ distDir })`: the folder of the production admin bundle (absolute, or relative to
  `process.cwd()`; default `dist/admin-client`, else `dist/admin`). `adminClient(true | false)` works as
  before. (Gamnoid #34)
- `kratosAdminVite({ root })` / `kratosViewsVite({ root })`: the app root the `optimizeDeps.include` ids
  are resolved from (default `vite.root`, else `process.cwd()`). (Gamnoid #34)
- `kratosjs new --id uuid` and `make resource --id uuid` give the key a database default as well as
  `onCreate`: `defaultRaw: 'gen_random_uuid()'` on PostgreSQL, `'(UUID())'` with `ignoreSchemaChanges: ['default']` (no perpetual schema diff) on MySQL and MariaDB (none
  on SQLite), so the app's own `em.insert` / `insertMany` and raw SQL, which skip `onCreate`, get a key.
  The skill and the database docs say which insert paths run `onCreate`. (Gamnoid #23)
- `"engines": { "node": ">=22.17.0" }` in every published package (MikroORM 7's own floor); a test checks each range is a `>=` floor that Node 24.11.0 and the running Node satisfy.

- The `scope` resource hook, the one channel for row scoping: `hooks: { scope: [({ user, operation }) => ({ tenant: user.tenantId })] }` returns a where object ANDed into every read of the resource (list and its count, the record view, the record loads of actions, bulk delete and "export selected", the export of the list, relation lists and their parent, global search, relation select options and their load by ids, the widgets' `listParams`) and into the record loads of update and delete (a row out of scope is a 404, also for direct `Resource.update/delete` calls). `undefined` is no restriction; `{}` matches nothing; several hooks are ANDed. The client cannot set it. Exported `ScopeHandler`, `ScopeEvent`, `ScopeOperation`. (Gamnoid #40)
- `ctx.scope` in `beforeList` and `beforeFindById`: a where object ANDed into that one operation's read (a list and its count, or one record); same fail-closed rules. (Gamnoid #40)
- `onRead` resource hook: `onRead({ operation, records, user, request, em })` runs once per read request after the rows are read and before they are sent, with `operation` one of `'list' | 'view' | 'search' | 'export' | 'relation'`; never for widgets or action record loads. Throwing refuses the request (an `HttpError` keeps its status). Exported types `ReadEvent`, `ReadOperation`, `ReadHookHandler`. (Gamnoid #42)
- Search modes: `TextColumn.make('email').searchable({ mode: 'exact' | 'prefix' | 'contains' })` (also on TextInput, Select and Tags columns). `contains` (default) and `prefix` are case-insensitive on every database and treat `%`/`_` in the search as literal characters (SQL: `LIKE ? ESCAPE '!'`, `ILIKE` on PostgreSQL; MongoDB: an escaped regex); `exact` matches the whole search text. Global search uses the columns' modes. Query-builder `contains`/`startsWith`/`endsWith` rules get the same escaping. Exported `SearchMode`, `SearchableOptions`. (Gamnoid #17)
- `TableBuilder.requireSearch()`: without a search (or a key filter `filters: { id: [...] }`, how a relation select loads the records it shows) the list, relation list and export read nothing and answer `{ data: [], pagination: { total: 0, ... }, needsSearch: true }`; the React table shows "Search to see records". (Gamnoid #17)
- `static globallySearchable = false` on a resource keeps it out of global search whatever its `globallySearchableAttributes`. (Gamnoid #17)
- `static readOnly = true` on a resource: create, edit, delete and bulk delete answer 403 `read_only` (also relation creates into it and direct `Resource.create/update/delete` calls) and are reported off in the schema whatever a `capabilitiesFilter` grants; list, view, export and actions still work. A database permission error on any write (PostgreSQL `42501`, MySQL/MariaDB `1142`, e.g. an append-only trigger) answers 403 `read_only` instead of 500. (Gamnoid #24)
- `static handlers = { create?, update?, delete? }` on a resource: the app's function replaces the adapter write and runs inside `em.transactional()` with `{ data | id, data, previous | ids, em, user, request, context, resourceClass }`; validation and the hooks still run around it and the stored row is read again for the after-hooks and the answer. Exported `ResourceHandlers`, `ResourceHandlerContext`. (Gamnoid #25)
- `DataFilterDetails` (5th `dataFilter` argument: `{ action }` / `{ format }`), `AdapterReadOptions`, `QueryResult.totalIsApproximate`, `QueryResult.needsSearch`. (Gamnoid #31, #40, #17)

- Actions can return a file: `return { download: { filename, contentType?, body } }` from a handler (`body`: Buffer, Uint8Array or string, at most 10 MB, sent inline as base64). The file name is sanitized. A content type outside `text/csv`, `application/json`, `text/plain`, `application/pdf`, `application/zip`, `image/png` is sent as `application/octet-stream`. The admin client saves the file through a Blob typed `application/octet-stream` and a temporary `<a download>`, and never opens it in the admin origin. Exported `ActionDownload`, `SerializedActionDownload`, `ACTION_DOWNLOAD_CONTENT_TYPES`, `MAX_ACTION_DOWNLOAD_BYTES`. Signed one-time download URLs come in 5.1. (Gamnoid #6)
- Per-record, per-user action visibility: `Action.visible(({ record, user }) => boolean)`, `.hidden(…)` and `.disabled(…)` (sync or async). They run on the server for every row of a list or relation list answer (rows carry `__actions: { [name]: { visible, disabled } }`) and for the record view (`GET /:resource/:id?actions=1` → `metadata.actions`). Header actions are evaluated without a record when the table schema is served. The conditions are enforced when the action runs: 403 `This action is not available for this record` if one target record hides or disables it, on the action endpoint and, for an `exportsTo()` action, on the export endpoint. Actions sharing a name (a row and a bulk `close`) share their conditions: all must hold. The admin client hides and greys out actions in the row menu, the bulk bar, the header and the record view to match. Exported `ActionCondition`, `ActionConditionContext`, `ActionState`. (Gamnoid #7)
- `Widget.color()` takes `(value, { name, user }) => className` as well as a string, resolved on the server with the data: `POST /:resource/widgets` answers `colors: { [name]: className }`, and page answers set the colour on the widget block. Exported `WidgetColor`, `WidgetColorContext`. (Gamnoid #10)
- Per-request select options: `SelectFilter.options(async ({ user, em }) => options)` (any function: an async one, one returning a promise, transpiled async code), and `SelectInput` / `Radio` `.options(async …)` in action forms, resource forms and form blocks. They are resolved on the server per request: in the schema endpoints, and before a write, an action's form data or a form block submit is validated. The value must be one of that request's options, and a field whose options come back empty accepts no value. Exported `OptionsContext`, `PerRequestOptions`. (Gamnoid #43)
- `FormBlock.make(form).name('lookup').onSubmit(async ({ data, user, em, request }) => ({ message?, redirect?, blocks? }))`. The panel serves `POST <api>/pages/:page/blocks/:block/submit`. It requires auth like every panel route, runs the page's `pageAccessCheck`, requires the block to still be on the page after `pageBlocksFilter` (404 otherwise), and validates the data with the block's form (400). The returned blocks are filtered, get their widget data, and are rendered under the form by the admin client. The page answer points such a form at the route. Exported `FormBlockSubmitContext`, `FormBlockSubmitResult`, `FormBlockSubmitHandler`. (Gamnoid #5)
- `TableBlock.forResource(slug).recordIds([...])`: a resource's own table on a page or in a form block result. Its schema, rows and row actions come from the resource's endpoints with their access checks, and the table is limited to the given records (`recordIds([])` shows none). Names of form blocks with `onSubmit` must be unique on their page. (Gamnoid #5)
- `Action.writes()`: an action that changes records needs `canEdit` as well as `canView` (the default stays `canView`), and it is not offered to users who cannot edit. (found while documenting the 5.0 plan)

- `panel.route(method, path, { body: 'form' }, ...handlers)`: the route also reads
  `application/x-www-form-urlencoded` bodies, parsed flat into `{ key: string }` (no nesting: `a[b]=1` is the key
  `'a[b]'`; a repeated key keeps its first value; `__proto__`, `constructor` and `prototype` are dropped), within the
  route's `bodyLimit`. Such a route takes the CSRF token as a `_csrf` field (see "CSRF is bound to the session"). (Gamnoid #13)
- `panel.http({ securityHeaders: { adminCsp: base => string | false } })` changes the HTML documents' policy, and
  `panel.route(..., { securityHeaders: { contentSecurityPolicy, frameOptions, referrerPolicy, extra } })` changes one
  route's (`contentSecurityPolicy` may be a function of the policy the answer would have; `frameOptions` also sets the
  policy's `frame-ancestors`). `frameOptions: false` leaves `frame-ancestors` out too. Media adapters'
  origins are added to `img-src` (`MediaAdapter.getContentOrigins()`: S3's bucket, endpoint and `publicUrl`,
  Local's absolute `publicUrl`). With `NODE_ENV=development` the document policy lets Vite's inline scripts and
  HMR websocket through. Exported: `documentCsp`, `resolveDocumentSecurityHeaders`, `API_CSP`. (Gamnoid #20)
- `panel.http({ allowIps: ['10.0.0.0/8', '203.0.113.7'] })`: every answer (routes, static files, the admin client,
  preflights, 404s) to a client outside the list is `403 ip_not_allowed`, on every adapter. The client is the
  socket's address, or the one `trustProxy` resolves from `X-Forwarded-For`; `panel.http()` refuses `allowIps` with
  `trustProxy: true` or a `/0` range (a client could pick its own address) and asks for a hop count or the proxies' addresses.
  A proxy or VPN in front stays the stronger option. (Gamnoid #19)
- `Panel.make().viewsOnly()`: a public site of views and app routes. The panel API, the admin client, its
  catch-all and the bundled `/assets` are not served; `/auth/*` stays when `auth()` is configured, and so does
  the signed private-media link route (`GET <basePath>/media/file/:bucket/:token`).
  `panel.printRoutes()` lists the routes the panel serves (`GET / (app)`), one per line. (Gamnoid #35)
- `@maxal_studio/kratosjs-nestjs` runs the shared HTTP contract suite on real Nest apps, on Express and on Fastify
  (`@nestjs/platform-fastify` 11.2.14 is a devDependency).
- For adapter authors: `classifyRequestBody`, `parseFormBody`, `readRawBody`, `compileClientFilter`,
  `compileAddressList`; `AdapterInitContext.clientAllowed`; `BodyLimitTable.match()` also returns the route's
  `body` and whether a panel route `matched`; `AdminSpaService.indexHeaders()` (the shell's headers).

- The auth store on MikroORM: `MikroOrmAuthStore` (SQL and MongoDB) implementing `AuthStore` (`src/auth/store/types.ts`), with conditional touches (never of a rotated session), an atomic `sessions.rotate` (of parallel rotations of one session exactly one makes a successor; the old row gets `rotatedAt` and keeps only its grace), an atomic one-time-code consume (conditional delete / increment, never past `maxAttempts`), atomic database-backed rate-limit counters, and a batched `prune()` that leaves rows renewed while it runs. Exported `authEntities(kind)`, `authMigrations(dialect?)`, `AUTH_MIGRATION_NAME`, `scheduleAuthStorePrune(store, options)` (start + every 24 h, unref'd timer), and `runAuthStoreContract(name, makeStore, { describe, it, expect })`, the shared test suite every store passes, with the store types. (plan section 3)
- Guards: `sessionGuard({ users, idle, absolute, cookie, sameSite })` and `tokenGuard({ users, maxLifetime, maxPerUser, grantable })`, several of each, each bound to one user source (`entityUsers()`, `defineUserSource()`, `memoryUsers()` on the testing subpath); route options `{ guard, abilities }`, `requireAuth/optionalAuth/viewAuth/csrfProtection(panel, { guard })`, `req.auth` (`{ guard, userSource, user, session | token }`, also on `RequestContext`). (plan section 3)
- Personal access tokens: `panel.auth().tokens.create/list/revoke`, abilities (none by default, `'*'` only explicitly, 403 `missing_ability`), expiry (90 d by default), 20 per user, 10 creations an hour; stored as HMACs, the secret shown once.
- Sessions: `revokeSessions({ users, id }, { tokens })` takes effect on the next request; `rotateSession` (10 s grace for the old id); `listSessions`; `logout { everywhere }`; deleting a user through a resource deletes their sessions and tokens; `canSignIn` and the user lookup run on every request.
- Sign-in methods: `password()` and `defineSignInMethod()`; challenges (`registerAuthChallenge`, contract unchanged) run on a pending session row with their own HttpOnly cookie and step lifetime; `GET /auth/csrf` answers the pending sign-in's token too, so a reload in the middle of 2FA still works.
- Auth events, ids only: `panel.auth().on('signed_in' | 'sign_in_failed' | 'signed_out' | 'challenge_passed' | 'challenge_failed' | 'session_revoked' | 'token_created' | 'token_revoked', fn)`; challenge events carry `type`, `userId` and `enrolment` (true for a 2FA set-up step). (Gamnoid #49)
- The shared HTTP contract suite has an auth section (cookie flags, `/me`, logout, revocation, rotation, CSRF, bearer abilities, two guards, challenges), run on every adapter; OpenAPI documents a security scheme per guard of a route.
- `routeRateLimit({ by: 'user' })` counts per user source and id.
- `emailCode({ send })`: sign in with a code mailed to the address (`POST /auth/email-code`, then `POST /auth/login { provider: 'emailCode', email, code }`); 6 digits, 10 minutes, 5 tries per code, codes stored as keyed hashes, the same answer for unknown addresses, mail sent after the answer, `onNewUser` to sign up; also a step-up confirm method. (Gamnoid #1)
- Limits across codes in the auth store (`kratos_auth_counters`), shared by every instance: failures per address (10/24 h) and IP (50/24 h), sends per address (5/h) and IP (20/h), for email codes, password reset and email change (`limits`). (Gamnoid #1)
- `passwordReset({ send })`: `POST /auth/password-reset` and `/password-reset/confirm` (revokes every session and token, mails "password changed"); email change with confirmation of the new address (`POST /auth/email-change`, fresh `email.change`, and `/email-change/confirm`, which mails the old address and rotates the session).
- `oauth.github()` and `oauth.google()` over `fetch` (no SDK): PKCE S256, `state`, `nonce` and RFC 9207 `iss` checks, a single-use 10-minute flow row in the auth store bound to the browser by an HttpOnly SameSite=Lax cookie, Google ID tokens verified against JWKS (RS256 pinned, unknown `kid` refetched at most once a minute, `iss`/`aud`/`azp`/`exp`/`iat`/`nonce`), `hostedDomain`, GitHub's verified primary email only. Callback failures come back as redirects with `?kratos_auth_error=<code>`; a 2FA step as `?kratos_auth=challenge`. (Gamnoid #3, #16)
- Linked identities: `link: 'never' | 'verifiedEmail'` (Google; never on the panel guard, never for a user with a required challenge or `isPrivileged`, unless `allowPrivileged`), `onNewIdentity(profile, ctx)`, `notify`, and a separate signed-in link flow bound to the session that started it (`GET /auth/identities`, `POST /auth/identities/:provider/link|unlink`, fresh auth required). `oauthRedirectOrigins` now applies. (Gamnoid #3, #16)
- Step-up: `requireFreshAuth(panel, { within, methods })`, `panel.route(…, { freshAuth })`, `Action.requireFreshAuth()`, `panel.auth().assertFreshAuth(req, name)`; `GET /auth/confirm`, `POST /auth/confirm/start`, `POST /auth/confirm` (rotates the session); `panel.registerConfirmMethod({ name, challengeTypes, isAvailable, verify, start })` (`password` and `emailCode` built in); a default list `DEFAULT_FRESH_AUTH_ACTIONS` (`tokens.create`, `identities.link`, `identities.unlink`, `password.change`, `email.change`, `2fa.setup`, `2fa.disable`, `2fa.regenerate`, `2fa.reset`, `permissions.save`) tuned with `auth({ freshAuth: { within, require } })`. Answers `403 fresh_auth_required` with the methods to use. (Gamnoid #8, #38)
- Auth events: `identity_linked`, `identity_unlinked`, `fresh_auth_passed`, `fresh_auth_failed`, `password_reset_requested`, `password_reset_failed`, `password_reset_completed`, `email_change_requested`, `email_changed`. (Gamnoid #49)
- `GET /auth/csrf` answers `pendingChallenge: { type }` with `pendingCsrfToken`, so a sign-in that paused for 2FA (after OAuth, or a reload) continues.
- Admin client: the login page renders a method's `button.fields`, email-code sign-in, OAuth buttons, "Forgot your password?" and reset links, and OAuth callback errors; a "Confirm it is you" dialog answers `fresh_auth_required` (password, email code, or a plugin's challenge component) and resends the request; `FreshAuthProvider`, `FreshAuthDialog` and `setFreshAuthHandler` are exported. The views router fetches the page's new `csrfToken` and resends a write once on 419.
- The shared HTTP contract suite covers step-up and an OAuth round trip on every adapter.
- Unlinking an identity that is the user's last way to sign in is refused with `409 last_sign_in_method` (a password with `password()`, email codes with `emailCode()`, or another provider's identity must remain); fresh auth is still required for an unlink that is allowed. Taken as recommended, owner to confirm. (Gamnoid #3, #16)
- `oauth.google()` is a step-up confirm method for users with a Google identity: `POST /auth/confirm/start { method: 'google', redirect }` answers `{ status: 'redirect', url }` (Google with `prompt=login&max_age=0`, bound to the session that started it); the callback checks the account is the user's own (`confirm_identity_mismatch`) and that the ID token's `auth_time` is after the start (`reauthentication_required`), both counted in the factor budget, then gives the session that started it a new id (as `POST /auth/confirm` does: the callback sets the new session cookie, the old id stays unconfirmed for its grace period) and comes back with `?kratos_auth=confirmed`. `POST /auth/confirm` refuses it with `400 confirm_use_start`. GitHub has no re-login parameter and is not a confirm method: GitHub-only users need `emailCode()`. The admin's confirm dialog shows such a method as a "Sign in with Google" button. (Gamnoid #8, #3, #16)
- `ConfirmMethod.label` and `ConfirmMethod.redirect`, `ConfirmMethodContext.reply`; `GET /auth/confirm` and `fresh_auth_required` list `label` and `redirect: true`; `AuthApiClient.startRedirectConfirm(method, redirect)` in the React client. (Gamnoid #8)
- A production `start()` warns for each OAuth method without `redirectUri` (its callback URL is otherwise built from the request's `Host` header); the docs now say to set it in production. (Gamnoid #3)
- `panel.auth().revokeOtherSessions(req, { tokens? })`: ends every session of the request's user (every guard, sign-ins half done included) except the request's own, found by the session id hash the request presented, never by when it was created; tokens too with `{ tokens: true }`; `401 missing_credentials` without a session, `409 session_rotated` for an id in its rotation grace; emits `session_revoked`. The profile plugin's "sign out other sessions" and password change can use it (they matched sessions by `createdAt`, so two sign-ins in one millisecond ended every session). (E2 review)
- `ChallengeVerdict`: an `AuthChallengeProvider.verify` may answer `{ passed, confirms }`. A passed sign-in step of a confirm method's factor stamps that method as freshly confirmed; `confirms: 'recovery'` stamps that name instead and `false` stamps nothing (a verdict can only narrow what the step proves: the name of another registered confirm method, such as `password` or `emailCode`, is not stamped), so a sign-in with a 2FA recovery code no longer counts as a fresh `totp` confirmation (actions that require `totp` ask for a code). Taken as recommended, owner to confirm; the 2FA plugin must answer `{ passed: true, confirms: 'recovery' }` for a recovery code. (E2 review, Gamnoid #38)
- `FactorBudget.reserve(method, userSource, userId)` and `release(...)` on `panel.auth().factors` (and a sign-in method's `ctx.factors`): see Security.

### Fixed

- `import { Panel } from '@maxal_studio/kratosjs'` no longer fails with "Cannot find package
  '@aws-sdk/client-s3'" when the optional AWS SDK is not installed. (Gamnoid #26)
- `kratosAdminVite({ vite: { optimizeDeps: { include } } })` adds the app's ids to KratosJs's
  pre-bundle list instead of replacing it (which broke the dev admin client), and ids the app cannot
  resolve itself (pnpm: `react-hook-form` lives under kratosjs-react) are named through the KratosJs
  package that depends on them (`@maxal_studio/kratosjs-react > react-hook-form`); ids nothing provides
  are left out, so vite no longer warns "Failed to resolve dependency". Same for `kratosViewsVite`.
  (Gamnoid #34)
- `kratosjs make resource --id uuid` in a MongoDB app is refused, as `kratosjs new` refuses it, instead
  of silently writing ObjectId keys. (Gamnoid #23)
- The skill's entity examples, the database and resource docs, and the scaffolded `User` and
  `make resource` entities are typed `EntitySchema<Row>` without the `properties: { … } as any` cast,
  which hid misspelt options and wrong `kind`s; the skill shows the annotation a self-referencing entity
  needs. A test type-checks the skill's entity files and the generated entities, and fails on any
  `as any` in the skill's code without a `// why:` comment. (Gamnoid #22)

- SQLite search for a term with `%` or `_` matched nothing (no default LIKE escape character) and PostgreSQL search was case-sensitive, also for a search field or query-builder rule through a relation (`owner.name`, `owner->name`). (Gamnoid #17)
- `registerResourceHooks` called after the resource was registered merged its hooks twice, so each ran twice. (Gamnoid #40)
- A relation create whose `localKey` is not a form field (e.g. `code`) stored no foreign key: the parent's key is now read from the stored parent row. (Gamnoid #32)
- A single-record read that failed in the database answered 404 instead of 500; a hook's 429/403 on a bulk read was swallowed. (Gamnoid #44)

- An action handler that returned nothing answered 500 (`result.success` of undefined). It now answers as a success. (found while documenting the 5.0 plan)
- `BaseResource.getLabel()` cut the slug's last character whatever it was (`staff` → `Staf`, `categories` → `Categorie`). It now drops only an English plural ending (`users` → `User`, `categories` → `Category`, `addresses` → `Address`, `staff` → `Staff`). (found while documenting the 5.0 plan)
- A page that showed one widget in several blocks ran the widget once per block. It now runs once per page answer. (Gamnoid #10)

- `NestAdapter.close()` (run by `panel.stop()`) no longer closes the server Nest owns: on Fastify it closed
  Nest's whole instance. It closes only the admin client's Vite dev server. `FastifyAdapter.close()` and
  `HapiAdapter.close()` leave a shared instance/server (`{ app }`) open unless their own `listen()` started it.
- The Hapi adapter sends the panel's security headers on its static files and admin client on a shared server too.
- The Koa adapter on a shared app keeps koa-bodyparser's defaults (JSON and forms) for the app's own routes.
- The Hapi adapter answers CORS preflights (`OPTIONS` with `Access-Control-Request-Method`) with 204, like the
  other adapters; it answered 404.
- The Express adapter answers an unknown path on an app it owns with the panel's JSON 404 when no panel
  handler is installed, instead of Express's HTML page.
- The admin shell no longer reads `$'`, `$&` or `` $` `` in the panel title or a translation as replacement patterns
  (they copied parts of the page into it).
- On an app the Koa adapter owns, an error outside the panel's routes (an unreadable static file) answers in the
  panel's error shape with the security headers; Koa's own error answer dropped every header.
- NestJS on Fastify with the admin client: `app.listen()` threw "Not found handler already set" (the adapter set
  fastify's not-found handler for the admin client's pages, and Nest sets its own). On a shared Fastify instance
  the admin client's pages are now `GET <panelPath>/*` routes; unknown paths stay the app's.

- A second `Panel` in one process (a config reload, a test that restarts the panel, even after the first one's `stop()`) failed at entity discovery with `MetadataError: Duplicate table names are not allowed: admin_permissions`. A long-lived entity (the app's `User`) kept a relation to the schema a plugin built for the first panel (the permissions plugin patches `User.role` once per process, and builds a fresh `AdminPermissions` schema at every register), so MikroORM discovered both. The panel now points such relations at its own schema of that name and table before building the ORM (a relation to another entity with the same class name and another table is left alone); an ORM that is already running keeps what it discovered. The auth store's entities are one schema per table for the whole process. (Gamnoid #48)
- A panel's own and its plugins' migrations no longer hide an app's migrations folder: with `migrations.path`/`pathTs` and no `migrationsList`, MikroORM read only the list KratosJs set (its migrations and the plugins'), so the app's own `orm.migrator.up()` found nothing of its folder. The list is now set only for the start's run. (G1a review)

- The default email sign-in failed for a `lazy` password column and for an email stored in other capitals. `password()` populates the password field and compares emails case-insensitively. (Gamnoid #28)
- No auth event for a failed challenge step or a 2FA enrolment. (Gamnoid #49)
- Deleting a user removed its sessions, tokens and identities in separate statements; it is one `AuthStore.deleteUser()` call, one transaction on SQL. (G1b review)
- The admin login page ignored a custom method's `button.fields` and always asked for an email and a password.
- A views form write after the session's CSRF token rotated (a sign-in or confirmation in another tab) failed with 419; the router now refreshes the token and retries once.
- Google ID-token checks fetched the JWKS twice when the cache had expired and the token's `kid` was unknown; one fetch per call now. (Gamnoid #16)
- Stale comments and module docs said the permissions plugin adds `role` through `extendUser`; it wraps the user source's `serialize`. (Gamnoid #29)
- Docs: `migration:create --initial` fails once the app has booted (KratosJs's own migration is recorded); the database guide and the skill give the order that works. (G1a review)
- `createTestClient`: after `login()` answered a challenge, a `GET /auth/me` (a `401` carrying the sign-in flow token) made the next `POST /auth/challenge` answer `419` twice (the retry fetched `csrfToken`, not `pendingCsrfToken`). The client keeps the pending sign-in's token for `/auth/challenge`. The server never changed the pending sign-in; the admin client already retried with `pendingCsrfToken`. A contract-suite test covers every adapter. (E2 review)
- Test servers could be answered by another test's server on macOS ("createTestClient: could not get a CSRF token (404)"): `InMemoryHttpAdapter` and the adapter contract suite listen on `127.0.0.1`, where a second bind on the same port fails with `EADDRINUSE`. (W6 merge flake)
- `createTestClient(panel).actingAs(user)` failed under MikroORM's default `allowGlobalContext: false` ("Using global EntityManager instance methods for context specific actions is disallowed"): it runs outside a request and the user source looked the user up on the global EntityManager. Outside a request a user source now gets a fork (inside one, the request's EntityManager as before). Test: `test/actingAsGlobalContext.test.ts`. (E2 review: every `actingAs` of the 2FA plugin's real-flow tests)
- The NestJS package's integration test listens on `127.0.0.1` like the contract suite (W6 merge flake).

### Security

Described above, and security-relevant:

- Sign-in state is server-side: opaque sessions in the auth store, in HttpOnly cookies (`__Host-` and `Secure` in
  production), and personal access tokens stored as HMACs; logout, `revokeSessions` and a disabled user end them on
  the next request. No JWT, no refresh token. See "Sign-in is session and token guards". (Gamnoid #4, #27)
- CSRF tokens are bound to the session: a cookie write from another site is `403 cross_site_request`, a wrong token
  `419 csrf_mismatch`; forms opt in per route and take `_csrf`. See "CSRF is bound to the session" and "Panel routes
  take JSON only". (Gamnoid #13)
- An `Authorization: Bearer` header selects token guards only (a bad bearer is a 401 even with a valid cookie, and the
  panel API takes only its session guard); other schemes are ignored.
- A production `start()` refuses a panel without `auth()`, the `MemoryAuthStore` (outside `NODE_ENV` `development` or
  `test`), and a secret under 32 characters.
- Step-up: minting a token from a request, linking or unlinking an identity, changing the email, the 2FA plugin's
  changes, saving permissions and (in the profile plugin) a password change without the current password need a
  sign-in or confirmation from the last 5 minutes; wrong answers spend one
  budget per user and factor (10 in 15 minutes) across sign-in, `POST /auth/confirm` and challenges, and a throwing
  confirm method spends it too. (Gamnoid #8, #38)
- A Google step-up confirmation gives the session that started it a new id, like `POST /auth/confirm`.
  (Gamnoid #8, #16)
- A challenge's `ChallengeVerdict` can only narrow what a sign-in step proves: it cannot stamp another registered
  confirm method, and a 2FA recovery code does not count as a fresh `totp`. (Gamnoid #38)
- OAuth sign-in finds users by the provider's account id, never by email; Google links by verified email only for
  addresses Google is the authority for, never on the panel guard or for privileged users. (Gamnoid #3, #16)
- An export must name its export action, `exportable(false)` is enforced by core, row and bulk actions need records,
  and page widget blocks follow their resource's access, so none of those checks can be skipped. (Gamnoid #7, #8,
  #12, #41)
- Reads fail closed: empty filters filter, one `scope` hook covers every read, and refusals keep their status.
  (Gamnoid #40, #42, #44, #45)
- Stricter security headers and a real document CSP on every response; the admin shell has no inline script.
  (Gamnoid #20, #39)
- Passwords: bcrypt cost 12, refused over 72 bytes, rehashed on sign-in.

Fixed:

- A refresh token stayed valid after it was used and after logout; access tokens kept working after `revokeSessions` until they expired. Sessions are rows in the auth store: logout, revocation and a disabled user end them on the next request. (Gamnoid #4, #27)
- Behind a password-protected proxy (HTTP Basic) every admin API call and session route answered 401: any `Authorization` header counted as a token. Only `Bearer` does now. A `{ body: 'form' }` route refused bearer requests (it asked them for a CSRF token). `__Host-` session cookies were never cleared in a browser (logout, a dead session): the clearing Set-Cookie had no `Secure`. The shim now maps `jwt.cookie.sameSite`. (G1b review)
- `afterAuthenticate` changes to the user were lost when a challenge followed; `logout { everywhere }` with an expired access token revoked nothing; the panel API was open in production when `auth()` was missing. (plan section 1, G1b review items)
- An OAuth `redirect` such as `/..//evil.example` (dot segments a URL parser folds into a protocol-relative `//evil.example`) passed the same-origin check and sent the browser to another host; such paths are refused (`400 invalid_redirect`). (Gamnoid #3)
- Google `link: 'verifiedEmail'` linked any address with `email_verified: true`; it now links only addresses Google is the authority for (`@gmail.com`, or the Workspace `hd` domain's own), so a Google account made long ago with a work address can't take over the account of whoever has that address now. `profile.emailAuthoritative` says which. (Gamnoid #16)
- A password reset token kept working after the password was changed another way (profile, admin, another reset); tokens are now bound to the current password hash. (security review H7)
- An export action with `requireFreshAuth()` could run through the export endpoint without a confirmation; the endpoint checks it, and every action of the name is checked (not only the first). (Gamnoid #8)
- OAuth requests to the provider had no timeout and no size limit; `timeout` (default `'10s'`) and a 1 MiB cap per answer (token, user, emails, JWKS). (Gamnoid #3)
- Code and reset addresses with `<>()[]\,;:"` (read by a mailer as a list or a display name) are refused with `email_invalid`. (Gamnoid #1)
- The admin client follows an OAuth start answer only to an `http(s)` URL.
- Global search built the record title and featured image from the full row, so `recordTitleAttribute` (or a title function) could show a column the user's table hides; hidden columns are left out first. (Gamnoid #30)
- Password sign-in with an unknown email spent no factor budget, so with `loginAttempts.perIdentifier` above `factorAttempts.max` an account answered `429` sooner than an unknown address, telling them apart; unknown addresses spend a budget of their own. (Gamnoid #38)
- **Parallel guesses could each be checked against the factor budget** (Gamnoid #38, found by E2: the profile plugin's 4.x "at most 5 parallel guesses" test). Core read the budget (`blocked`) before checking an answer and counted it (`failed`) after, so N parallel wrong guesses all found it open. Every attempt is now reserved with one atomic `counters.increment` before the check (`factors.reserve`): of parallel guesses at most `factorAttempts.max` are checked and the rest answer `429`, on `MemoryAuthStore` and the MikroORM store (a single `hits = hits + 1` update; it reads the count back after, so in a burst it may refuse slightly early, never late). Covers password sign-in (accounts and unknown addresses alike), `POST /auth/confirm`, sign-in challenges of a confirm method's factor (`2fa-totp`) and the Google confirm callback. Plugins that check a factor themselves (the 2FA settings routes, the profile plugin's current-password check) must move from `blocked` + `failed` to `reserve` (then `succeeded` on a right answer). Test: `test/factorBudgetRace.test.ts`.
- The admin shell escapes the panel title and favicon path in the HTML, and the settings JSON escapes `<`, `>`, `&`
  and U+2028/2029, so a title or a catalog value cannot break out of the page. (Gamnoid #39)
- Express and Koa matched a panel route's body rules case-sensitively while their routers do not: `POST /API/AUTH/LOGIN`
  with a form body reached the route without the 415 (Koa parsed the form) or the early 401. The rules now match
  every spelling the router matches.
- `allowIps` checks the panel's not-found answer on a shared app with the address the adapters check (the socket,
  through the panel's `trustProxy`), not the framework's `req.ip`.
- The request's own `Host` header is held to the pattern `X-Forwarded-Host` already had (letters, digits, `.`, `-`,
  `:`, IPv6 brackets): a value with `\` `/` `?` `#` `@` or spaces leaves `req.host` undefined, on every adapter, so
  the OAuth callback built without `redirectUri`, relation API URLs and `reply.back()` can't be pointed at another
  site by a crafted Host. Test: `test/requestHost.test.ts`.

**npm audit** (lockfile of this release, before the 5.0.0 bump). Every range that pulls the fixed versions already
allowed them, so no `package.json` changed and fresh installs of the published packages get them too.
`npm audit --omit=dev`: 0 vulnerabilities.

| Package                       | Lockfile                                                                                                | Advisory                                                                                   | Reached by                                                                                                                                                                                                  | Status                                                    |
| ----------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `semver`                      | 6.3.1 → 6.3.2; 7.8.5 → 7.8.6 (under `fastify`); 7.8.4 → 7.8.6 (under `mongodb-memory-server-core`, dev) | GHSA-rfgr-cjwv-66j6 (moderate, ReDoS in range parsing)                                     | shipped transitively (`@vitejs/plugin-react` → babel; `fastify`), not reached: no KratosJs code parses semver ranges from input (fastify checks its plugins' declared ranges, babel compares build targets) | fixed                                                     |
| `parse5` (with `entities`)    | 8.0.1 → 8.1.1 (`entities` 8.0.0 → 9.0.0)                                                                | GHSA-wp8c-jm64-5g84 (high)                                                                 | `jsdom`, dev only                                                                                                                                                                                           | fixed                                                     |
| `vite` (under `vitepress`)    | 5.4.21                                                                                                  | GHSA-p4f5-76q4-ffq7 (critical, network-exposed dev server) and older dev-server advisories | `vitepress` 1.6.4, the docs site's dev server only (`examples/docs`, never published or shipped)                                                                                                            | left: no stable fix (only a vitepress 2.0 alpha is newer) |
| `esbuild` (under `vitepress`) | 0.21.5                                                                                                  | GHSA-67mh-4wv8-2f99 (moderate, dev server)                                                 | the same                                                                                                                                                                                                    | left: as above                                            |

KratosJs's own `vite` (7.3.8) and `esbuild` (0.28.1) are not affected.

After that triage `npm audit --omit=dev` reported `koa` (GHSA-hmmp-q352-cg4j, low: a Host header with URL
delimiters passes `ctx.host`/`ctx.hostname` checks while URLs built from it point elsewhere; `<= 3.3.0`).
`@maxal_studio/kratosjs-koa` now needs `koa` `^3.3.1` (lockfile 3.2.1 → 3.3.1, with `cookies` 0.9.1 → 0.9.2 and
`on-finished` 2.4.1 → 2.4.2), and core itself no longer trusts such a header on any adapter (see Fixed below):
`npm audit --omit=dev` finds 0 vulnerabilities again.

### Plugins

Every official plugin moves to **5.0.0** with `peerDependencies` on `@maxal_studio/kratosjs` (and, where it has a
client, `@maxal_studio/kratosjs-react`) `^5.0.0`; for KratosJs 4 stay on the `4.x` plugins, which npm refuses to
install next to 5.0. Upgrade them together with core. The lines below are headlines: each plugin's CHANGELOG has the
full list (some follow-ups are still being added there before the release).

- **`@maxal_studio/kratosjs-plugin-2fa`**: TOTP becomes a core confirm method
  (`requireFreshAuth(panel, { methods: ['totp'] })`, `POST /auth/confirm`; recovery codes are refused for step-up),
  wrong codes spend core's one budget per user (sign-in, confirm and the settings routes), an admin `resetAction()`, `reencryptAll()`, and
  `two_factor_*` auth events. Action needed: `encryptionKey` is required in production (the key 4.x derived from the
  JWT secret stays a previous key until `reencryptAll()`); setting up, turning off and replacing recovery codes need
  fresh auth; the settings routes' own limit is replaced by core's `totp` budget. (Gamnoid #14, #18, #38, #49)
  [CHANGELOG](https://github.com/maxal-studio/kratosjs-plugin-2fa/blob/main/CHANGELOG.md)
- **`@maxal_studio/kratosjs-plugin-logging`**: logs core's auth events (sign-ins, refusals, sign-outs, 2FA, fresh
  auth, sessions, tokens, linked accounts), `retentionDays`, `redact` / `hashFields`, `logErrors` / `redactError`,
  `entities` / `migrations` exports, a read-only Logs resource, and hooks on resources registered after it. Action
  needed: run the migration that indexes `log.timestamp`; auth events are logged by default (`'auth'` in
  `operations`); error rows use the operation `error`; list search and filter values are stored redacted; action
  downloads are stored as metadata only; log rows are personal data, so set `retentionDays`. (Gamnoid #11, #21, #33,
  #46, #47) [CHANGELOG](https://github.com/maxal-studio/kratosjs-plugin-logging/blob/main/CHANGELOG.md)
- **`@maxal_studio/kratosjs-plugin-profile`**: moves to the guard session API, with the user's sessions, tokens and
  linked accounts on the Security tab. Action needed: a password change ends the user's other sessions and revokes
  their tokens (a 4.x plugin under KratosJs 5 silently ended nothing); the current password counts on core's
  `password` factor budget; changing a password without the current one, or an email without a password, needs fresh
  auth. [CHANGELOG](https://github.com/maxal-studio/kratosjs-plugin-profile/blob/main/CHANGELOG.md)
- **`@maxal_studio/kratosjs-plugin-permissions`**: puts the role id on the signed-in user itself, field and column
  levels (`'all'`, `'editable'`, `'readonly'`, …), `export` grants, grants for core's `'action'` operation,
  `fixedRoles`, an editor save that runs the `admin-roles` hooks and needs fresh auth, `403 widget_denied`, and
  `entities` / `migrations` / `roleColumnMigration()`. Action needed: exports need `export: true`; actions need `read`
  and the action, not `update` (`.writes()` actions still need it); widgets answer `403`; role slugs never change and a
  role in use cannot be deleted; the editor save refuses unknown, mismatched and super admin roles; page block keys
  changed (save page permissions again); saving permissions and giving a user a role need fresh auth; an app's
  `extendUser` that adds `role` can go. (Gamnoid #29, #30, #31, #33, #36, #37, #41) [CHANGELOG](https://github.com/maxal-studio/kratosjs-plugin-permissions/blob/main/CHANGELOG.md)
- **`@maxal_studio/kratosjs-plugin-csv-export`**: a table with `exportable(false)` cannot be exported at all
  (`403 export_disabled`, which core 5.0 now enforces for every exporter), roles export with the permissions plugin's
  `export: true` grant, and `panel.getExporter('csv')` refuses a slug that is not a resource of the panel.
  `@maxal_studio/kratosjs-react` is an optional peer (the plugin has no client part). (Gamnoid #12)
  [CHANGELOG](https://github.com/maxal-studio/kratosjs-plugin-csv-export/blob/main/CHANGELOG.md)

### Dependencies

Added:

- `@nestjs/platform-fastify` 11.2.14, a **devDependency** of `@maxal_studio/kratosjs-nestjs` (MIT, 109 KB unpacked),
  so the HTTP contract suite runs NestJS on Fastify. It brings into the lockfile `@fastify/formbody` 8.0.2 (MIT,
  15.7 KB) and that package's own `fastify-plugin` 5.1.0 (MIT, 42.5 KB; the top-level `fastify-plugin` 6.0.0 was
  already there). Published packages are unchanged.
- `@mikro-orm/sqlite` 7.2.16, a **devDependency** of `@maxal_studio/kratosjs-plugin-profile` (MIT, 20 KB unpacked), so
  its tests run on a real database. It pulls `@mikro-orm/sql` 7.2.16 (MIT, about 1.2 MB on disk), `better-sqlite3`
  13.2.0 (MIT, about 27.8 MB, a native module), `kysely` 0.29.10 (MIT, about 1.75 MB) and `node-addon-api` 8.9.2
  (MIT, about 420 KB on disk). Dev only; the published plugin is unchanged.

Removed:

- `jsonwebtoken` (9.0.3, a dependency of `@maxal_studio/kratosjs`) and `@types/jsonwebtoken` (9.0.10, dev): sessions
  and tokens replace JWTs.

Moved:

- `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` from `dependencies` to `devDependencies` of
  `@maxal_studio/kratosjs`; they stay optional peers (see "Action needed"). (Gamnoid #26)

Raised: `koa` `^3.2.1` → `^3.3.1` in `@maxal_studio/kratosjs-koa` (MIT, 71 KB unpacked; GHSA-hmmp-q352-cg4j).

Lockfile only, no `package.json` change (see Security): `semver` 6.3.1 → 6.3.2 and 7.8.5/7.8.4 → 7.8.6 (ISC),
`parse5` 8.0.1 → 8.1.1 (MIT, dev) and `entities` 8.0.0 → 9.0.0 (BSD-2-Clause, dev).

## 4.0.0 — Hardening (2026-12-19)

A security and consistency release driven by running KratosJs in production. All
`@maxal_studio/kratosjs-*` packages move to `4.0.0`. Upgrade guide:
[Migrating to v4](https://docs.kratosjs.com/migration-v4).

### Action needed

- **Two-factor attempt counts live in the rate-limit store.** Wrong sign-in step answers (and
  plugin-2fa's turn-on/turn-off codes) were counted in each process's memory, so every
  instance behind a load balancer allowed the full limit, and two right answers sent to two
  instances at once both signed in. They are now counted in `panel.http({ rateLimitStore })`
  like password sign-ins; with several instances, give the panel a shared store (Redis). A
  token can be answered correctly only once, on any instance (its mark outlives it by a
  minute, for instances whose clocks differ). A refused answer stays counted (a fixed window
  keeps its end). `panel.getRateLimitStore()` now returns the panel's wrapper around the store
  you gave, not that object. If the shared store fails,
  the panel logs it and counts in this process until it answers (`withMemoryFallback()`),
  then adds what it counted meanwhile to the store's counts until that window ends,
  so a Redis outage neither fails every sign-in nor turns the limits off; route limits,
  which let requests through, now count in memory too. `ChallengeAttemptLimiter` now
  takes the store (`new ChallengeAttemptLimiter(limits, store, prefix)`); `reserve()` and
  `recordSuccess()` are async, `reserve()` answers `{ allowed, reason, retryAfterMs }`, and
  `blockedBy()`, `isBlocked()`, `userRetryAfterMs()` and `recordFailure()` are gone. Only
  code that made its own limiter changes.

- **Sign-in step answers say what to do next.** Too many wrong answers on one challenge token
  now answer `429 { code: 'challenge_locked' }` ("go back and sign in again"; was
  `too_many_attempts`); too many for the user stay `too_many_attempts`, with `Retry-After`
  and the wait in the message. An expired or unknown token answers
  `401 { code: 'challenge_expired' }` (was `unauthorized`, "Invalid challenge"). Clients that
  switch on these codes update.

- **Admin colours meet WCAG AA contrast.** In dark mode the text on primary and danger
  buttons is near-black (`--kratos-accent-fg`, new `--kratos-danger-fg`: white was 3.7:1);
  the focus ring is the full accent (`--kratos-ring`, was 35%) with an offset on buttons;
  input borders are darker (`--kratos-input-border`: `#8b8f97` light, `#6b6b73` dark) and a
  focused invalid field shows a red ring. An app that overrides these tokens checks its
  values: 4.5:1 for button text, 3:1 for the ring and borders against the surface. With a hex
  `accentColor`, the panel picks white or near-black text on it, whichever reads better.

- **`KratosRequest` has `id` and `log`; `KratosReply` has `statusCode` and `getHeader()`.**
  `buildKratosRequest()` and `createReply()` fill them, so adapters built on them need no
  change. Hand-made request or reply objects (test mocks, custom adapters) must add them.
- Every response of the panel and your routes carries `X-Request-Id`, and error bodies carry
  `requestId`. Tests that compare whole error bodies with `toEqual` should use `toMatchObject`.
- **One error shape: `{ message, code, details? }`.** Every framework error answer now has a
  `code` (`not_found`, `validation_failed`, `internal_error`, `payload_too_large`,
  `invalid_json`, …), on every adapter (Fastify and Hapi answered body errors in their own
  formats, and unknown paths without a code). Auth answers carried only `error`: they now
  carry `message` and `code`, with `error` kept as a copy until 5.0. Clients that read
  `error` from auth answers should read `message`.
- **Route paths are literal segments and `:name` parameters only.** `panel.route()` refuses
  `*`, `?`, `(…)`, `{…}` and `+` (they matched differently per adapter, and wildcard routes
  lost their body limits). Use `panel.notFound(handler)` for catch-all answers.
- **Custom HTTP adapters: apply the static caching rules (F4).** The HTTP contract suite now
  checks `Cache-Control` and precompressed `.br`/`.gz` serving of static mounts and the admin
  bundle. Use `resolveStaticFile()` (or `mountCacheControl()` / `adminFileCacheControl()`), and
  send the SPA shell with `Cache-Control: no-cache`; see "Writing an adapter".
- **List rows sign only the `thumbnail` media variant (F5).** In a list answer, a media value's
  other variants come as `{ key, bucket }` without `url`. A custom cell that shows another
  variant in a table should resolve it on the server (`panel.resolveMediaUrl(row.image.variants.medium)`
  in `formatStateUsing`), or open the record, whose answer has every variant's URL.
- **Table widgets have their own request (F1).** `POST /:resource/list` no longer computes or
  returns `widgets`; `POST /:resource/widgets` (same body) answers `{ widgets: { [name]: data } }`.
  The admin client asks for widgets only when the search, filters, query builders or tab change
  (or after a save, delete or action), so paging and sorting no longer rerun every widget. A
  custom client that read `widgets` from the list answer must call the new route.
- **The admin page's injected settings are `window.__KRATOS_*`.** The server sets
  `__KRATOS_API_BASE_PATH__`, `__KRATOS_PANEL_PATH__` and `__KRATOS_I18N__` (not `__VALAJS_*`).
  A custom client reading the old globals must read the new ones. The `<!-- VALAJS_* -->`
  placeholders in an app's `index.html` still work; rename them to `<!-- KRATOS_* -->`.
- **Admin bundle size.** The admin client no longer forces one `vendor` chunk: icons, the rich
  editor and charts load on demand (about 1.7k small icon chunks in the build output). Serve
  the whole `dist/admin-client` folder, as before.
- **Everyone signs in again once.** Tokens are signed with keys derived from the JWT secret
  (one per token type, HS256 only), so 3.x tokens are refused. In production the secret must be
  at least 32 characters and not an example placeholder, or `start()` fails.
- **Cookie writes from other sites are refused (CSRF).** A `POST`/`PUT`/`PATCH`/`DELETE` that
  authenticates with the auth cookie answers `403 cross_site_request` when `Sec-Fetch-Site` (or
  `Origin`) says another site sent it. List a separate front end in
  `panel.http({ cors: { origin: [...], credentials: true } })`; bearer tokens are not affected.
- **`X-Forwarded-Proto`/`X-Forwarded-Host` need `trustProxy`.** They were honoured from any
  client; set `panel.http({ trustProxy })` behind a proxy.
- **Security headers on every response** (nosniff, `X-Frame-Options: SAMEORIGIN`,
  `frame-ancestors 'self'`, `Referrer-Policy`, `Cross-Origin-Opener-Policy`, HSTS in
  production). Turn off or change with `panel.http({ securityHeaders })`.
- **Sign-in attempts are limited** (10 per email, 100 per IP in 15 minutes, `429` with
  `Retry-After`). `auth({ loginAttempts })` changes or turns it off.
- **OAuth `redirect_uri`** must be a same-site path or an origin in
  `auth({ oauthRedirectOrigins })`; the callback runs the sign-in hooks and challenges.
- **`GET /meta` before sign-in returns only the branding.** Navigation and badges need a user.
- **Token lifetimes** accept `w`/`y`/long units and fail at start on anything unknown.
- **A `disk()` naming no media adapter** fails `start()` and answers `400` on save.

- **Locked fields are not saved.** A `disabled()`, `readOnly()` or `hidden()` field (also
  inside a hidden section) is not saved from the form any more; add `.dehydrated()` to keep
  saving it, or set the value in a `before*` hook. Actions must be declared in `table()`,
  their `formData` holds only the action form's fields, and lists accept only declared
  filters and sortable columns (see the migration guide's checklist). `ctx.http` in hooks
  is replaced by `ctx.request`, `ctx.ip` and `ctx.em`.

- **The admin client builds into `dist/admin-client/` (KJS-05).** `kratosAdminVite()` used
  `dist/admin`, the folder `tsc` writes `src/admin/*.ts` to, and Vite empties its output
  folder, so server code in `src/admin/` vanished from production builds. The server serves
  `dist/admin-client/` and still falls back to `dist/admin/`. Update deploy scripts or
  Dockerfiles that copy `dist/admin` by name.

- **Create and update answer `{ data: record, message, metadata }` (KJS-11).** The record
  was nested as `data.data`; clients and tests that read `body.data.data` must read
  `body.data`. Field formatters and media URLs now apply to the record on create too
  (they ran on the wrapper before, so they did nothing).

- **Validation runs before `beforeCreate`/`beforeUpdate` (KJS-07).** The order is now
  `beforeValidate` → validate → `afterValidate` → `beforeCreate`/`beforeUpdate` → save →
  `after*`. `before*` hooks see validated data, and fields they add are saved even when
  they are not in the form. A `before*` hook that fills a **required** form field must move
  to `beforeValidate`; one that parsed or reshaped input for the rules no longer needs to.

- **`requireAuth(panel)` fails closed.** It is resolved per request and answers `401` when
  the panel has no `auth()`; in v3 it let every request through in that case.
- **Errors are mapped by type, not by message (KJS-10).** A plain `Error` whose message
  contains "not found" was a 404; it is now a 500 ("Internal server error"). Throw
  `NotFoundError`, `ForbiddenError`, `ConflictError`, `BadRequestError` (or `HttpError`)
  from hooks and routes for every error the user should see.
- **`.numeric()` / `.integer()` fields compare `min`/`max` by value (KJS-08).**
  `TextInput.make('age').numeric().min(18)` used to mean "at least 18 characters"; it now
  means "at least 18". Text fields without those rules still count characters.
- **Cross-origin clients:** CORS is now off by default. Add
  `panel.http({ cors: { origin: ['https://your.app'], credentials: true } })`.
- **Large JSON bodies on your own routes:** the default limit is now `1mb`. Add
  `{ bodyLimit: '10mb' }` to those routes (`panel.route(method, path, { bodyLimit }, handler)`)
  or raise `panel.http({ bodyLimit })`. Media uploads keep `50mb` (`uploadBodyLimit`).
- **Fastify/Hapi:** move `new FastifyAdapter({ bodyLimit })` / `new HapiAdapter({ bodyLimit })`
  to `panel.http({ bodyLimit })` (the adapter option is deprecated).
- **Custom media delete calls:** send the `receipt` from the upload answer, or register a
  delete access-check hook (it now decides alone and sees `ctx.receiptValid`).
- **Error messages:** unexpected errors answer a generic `500`; throw `HttpError` subclasses
  for messages the client should see.
- **File fields need the upload's receipt.** On create, update and relation create, a file
  field key the record does not already hold must come as `{ key, receipt }` from the same
  user's upload to the field's bucket (`400` otherwise); a bucket sent by the client is
  ignored. The admin client does this. Clients that post bare keys of fresh uploads must send
  the `receipt` from the upload answer; your own routes that call
  `req.transformMediaFieldsForStorage(data, form)` over stored values must pass them as the
  third argument. Server code calling `panel.transformMediaFieldsForStorage(data, form)` is
  unchanged.
- **`FileUpload.disk()` now works.** It was serialized but never used: every file went to the
  default adapter. Fields with `disk('name')` now upload to and store in that adapter, which
  must be registered. Remove `disk()` calls that named an adapter you don't register.
- **The `1mb` default applies to the panel's own routes too** (create, update, actions,
  relations): a form whose JSON exceeds it (for example rich text with pasted base64 images)
  answers `413`. Raise `panel.http({ bodyLimit })` if your forms are that large.
- **Errors from other libraries keep no status.** Only `HttpError`s (recognised by a brand,
  also across module copies) answer their status. An error that merely has a `status` and a
  `toJSON()` — an HTTP client's error for an upstream call — is now a `500`, not that status
  with its JSON (which included request headers).
- **Auth routes hide unexpected errors.** `/auth/*` answered the raw message of any error
  thrown by a provider or hook. Now only typed errors keep their message and status; others
  answer `Sign-in failed` / `Authentication failed`. Throw `ForbiddenError('Account
disabled')` (or another `HttpError`) from auth hooks for messages users should see.
- **Plugins that fail to register stop `start()`.** The error was only logged and the panel
  ran without the plugin (with the permissions plugin, without permission checks).
- **Local private files.** `FileUpload.visibility('private')` on a `LocalMediaAdapter` field is
  now honoured: new files go to the private folder (`~private/` keys) and their URLs are
  signed for an hour. Don't use private visibility for images embedded in rich text, whose
  saved HTML keeps the URL.
- **Express apps the panel creates** answer unmatched paths with the panel's 404 from
  `start()` on, so raw routes added to `adapter.getNative()` after `start()` are never
  reached: add them before `start()` (or use `panel.route()`).
- **Export actions.** `POST /:resource/export` accepts as `action` only a header or bulk action
  of the table that exports to the requested format (`exportsTo(format)`); other names answer
  `403`.
- **Official plugins:** upgrade every `@maxal_studio/kratosjs-plugin-*` to `4.x` with this
  release (the `3.x` plugins need KratosJs 3). The 4.0 plugins also close security gaps:
  permissions lets only super admins manage roles and set a user's `role`; profile answers
  only profile fields, needs the current password and accepts only the user's own avatar
  upload; 2fa refuses to replace an active secret; logging redacts passwords, hashes, secrets
  and tokens; csv-export neutralises spreadsheet formulas. See each plugin's CHANGELOG and
  [Official Plugins](https://docs.kratosjs.com/plugins/official).

- **Browsers get HTML error pages from `panel.route()` routes.** A request with `Accept:
text/html` (a browser navigation) to a route that throws gets an HTML page with the
  error's status instead of the JSON `{ message }`. Add `panel.errorView('errors/Error')`
  (and `panel.notFound(...)`) for your own pages. API clients, `adminRoute` routes and
  client-router validation errors keep JSON. Replace `reply.status(404).html(...)` in view
  routes with `throw new NotFoundError()`.

- **Views pages are `Cache-Control: private, no-cache`.** A CDN or proxy no longer keeps
  them (they embed the visitor's CSRF token and user). For a page with nothing personal, set
  `reply.header('Cache-Control', 'public, max-age=300')` before `reply.view()`.

- **View props resolve concurrently.** `panel.viewShare()` functions and the function props
  of `reply.view()` run at the same time. If one relied on another having run first (or two
  wrote through the same `EntityManager`), compute it inside one function.

- **Views entries should import `virtual:kratos-views`.** In `src/views/entry-client.tsx`
  and `entry-server.tsx`, replace `import { pluginClients } from 'virtual:kratos-client'`
  with `import { pluginViews } from 'virtual:kratos-views'` (and `plugins: pluginViews`), and
  declare the module in `src/vite-env.d.ts` (see the migration guide). Entries that keep
  `virtual:kratos-client` still work, with every plugin's admin code in the bundle.
  **Plugins with Views pages** must add `"views": "<package>/<entry>"` to their `kratosjs`
  package.json field (the CMS plugin: `"views": "@maxal_studio/kratosjs-plugin-cms/client"`),
  or their pages are missing from `virtual:kratos-views`.

### Security

- **Repeater rows keep only their declared fields.** A client could store any extra keys (or
  non-object rows) in a repeater's JSON column. Rows must be objects; undeclared keys are
  dropped, nested repeaters too, and row fields are type-checked like the form's own.
- **Stored XSS in the admin client.** Modal titles, global-search titles and select labels
  rendered record values as HTML; rich text, `renderHtml` text and `stripHtml(false)` columns
  rendered unsanitized HTML, and `stripHtml` parsed it in the live document (an
  `<img onerror>` ran). They render as text or through DOMPurify (`SafeHtml`,
  `sanitizeHtml`); image and media links open only http(s) URLs.
- **Login `?redirect=`** accepted other origins and `javascript:`; only same-site paths now,
  checked after normalisation (`/.//evil.example` collapses to `//evil.example`), in the
  admin client, `intendedPath()`/`reply.intended()` and `reply.back()`.
- **No sign-in attempt limit.** `/auth/login` answered every guess. Sign-ins are now counted
  per email and per IP (`429` past the limit) before the password is checked, so parallel
  requests get no more guesses than the limit; a success clears the email's count and takes
  back its IP's (`RateLimitStore.decrement`, optional). Counts live in a pluggable store.
- **Disabled users kept signing in, and sessions could not be ended.** `canSignIn` refuses a
  user at password and OAuth sign-in and, with `userEntity` (the default user lookup), on
  `/auth/refresh` and `/auth/me`, so a deactivated user's session ends with its access token; `userFields.sessionVersion` + `panel.revokeSessions()` (or
  logout with `{ everywhere: true }`) end every refresh token issued before. `/auth/me` answered
  with the token's user when the lookup returned `null`; it answers `401` now.
- **OAuth bypassed two-factor and the sign-in hooks, and redirected anywhere.** The callback
  issued a session directly; it now runs `beforeAuthenticate`, `canSignIn`, `afterAuthenticate`
  and challenges. `redirect_uri` is limited to this site and `oauthRedirectOrigins`. The GitHub
  provider used unverified emails.
- **One key for every token type**, any algorithm the library accepted: an access token was
  checked only by its `type` claim. Each type now has its own derived key, HS256 only; weak
  secrets are refused in production.
- **Cross-site writes with the auth cookie** (CSRF from a sibling subdomain or with
  `sameSite: 'none'`) are refused; refresh and logout too.
- **Forwarded headers from any client.** `X-Forwarded-Proto`/`Host` set `req.protocol` and
  `req.host` (links, redirects) without a trusted proxy.
- **No security headers** on the admin client, Views and API (clickjacking, MIME sniffing).
- **`reply.back()` followed any `Referer`** (open redirect). Only same-site Referers now.
- **Views CSRF tokens were unsigned**, so a cookie planted from a subdomain passed. They are
  signed now, and in production the cookie is `__Host-kratosjs_csrf` (`Secure`, host-only),
  which a sibling subdomain can't set at all — signing alone did not stop a subdomain from
  planting a real token it fetched from the site.
- **Prototype keys in JSON bodies.** `__proto__` / `constructor.prototype` keys are dropped (or
  refused) on every adapter before a handler sees the body.
- **`/meta` and `/meta/badges` before sign-in** listed every resource and page and computed
  every navigation badge (often record counts); badges ignored `canView`.
- **A `disk()` with no adapter** saved the client's raw file value unchecked.
- **Empty or malformed sign-in bodies** answered `500`; they answer `400`.

- **Fields the form locks could be written.** Create, update and relation create saved every
  field of the form, so a client could set `disabled()`, `readOnly()` and `hidden()` fields
  and fields a plugin hides or makes read-only (the permissions plugin's field permissions
  were display-only). They are now dropped on the server; text fields only accept strings
  (the type checks used old component names and never ran), hidden inputs only plain values
  (an object created a related row through the ORM), and fixed select/radio options only
  their values.
- **Update, delete and actions skipped row scoping.** Update checked the find hooks but not
  `dataFilter`; bulk delete removed (and deleted the files of) every id sent, even ones the
  user could not open; actions loaded records without the find hooks and ran any handler of
  `actions()`, with unchecked form data. All three now load each record through the find
  hooks and `dataFilter` (`'update'`/`'delete'`); actions must be declared in the table the
  user sees and their form data is validated. Create and update answers go through
  `dataFilter`, and fields a plugin hides are left out of the answer.
- **List queries could read any column.** Filters, query-builder rules and sort went to the
  ORM as sent: `{ password: { $like: '$2b$10$a%' } }` or `owner->apiSecret` revealed a value
  character by character through the row count. Lists now accept only the table's declared
  filters (plain values), its query-builder constraints and tabs, and sortable columns;
  `perPage` is capped at 100 (or the table's largest page size).
- **Populated relations were sent whole** (a populated user carried its password hash, also
  into CSV exports). `populate({ select })` is now honoured, and without it hidden, lazy and
  secret-looking fields are left out.
- **Global search skipped the resources' list hooks**, so a row an app scoped away in
  `beforeList` could be found. It now searches through each resource's list.
- **Login challenges have an attempt limit.** `POST /auth/challenge` answered every guess, so
  a stolen password plus a brute-forced 6-digit code could sign in. A challenge token is now
  refused after 5 wrong answers and a user after 10 in 15 minutes (`429`), configurable with
  `auth({ challengeAttempts })`.
- **Record file fields accepted any key.** Create and update stored whatever key (and bucket)
  the client sent, so a user who could edit a record could point it at another file (a
  private file, another user's upload), read it through the record's signed URL, and delete
  it by clearing the field. New keys now need the user's upload receipt for the field's
  bucket (`MediaFieldCheck`, `transformMediaFieldsForStorage(data, form, { user, existing })`).
- **S3 keys outside the adapter's folder.** The S3 adapter signed URLs for, and deleted, any
  key in the bucket; it now refuses keys outside its `uploadPath`. It also stored the client's
  `Content-Type`, so HTML could be stored under an image name: the type now follows the file
  extension and active types get `Content-Disposition: attachment`.
- **Upload destination.** On a resource's upload route the client chose the bucket, folder
  and visibility. The field's config (`disk()`, `directory()`, `visibility()`) now decides; the
  client's values count only on the global route and for custom fields.
- **Large bodies before auth.** The upload routes parsed up to `50mb` before checking the
  user. Routes that need a user and have a large `bodyLimit` (the upload routes,
  `panel.route(..., { bodyLimit, auth: 'required' })`) now answer `401` to requests without
  credentials before reading the body, on every adapter (`RouteDefinition.requiresCredentials`).
- **Relation routes and global search skipped authorization.** Relation listing and creation
  ignored resource capabilities and `dataFilter`, and global search searched every resource
  and answered whole rows (password hashes included). Both now check view (and create) access
  and `dataFilter`, and global search answers only table columns.
- **Export by ids and the export action.** Export took its permission check from an action
  name the client chose (`edit` would do), and "export selected" read rows without the
  resource's find hooks. The action must now be one of the table's export actions, and each
  id passes `findById` (hooks) before it is exported.
- **Challenge limit race and replay.** Parallel answers all passed the attempt check before
  any failure was recorded, and a correct answer's challenge token could be reused. Answers
  are now counted before they are checked (`ChallengeAttemptLimiter.reserve()`), a used token
  is refused, and every challenge token is unique (random `jti`).
- **`adminRoute(panel, { auth: 'required' })` failed open** without `panel.auth()`; asked for
  explicitly it now answers `401`, like `{ auth: 'required' }`.
- **Views router** sent the app's cookies and CSRF token when asked to visit another origin;
  GET visits there are now plain page loads and other methods are refused. A malformed
  `#hash` no longer throws.
- **Controller errors no longer leak.** List, export, action, search, page and relation
  endpoints answered `500` with the raw error message (and turned validation errors from
  hooks into `500`); they now use the shared error handler like create/update.

- **Local media path traversal (KJS-21).** `LocalMediaAdapter` refused nothing: a delete key
  or upload path with `..` could remove or write files anywhere the process could. Keys and
  paths are now confined to the adapter's root on upload, delete, URL and lookup (`400`
  otherwise); S3 deletes refuse the same keys.
- **Predictable file names (KJS-26).** Names used `Date.now()` and `Math.random()`. Every
  adapter now adds 128 crypto-random bits (`photo-<32 hex>.png`) and keeps only plain
  alphanumeric extensions.
- **Private local files (KJS-26).** `visibility: 'private'` was ignored by the local adapter.
  Private files now live in `privateUploadPath` (outside the public mount) and are served by
  `GET {basePath}/media/file/:bucket/:token` through short-lived signed URLs.
- **Arbitrary media deletion.** Any signed-in user could delete any key through
  `/media/delete`. Uploads now return a signed receipt (user + bucket + key, 24 h) that
  authorizes deleting that file; without one, deletes answer `403` unless the app's delete
  access-check hook allows them.
- **Stored XSS through uploads.** Upload folders are served as untrusted: `nosniff`, a sandbox
  CSP for SVG, and HTML/XML/JS as sandboxed downloads (`StaticMount.untrusted`,
  `panel.useStatic(path, dir, { untrusted: true })`).
- **CORS (KJS-01).** The default reflected every origin with credentials. The default is now
  `cors: false`; `origin: true` + `credentials` warns in production.
- **Body limit (KJS-22, KJS-14).** Every route accepted 50mb, and Fastify/Hapi ignored
  `panel.http({ bodyLimit })`. The default is now `1mb` (`413` JSON above it), the media upload
  routes use `uploadBodyLimit` (`50mb`), routes can set their own `bodyLimit`, and every
  adapter honours all three.
- **Dependencies (KJS-02).** `@fastify/static` 9 → 11 (path and directory-listing advisories),
  `fastify` ≥ 5.12.9, MikroORM ≥ 7.2.14, `vite` ≥ 7.3.8; `npm audit --omit=dev` is clean and
  now part of `precommit` and `release` (`npm run audit:prod`).
- **Error leaks.** Unexpected errors no longer return their raw message (paths, SQL) to the
  client; they are logged and answered with `Internal server error` (raw message only with
  `NODE_ENV=development`).

### License

- Every package is MIT (was ISC; the docs site already said MIT) and ships a `LICENSE` file.

### Added

- **`errorCode` on `AuthChallengeProps`**: a challenge component gets the failed answer's
  code, so it can show an expired or locked step (`challenge_expired`, `challenge_locked`)
  as a page error with "Back to sign in" instead of a wrong-answer error at the field.

- **`ttlSeconds` on auth challenges** (60 to 3600, default 300): a step that takes longer, such
  as setting up two-factor, gets more time before its token expires.

- **`panel.deriveKey(purpose)`**: a 32-byte key per purpose, derived from the JWT secret, for
  plugins that encrypt or sign their own data.

- **`sqlSchema(this)` and `sqlDialect(platform)` for migrations.** MySQL and MariaDB commit
  each schema change at once, so a migration that failed half-way kept its first changes and
  its rerun failed (`Duplicate column`). `sqlSchema(this)` in `up()`/`down()` gives
  `hasTable()`, `hasColumn()`, `q()` (quote a name) and `dialect`, so a migration checks
  before each change and can be run again. The official plugins' column migrations (2fa,
  logging) now do.
- **Official plugin migrations for every SQL dialect**: permissions, logging and 2fa ship
  migrations for MySQL/MariaDB, PostgreSQL and SQLite (tested on all three), so
  `{ migrate: true }` works everywhere. The plugin migration docs show how to branch on
  `this.driver.getPlatform()` in your own.

- **`<html lang>` per request in views** (KJS-30): a multilingual panel renders each page with
  the request locale's `lang` and `dir`, and the client router keeps them in step
  (`panel.views({ htmlLang })` to turn it off or choose the tag).

- **`mergeHooks(...sets)`** is exported: compose shared resource hooks (an audit trail) with a
  resource's own, every handler kept in order. It now takes any number of sets.
- Apps scaffolded with `kratosjs new` call `.health()` (`/healthz`, `/readyz`) and
  `panel.enableShutdownHooks()`. The database docs have a "Migrations for your app" section.
- **`createTestClient(panel)`** in `@maxal_studio/kratosjs/testing`: a cookie-jar HTTP client
  for integration tests (`login()`, `get/post/put/patch/delete`, same-origin `Origin` so
  cookie writes pass the cross-site check). New docs pages: Security (a production checklist)
  and Testing. The docs sidebar is one tree with collapsible groups and a Production group.
- Route schemas: `panel.route(method, path, { schema: { params, query, body, response } }, handler)`
  with any Standard Schema library (zod, valibot, arktype). Input is validated before the
  handler (400 `validation_failed` with the issues) and the handler's `req` is typed from it;
  2xx JSON answers are checked and only declared fields are sent.
- Route rate limits: `{ rateLimit: { limit, windowSeconds, by: 'ip' | 'user' | (req) => key } }`
  with `RateLimit-*` headers and 429 + `Retry-After`; `rateLimit()` middleware and
  `hitRateLimit()` for keys known in a handler.
- `panel.openapi({ info })` serves an OpenAPI 3.1 (or 3.0) document of your routes at
  `/openapi.json`; `panel.openApiDocument()` returns it. A new docs page, API Routes.
- Request ids: `req.id` (a UUID, or a trusted incoming `X-Request-Id`; `panel.http({
requestIdHeader })`), sent back as `X-Request-Id` and added to error bodies.
- A logger: `panel.logger(logger | false)`, `req.log` (with the request id),
  `panel.http({ accessLog: true })`. Core's own unexpected errors go to it.
- `panel.use(middleware, { scope: 'all' | 'panel' | 'routes' })` and
  `panel.onResponse((req, reply, { statusCode, durationMs, error }) => …)`.
- `panel.health({ checks })`: `/healthz` and `/readyz` (database checked automatically).
- Graceful `panel.stop({ timeoutMs, closeDatabase })` (503 to new requests, running ones
  finish) and `panel.enableShutdownHooks()` for `SIGTERM` / `SIGINT`.
- `panel.http({ host, requestTimeout, headersTimeout, keepAliveTimeout })`, applied by every
  adapter (Fastify always listened on `0.0.0.0`). A new docs page, Deployment, covers these.
- `panel.http({ formatError })` shapes every error answer; `panel.errorResponse(error, req)`
  and `sendError(reply, error)` answer errors in that shape from your own code. A new docs
  page, [Errors](/backend/errors), lists the codes.
- **`panel.useStatic(path, dir, { immutable: true })`** for folders of content-hashed files;
  `StaticMount.immutable`; static helpers for adapter authors (`resolveStaticFile`,
  `mountCacheControl`, `adminFileCacheControl`, `precompressedSibling`, `staticContentType`).
- **`S3MediaAdapter({ signedUrlCacheSize })`**: how many signed URLs to reuse (default 1000,
  `0` to sign every time). **`resolveFieldUrls(value, field, lookup, { variants })`** resolves
  only the named variants.
- **`Column.formatStatesUsing(rows => values)`** formats a column for the whole page in one
  call (F11): return an array in row order or a `Map` keyed by row `id`. A count of related
  records per row is now one grouped query per page instead of one query per row (a page of
  10 authors with a post count: 12 queries → 3). Columns format in order, each seeing the
  values of the columns before it.
- **`TableBuilder.simplePagination()`** pages without a count query (F9): the list reads one
  row more than the page for `hasNext`, answers `pagination.counted: false`, and the admin
  table shows previous/next instead of page numbers and a total. For large tables.
- **`navigationBadgeTtl`** on resources and pages keeps a navigation badge for that many seconds
  (per user and locale; a write to the resource through the panel drops it), and
  `panel.invalidateNavigationBadges(slug?)` drops cached badges after your own writes.
  `GET /meta/badges?resources=a,b&pages=c` answers only those badges.
- **`POST /:resource/widgets`** computes a table's widgets for a list query (see Action needed);
  `{ names: [...] }` narrows it to some widgets, and the React `TableApiClient.fetchWidgets()` calls it.
- **CLI scaffold for 4.0** (`npx @maxal_studio/kratosjs-cli new`): the panel in `src/panel.ts`
  (`createPanel()`), a generated `.env` with a random `JWT_SECRET` (no fallback secret),
  admin seeding from `ADMIN_SEED_EMAIL` / `ADMIN_SEED_PASSWORD` only (`new` writes
  `admin@example.com` and a random password to `.env` and prints it; there is no built-in
  `password` default, so a server started without `NODE_ENV=production` never gets a known
  login), MikroORM migrations shared with the MikroORM CLI, a Vitest API
  test, typescript-eslint, a two-stage `Dockerfile`, and the flags `--id uuid`,
  `--no-views` and `--no-install`. The scaffold mounts the admin at `.panelPath('/admin')`
  (the framework default stays `/`). `kratosjs make resource <Name>` writes an entity and a
  resource. `kratosjs plugin` scaffolds MIT plugins with a `LICENSE` file.
- `DataAdapter.getPrimaryKeyName()` (default `'id'`; the MikroORM adapter reads the entity's
  metadata): custom data adapters whose records use another key override it, so hooks,
  relations and media receipts find the record.
- `authManager.renewSession(reply, user)`: after `revokeSessions`, keep the current browser
  signed in. OAuth `redirect_uri` also accepts the server's own origin.
- Admin client: OAuth sign-ins that need two-factor continue on the login page
  (`#kratos_challenge=`), and keep `?redirect=`.
- `SafeHtml` and `sanitizeHtml` exports in `@maxal_studio/kratosjs-react`.
- `TooManyRequestsError` (429) and `ServiceUnavailableError` (503) with `retryAfter`, and
  `headers` on every `HttpError`.
- `panel.http({ securityHeaders, rateLimitStore })`, `MemoryRateLimitStore` and the
  `RateLimitStore` interface.
- `auth({ loginAttempts, canSignIn, oauthRedirectOrigins, userFields: { sessionVersion } })`,
  `panel.revokeSessions(userId)`, logout `{ everywhere: true }`.
- `reply.back(data, { fallback })`; `csrfProtection` accepts a `_csrf` JSON field.
- `parseDuration()` and `assertStrongSecret()` exports.
- `dehydrated(true | false)` on form fields; `ActionHandlerData` (`user`, `request`, `em` for
  action handlers); `ctx.request`, `ctx.ip`, `ctx.em` and `ctx.output.changes` in resource
  hooks (and `request`, `ip`, `em` on the request context); `Resource.create(data, { assign })`
  for server-set values; `QueryParams.searchFields` and `skipCount`.

- **`kratosjs new --merge` / `--force` and `new .` (KJS-15).** Scaffold into a non-empty
  folder, keeping (`--merge`) or overwriting (`--force`) the files already there; `.` uses the
  current folder. Without a flag the CLI explains both. Tests cover every `--http` adapter
  (KJS-06: `--http fastify` wires `FastifyAdapter` and depends on the Fastify package only).

- **`panel.http({ trustProxy })` (KJS-03).** `req.ip` is the client's address behind proxies
  on every adapter (hop count, `true`, addresses/CIDRs, `loopback`/`linklocal`/`uniquelocal`),
  reading `X-Forwarded-For` right to left. Exported helpers: `compileTrustProxy`,
  `resolveClientIp`.
- **`panel.errorView(component | handler)`.** The error page of view routes: a component
  gets `{ status, message, code? }`, a handler `(req, reply, { status, message, code, error })`.
  Types `ViewErrorInfo`, `ErrorViewHandler`; `describeViewError(error)` gives the status and
  the message a page may show.
- **`reply.intended(fallback)`, `intendedPath(req, fallback)`, `safeRedirectPath(value)`.**
  Send the user back to the page `viewAuth` sent to the login, same-site paths only.
- **`virtual:kratos-views`** (`pluginViews`) and the `kratosjs.views` package.json field for
  plugin Views pages; `kratosClientPlugin({ viewsEntries })`.
- **`panel.notFound(handler)` (KJS-20).** Answers every unmatched path (after routes, static
  files and the admin SPA) with your handler — e.g. a 404 view — with the status preset to 404. The API base path keeps the JSON 404. Adapter authors: see `ctx.notFound` and
  `remoteAddress` in "Writing an Adapter".
- **`panel.route()` auth option (KJS-13).** `panel.route(method, path, { auth: 'required' | 'optional' }, handler)`
  runs the panel's auth on a custom route without the base-path prefix. Custom routes stay
  public by default; the docs now say so in the route reference.
- **Start without an ORM (KJS-12).** A panel with no resources, plugin entities or
  `auth({ userEntity })` starts without `panel.orm()` (plugin `boot()` is skipped with a
  warning). Otherwise `start()` fails with an error listing what needs the database.
- **`panel.uploadMedia(file, options)` and `req.uploadMedia(file, options)` (KJS-25).** One
  programmatic upload API returning `{ key, url, bucket, receipt }`, running the same pipeline
  as the admin upload routes (lifecycle hooks, containment, random names). The admin upload
  routes now use it, so there is one code path. The upload access-check hook runs for
  `req.uploadMedia()` and the routes, and for `panel.uploadMedia()` only with
  `checkAccess: true`.
- `HttpError`, `BadRequestError`, `UnauthorizedError`, `ForbiddenError`, `NotFoundError`,
  `ConflictError`, `PayloadTooLargeError`, `isHttpError` — thrown from hooks or routes they
  answer their status and message.
- `panel.http({ uploadBodyLimit })` and route options `panel.route(method, path, { bodyLimit }, …)`;
  `RouteDefinition.bodyLimit` for adapters; `BodyLimitTable` and `compileRoutePath` helpers.
- `LocalMediaAdapter` options `defaultVisibility`, `privateUploadPath`, `signedUrlExpiration`,
  `signingSecret`; `MediaHookContext.receiptValid`; `isSafeMediaKey`, `normalizeMediaPath`,
  `MediaSigner`, `issueUploadReceipt`, `verifyUploadReceipt`, `untrustedFileHeaders`,
  `contentTypeFor` exports.
- Upload answers include `bucket` and `receipt`.
- `hasAuthCredentials(headers)`, `MISSING_CREDENTIALS`, `ACCESS_TOKEN_COOKIE` and
  `RouteDefinition.requiresCredentials` for adapter authors; `BodyLimitTable.match()`.
- `req.transformMediaFieldsForStorage(data, form, stored?)` keeps the keys of `stored`.
- `primaryKeyWhere(em, entity, id)`: a primary-key filter with the id converted to the key's
  type (numeric keys only; bigint, UUID and ObjectId keys stay strings), for plugins and apps
  that look rows up by `req.authUser.id` or a route param.

### Fixed

- **A plugin migration the app also listed ran twice** and failed (`table already exists`).
  Apps list plugin migrations for scripts that run without the panel; the panel now adds only
  the plugin migrations the app's `migrationsList` doesn't have.

- **`onError` hooks lost `ctx.em`** (KJS-29): the error context was a spread copy, which drops
  the getter. `onError` now gets the same entity manager as the other hooks.

- **Errors answered before a route ran had no request id** (KJS-28). Body too large, invalid
  JSON and missing credentials now carry `requestId` and `X-Request-Id` on every adapter, and
  `formatError` gets the request for them. Custom adapters: pass the request to
  `panel.errorResponse(error, req)`.

- **Number inputs refused numbers** (KJS-27). `TextInput.type('number')` / `.numeric()` accept a
  JSON number again (the admin client sends one); plain text inputs still refuse it.

- The panel's own API answered refusals (a missing record, a refused operation, relation,
  action, page or media request) as `{ message }` only: they now carry `code` and `requestId`
  and go through `formatError`, like every other error.
- A `formatError` that returned a body that cannot be serialised (the request or the error)
  left the request without an answer; the default body is sent instead.
- Core's own warnings and errors (plugin boot, hooks, media cleanup, ORM filters, OAuth) went
  to `console` directly; they now go to `panel.logger()`, so `logger(false)` silences them.
- `adminRoute(panel)` fails closed: without `panel.auth()` it answers `401`
  (`auth_not_configured`), like `requireAuth`. 3.x let the request through unless
  `{ auth: 'required' }` was passed. `{ auth: 'optional' }` keeps anonymous access.
- `viewAuth(panel)` now puts the signed-in user into the request context too
  (`getRequestContext().user`, hooks' `ctx.user`), like `{ auth }` and `requireAuth`. Its
  JSON 401 and `csrfProtection`'s 419 answer in the panel's error shape (`code:
'missing_credentials'` / `'csrf_mismatch'`).
- The body-limit table (Express, Koa) is indexed by method and no longer scanned for `GET`
  and `HEAD` requests.
- `panel.route(..., { auth })`, `requireAuth` and `optionalAuth` attached the user after the
  request context was built, so `getRequestContext().user` (forms, tables, hooks) was empty
  on those routes.
- `start()` warns in production when the panel has no `auth()` (its API is then open).
- **Static files had no caching and no precompressed variants (F4).** Every adapter (Express,
  Fastify, Hapi, Koa, in-memory) now sends the admin client's hashed assets and the views
  client's assets with `Cache-Control: public, max-age=31536000, immutable`, the SPA shell with
  `no-cache`, and uploads named by a media adapter as immutable. A `.br`/`.gz` sibling of a
  static file is served when the request accepts it (`Content-Encoding`, `Vary`), except from
  upload folders. Repeat admin loads no longer revalidate every script.
- **S3 signed a new URL for every media value of every answer (F5).** `S3MediaAdapter` reuses a
  signed URL for half of its lifetime (bounded by `signedUrlCacheSize`, default 1000; never
  longer than half the remaining life of temporary credentials), so refreshing a list keeps
  the same URLs and the browser caches the images. List rows sign only the original and its
  `thumbnail` variant (a row with three variants: 4 signatures → 2, then 0 while reused).
- **List queries loaded every column (F8).** A list, an export and a relation table now select
  only what the answer keeps: the columns, `extraFields`, the key and the populated relations
  (their key and `select` fields when `select` is given). A list of articles with a 50 kB
  `content` column the table does not show no longer reads it. A computed column
  (`persist: false`, formula, embeddable) still loads the whole row. Adapters receive the
  fields as `QueryParams.select` (custom adapters may ignore it).
- **Relation filters (`relation->field`) loaded every matching related id first (F10).** On
  SQL the condition is now part of the list query (a join; one-to-many and many-to-many
  relations are paged through a subquery and counted once per record): a filtered list is
  two queries (rows, count) instead of three, with no id list as long as the related table.
  Two filters on the same relation both apply (the second replaced the first). MongoDB keeps
  the id lookup. On SQL, `isNull` on a relation field also matches records with no related
  record.
- **Bulk delete, actions and "export selected" loaded records one at a time (F17).** Each
  selected id was a `findById` query, then all were loaded again (10 records: 11 queries).
  A resource without `beforeFindById`/`afterFindById` hooks now loads them in one query and
  reuses the rows; with find hooks each id still goes through them.
- **`/meta/badges` built every resource's form and table (F15).** It needed only the navigation;
  the `hasForm`/`hasTable`/`hasActions`/`hasRelations` flags are now computed when read, so
  badges build none (2 resources: 2 forms + 2 tables per badge refresh → 0). Resource and page
  badges run in parallel, and can be cached (`navigationBadgeTtl`, see Added).
- **A resource's `form()` and `table()` ran several times per request (F25).** Create, open
  and update built the form twice and the table once; a list built the table twice and the
  form once. Each is now built at most once per request and only when the request needs it
  (`panel.resourceForm(registered)` / `panel.resourceTable(registered)`), so the formatters
  also see the plugins' `configureUsing` changes. Nothing is kept across requests: a form may
  still depend on the user and the locale.
- **A dashboard page called every resource's `widgets()` once per widget block (F18).** Each
  resource's `widgets()` now runs at most once per request (four widget blocks: 4 calls → 1).
- **Each request forked the ORM's EntityManager up front (F22).** The fork is now made the
  first time a request uses the database (`ctx.em`, `panel.getEm()`, an adapter query), once
  per request; requests that answer without the database (`/meta`, refused or cached
  answers, most custom routes) fork nothing.
- Admin client performance: about 60% less JavaScript at start (lazy icons, rich editor and
  chart; no forced vendor chunk), table search debounced and earlier requests aborted, form
  fields re-render only when the values they depend on change, memoized table rows,
  thumbnails in image columns with lazy loading, cached table/form schemas, one request for a
  relationship select's selected records (and no re-fetch loop), navigation shown before
  badges load, and Views visits that abort the one they replace.
- **`kratosjs new` / `kratosjs plugin` wrote the wrong KratosJs version.** The CLI read the
  version of the project four folders above its own files, so a CLI installed as a dependency
  scaffolded `@maxal_studio/kratosjs@^<that project's version>` (e.g. `^1.0.0`), and otherwise
  the latest published version, whatever the templates matched. Apps and plugins now get
  `^<CLI version>` for every `@maxal_studio` package (`--local` keeps its `file:` links).
- **UUID user ids logged users out (KJS-04).** The default `getUserById` cast the token's id
  with `Number()`, so a UUID (or any non-numeric) primary key looked up `NaN` and `/me` and
  `/refresh` failed. It now queries the entity's primary key and converts only numeric keys.
- **`.regex()` lost flags (KJS-09).** `.regex()` accepts a `RegExp`; its `i`/`m`/`s`/`u` flags
  are kept (serialised as `regex:/source/flags`; `g`/`y` dropped). Strings are unchanged.
- **`money(currency, divideBy)` ignored `divideBy` (KJS-23).** The divisor is applied in table
  cells and the view modal, and a third argument sets fraction digits
  (`{ decimals, minimumFractionDigits, maximumFractionDigits }`), e.g.
  `.money('USD', 1_000_000, { maximumFractionDigits: 6 })`.
- **Relation create sent the URL's id as the foreign key** (a string), which numeric foreign
  keys refused with a `500`. It now uses the parent's `localKey` value.
- **Global search links** used `_id` only, so SQL results opened nothing; they fall back to `id`.
- **Rendered views containing `$&`, `` $` `` or `$'`** (user text) spliced parts of the HTML
  template into the page; the content is now inserted as is.
- **`money()` with impossible fraction digits** (minimum above maximum, more than 20) threw a
  `RangeError` while the table rendered; `money()` now throws a clear error when the column
  is defined.
- **Updating a record deleted its files before validation.** Files removed or replaced in an
  update form were deleted before the update ran, so a rejected update (validation error,
  hook) lost the record's current files. They are now deleted only after the update succeeds.
- **`kratosjs-react/views` and `/server` did not load in Node (KJS-17).** The build emitted
  extensionless relative imports (`'./hydrate'`), which only a bundler resolves. Every
  relative import in `dist` now names its file (`'./hydrate.js'`), and the build fails if
  `/views` or `/server` cannot be imported by plain Node. Tests can render view components
  without mocking the package.
- **The views router dropped `#hash` and rewrote the address (KJS-18).** Hydration no longer
  replaces the address with `page.url` (a deep link keeps `#pricing`; a page rendered for
  another path keeps the visitor's URL). Navigations keep the requested `#hash` and scroll to
  it, a hash-only history change no longer refetches the page, and `<Link>` leaves
  same-page anchors and other sites to the browser.
- **`<Head>` tags appeared twice after hydration (KJS-19).** Server-rendered meta/link/base
  tags carry `data-kratos-head`; the client adopts the tag with the same identity instead of
  adding a twin, and overrides (then restores) a default of the same identity from
  `views.html`.

- **`reply.view()` answered `200` after `reply.status(code)`.** A status set earlier by the
  handler or a route middleware (`reply.status(404)`, `reply.status(422)`) is now kept on the
  HTML and the JSON answer, `reply.status(404).view(...)` chains (it threw: `status()`
  returned the plain reply), and route middleware receive the view-capable reply their type
  promised. The client router renders a page answered with any status (a `422` or `409`
  _page_ was taken for an error bag or a hard-navigation signal).

- **Errors in view routes answered JSON to browsers.** An error thrown by a `panel.route()`
  handler or its middleware now answers a page when the request wants one (`Accept:
text/html`, or a client-router visit), with the error's status: a `404` renders
  `panel.notFound()`, other errors `panel.errorView()`, and without them a browser gets a
  plain HTML error page. Unexpected errors show `Internal server error` (the API's rule).

- **A missing views build surfaced only per request.** In production an app with the views
  source but no `dist/views` build started silently and every `reply.view()` failed with
  "Call panel.views()". `start()` now warns (and fails, as before, when `panel.views()` was
  called — now before the server is set up), and the per-request error says to run
  `build:views`.

- **`viewAuth`'s `?redirect=` led nowhere.** Nothing on the server read it, so a custom login
  view could not send the user back safely. `reply.intended(fallback)` and
  `intendedPath(req, fallback)` read it (query or posted field) and accept only paths on this
  site. `viewAuth` appends `&redirect=` when `loginPath` already has a query.

- **A cache could serve a view's JSON for its HTML (or the reverse).** Only the JSON answer
  had `Vary: X-Kratos-View`, and none had `Cache-Control`. Every views answer (HTML, JSON,
  `409`, the `422` error bag, `viewAuth`'s redirect) now varies on the view header (merged
  with the route's own `Vary`), the HTML is `private, no-cache` and the JSON `no-store`
  unless the route set `Cache-Control`.

- **Views performance.** Shared props (`panel.viewShare()`, public metadata) and the
  function props of `reply.view()` were resolved one after another; they now run
  concurrently. In production a page's HTML preloads its own chunks and CSS from the Vite
  manifest (`modulepreload`), so the page no longer waits for the entry script to discover
  them, and its CSS is in before the first paint.

- **Plugins' admin code was bundled into the public views.** The views entries imported
  `virtual:kratos-client`, i.e. every plugin's admin manifest (two-factor challenges,
  permissions and profile pages, fields, slots) only to read the `pages` of some. Views
  entries now import `virtual:kratos-views`, which bundles only the manifests plugins
  declare as `kratosjs.views` (scaffolds, the CLI template and the example app are updated).

### Documentation

- **The Redis rate-limit store example** (HTTP adapters, "Rate-limit store") ran `INCR` and
  `PEXPIRE` as two calls: a crash between them left a count with no expiry, which blocked
  that sign-in or IP for good, and its `decrement` could create such a key or go below 0. It
  now counts in one Lua script that also gives a count without expiry its window (so keys the
  old example left behind end on their next hit), decrements only above 0, and lets Redis
  errors throw instead of reading as a count of 0. Apps that copied it update their store.
- `docs/resources/hooks.md`: the `beforeDelete` examples read `ctx.input.data`, which delete
  hooks don't get; they now load the records from `ctx.input.ids`.

- **Official plugins catalogue (KJS-16):** `/plugins/official` lists the published plugins
  (permissions, two-factor, profile, logging, CSV export) with what each does, install,
  configuration and the KratosJs version it needs.

- `docs/media/overview.md` (KJS-24): the "Media Helpers" section described v1's removed
  `attachMediaHelpers()`; it now shows the request helpers on `panel.route()`, adds
  "Uploading from your own routes", the receipt rules, and fixes the `bucker` typo.

### Changed

- **Admin client accessibility.** A `loading` `Button` stays focusable (`aria-disabled`,
  `aria-busy`) and ignores clicks and form submits, so focus no longer drops to the page
  while a form is sent. Muted text (`--kratos-fg-muted`) meets WCAG AA contrast in both
  themes, and `ErrorAlert` text too. The toast live region is always in the page, so
  screen readers announce each toast. A `Label`'s required star is hidden from screen
  readers, `Input invalid` sets `aria-invalid`, and `ErrorAlert` takes an `id` for
  `aria-describedby`. The login page's challenge subtitle is translated
  (`core:auth.complete_step`).
- **Unmatched paths answer the same JSON 404 on every adapter**
  (`{ "message": "Cannot GET /x" }`); Express sent HTML, Koa plain text and Hapi a Boom
  object.
- The HTTP contract suite checks body limits (default and per route, JSON `413`), CORS off,
  and untrusted static headers on every adapter.

## 3.0.2

### Fixed

- **Development SSR failed** with `ERR_PACKAGE_PATH_NOT_EXPORTED` (`Package subpath
'./plugin' is not defined by "exports"`) as soon as a plugin shipping a client manifest
  was installed from the registry. 3.0.1 added `ssr.noExternal` to `kratosViewsVite()`,
  which fixed production — but in development a single Vite server created from the app's
  **admin** `vite.config` renders views via `ssrLoadModule`, so the rule was absent there
  and the plugin client was still externalized to Node. `kratosAdminVite()` now applies
  the same `ssr.noExternal`. Only reproducible with a registry-installed plugin: Vite does
  not externalize `file:`-linked packages, which is why the linked example apps passed.

## 3.0.1

### Fixed

- **Production SSR failed to boot** with `ERR_MODULE_NOT_FOUND`. Vite externalizes
  dependencies from SSR builds by default, leaving Node to import the view runtime and any
  plugin client manifests straight from `node_modules` at startup. Both are published as
  bundler-targeted ESM (extensionless relative imports), which Node's ESM resolver rejects,
  so `NODE_ENV=production` apps crashed on start once a view route was registered.
  `kratosViewsVite()` now marks `@maxal_studio/kratosjs-react` and every discovered plugin
  client package as `ssr.noExternal`, bundling them into `entry-server` instead. Override
  via `kratosViewsVite({ vite: { ssr: … } })`. Development was unaffected.

## 3.0.0 — SSR Views

Major release adding an **React-only SSR "Views" system** for building
public, SEO-ready pages (landing pages, marketing sites, plugin-driven front-ends) that
live outside the admin panel. All `@maxal_studio/kratosjs-*` packages move to `3.0.0` in
lockstep.

### Added

- **Views.** Server-side rendering is **enabled by default** — route handlers call
  `reply.view('component/Name', props)` to render a React page (the machinery activates
  automatically when the app has the views client present; `panel.views(config)` configures
  it, `panel.views(false)` disables it). First browser visit is SSR'd HTML (buffered
  `renderToString`); subsequent client-router navigations receive the page object as JSON
  with no full reload; partial reloads refetch named props only.
- **`panel.route(method, path, ...handlers)`** — one route primitive for public views,
  custom API, and admin routes. Bare and public by default (top-level path, no auth), with
  a view-capable reply. Opt into behavior with exported middleware: `adminRoute(panel)`
  (base-path prefix + auth), `requireAuth`/`optionalAuth`, `viewAuth(panel)` (HTML-aware
  login redirect), `csrfProtection(panel)`.
- **`panel.publicMetadata(data)`** — site-wide SEO metadata (typed `title`/`description`/
  `keywords`, `title` defaults to the panel title). Auto-populated on `req.publicMetadata`
  for every `panel.route()` handler, resolvable via `panel.resolvePublicMetadata(req)`, and
  a shared prop on every view page.
- **`@maxal_studio/kratosjs-react/views`** — client runtime: `hydrateViewsApp`, `router`,
  `<Link>`, `<Head>`, `usePage`/`useViewProps`, `useForm`.
- **`@maxal_studio/kratosjs-react/server`** — `createServerRenderer` (the only module that
  imports `react-dom/server`; runs inside the app's Vite-built SSR bundle).
- **`kratosViewsVite()`** — Vite config for the Views client + SSR builds.
- **`virtual:kratos-client`** — generated module that auto-imports every installed plugin's
  client manifest (via each dependency's `package.json` `kratosjs.client` field), so apps
  no longer hand-edit `main.tsx` to wire plugins. Included by `kratosAdminVite()` and
  `kratosViewsVite()`.
- **Plugin client manifests** gain `pages` (rendered as `pluginName::Key`).

### Breaking

- **`panel.registerRoute(...)` is deprecated.** It still works (equivalent to
  `panel.route(method, path, adminRoute(panel), ...handlers)` — base-path-prefixed,
  auth-required), but prefer `panel.route()` and the explicit middleware helpers.
- Scaffolded `src/admin/main.tsx` now imports `pluginClients` from `virtual:kratos-client`.
  Existing apps can keep passing an explicit `plugins: [...]` array.
- All package versions and inter-package ranges are now `^3.0.0`.
- Reserved: the `/views/assets` path (configurable via `views({ assetsBase })`), the
  `errors` view prop key, and the `kratosjs_csrf` / `kratosjs_view_flash` cookies.

### Migration

1. Bump `@maxal_studio/kratosjs*` dependencies to `^3.0.0`.
2. No code change required — `registerRoute` keeps working. To adopt the new API, replace
   `panel.registerRoute('post', '/x', handler)` with
   `panel.route('post', '/x', adminRoute(panel), handler)` (identical behavior), or drop
   `adminRoute` for a public, un-prefixed, unauthenticated route.
3. To add public SSR pages, call `panel.views()` and register `panel.route(...)` handlers
   that `reply.view(...)`.

## 2.0.0 (2026-07-10)

### Pluggable HTTP framework (breaking)

KratosJs core no longer depends on Express. The HTTP layer is a framework-neutral
contract (`KratosHttpAdapter`, `KratosRequest`, `KratosReply`, a declarative route table
with fully composed handlers), and framework adapters are separate packages. Third
parties can now ship Fastify/NestJS/etc. adapters — see the "Writing an Adapter" guide.

**Migration guide:** https://github.com/maxal-studio/kratosjs — `examples/docs/migration-v2.md`
(published on the docs site under _Migrating to v2_).

#### Added

- **`@maxal_studio/kratosjs-express`** — the Express adapter package, installed by default
  by `kratosjs new`. Exports `ExpressAdapter` (with `{ app }` option for mounting onto an
  existing Express app) and the typed `getExpressApp(panel)` escape hatch.
- **`@maxal_studio/kratosjs-fastify`** — the Fastify adapter package. Exports `FastifyAdapter`
  (with `{ app }` and `{ bodyLimit }` options) and `getFastifyApp(panel)`. Passes the same
  contract suite as the Express adapter.
- **`@maxal_studio/kratosjs-hapi`** — the Hapi adapter package. Exports `HapiAdapter`
  (with `{ app }` and `{ bodyLimit }` options) and `getHapiApp(panel)`. Passes the same
  contract suite as the other adapters.
- **`@maxal_studio/kratosjs-koa`** — the Koa adapter package. Exports `KoaAdapter`
  (with `{ app }` option) and `getKoaApp(panel)`. Passes the same contract suite; honors
  `panel.http({ bodyLimit })` normally.
- **`@maxal_studio/kratosjs-nestjs`** — mount a KratosJs panel onto an existing **NestJS**
  app. One package for both Nest platforms: `mountKratos(app, panel)` auto-detects Express
  vs Fastify (via `app.getHttpAdapter().getInstance()`), builds the matching adapter over the
  Nest instance, and runs the panel mount sequence — Nest keeps ownership of `listen()`. Also
  exports `NestAdapter`. See the "NestJS Integration" guide.
- **`kratosjs new --http express|fastify|hapi|koa`** — choose the HTTP framework when
  scaffolding (interactive prompt when omitted; Express is the default).
- **Configurable admin UI path** — `panel.panelPath('/admin')` serves the admin SPA (and
  its assets) under a sub-path, scoped so everything outside it 404s (freeing `/` for your
  own routes). Default `'/'` preserves the domain-root behavior. Independent of the API
  base path (`.path()`). **Backend-only** — no `vite.config` change: `kratosAdminVite()`
  now builds with a relative asset base (`'./'`) and the server drives the Vite base from
  `panelPath` (setting the dev-server base and rewriting the built `index.html`'s asset
  URLs). The React client auto-derives its router basename from an injected
  `window.__VALAJS_PANEL_PATH__`. Adapter contract note: `AdminSpaService.shouldFallback`
  now takes `(method, pathname)` and `AdapterInitContext` gains `panelPath` (relevant for
  third-party adapters).
- **Framework-neutral custom routes**: `panel.registerRoute()` handlers receive
  `KratosRequest` / `KratosReply` and run unchanged on any adapter. New in v2 they also get
  the request context — `getRequestContext()` and server-side `t()` work inside them.
- **`@maxal_studio/kratosjs/testing`** subpath: `InMemoryHttpAdapter` (bare node:http
  reference adapter) and `runHttpAdapterContractSuite` — the compliance test suite every
  adapter must pass.
- `panel.getServer<T>()` (typed native-app escape hatch), `panel.http({ bodyLimit, cors })`,
  `panel.adminClient(false)` (headless/API-only), `panel.stop()`.
- Cookie handling is core-owned: identical Set-Cookie serialization on every adapter
  (cookie-parser and the express `res.cookie` path are gone).
- `x-forwarded-proto` is honored for `req.protocol` on all adapters (v1's Express setup
  ignored it, producing `http://` OAuth redirects behind TLS proxies).

#### Changed (breaking)

- An HTTP adapter is **required**: `panel.httpAdapter(new ExpressAdapter())`. `start()`
  throws a descriptive error without one. `httpAdapter()` now takes an instance, not a class.
- `panel.middleware([...])` takes neutral `(req, reply, next)` middleware (`next()` returns
  a promise) instead of Express `RequestHandler`s.
- `KratosJsRequest` / `KratosJsResponse` / `KratosJsRequestHandler` are deprecated aliases of
  `KratosRequest` / `KratosReply` / `KratosHandler`; the `express-serve-static-core` module
  augmentation is removed.
- `AuthHookContext.req` is a `KratosRequest` (native request available at `req.raw`).
- `AuthManager.getRoutes(): Router` → `AuthManager.getRouteDefinitions()`.
- `panel.getApp()` is deprecated in favor of `getServer<T>()`; raw framework routes must be
  registered **before** `start()` (the admin SPA catch-all is mounted last).
- Removed: `panel.attachAuth()` semantics changed (deprecated alias of `getAuthMiddleware()`),
  `panel.attachMediaHelpers()` (media helpers are built into every request),
  `panel.ormContextMiddleware()` → `ormContextStep()`, the `HttpAdapter` base class
  (replaced by `KratosHttpAdapter`).

#### Removed

- `express`, `cors`, `cookie-parser`, and `vite-express` dependencies from core.
  Dev-mode admin serving now embeds Vite directly in middleware mode (same HMR behavior);
  production serving is unchanged.

#### Unchanged

- All HTTP endpoints, payload shapes, auth cookies, and injected client globals — the React
  admin client (`@maxal_studio/kratosjs-react`) works identically against v1 and v2 backends.
- Resources, forms, tables, hooks, actions, widgets, pages, media, i18n, and plugin APIs
  (except route-handler signatures, above).
