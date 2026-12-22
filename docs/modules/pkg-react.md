# `@maxal_studio/kratosjs-react` (packages/kratosjs-react)

## Purpose

The browser side of KratosJs. It ships:

- the admin SPA: `mountAdminPanel` and `<AdminPanel>`, which render the JSON schemas the core serves;
- the plugin client contract: `definePluginClient` / `mergePluginClients`, UI primitives and the `.k-*` CSS classes;
- the Views runtime (Inertia-style SSR public pages) under `/views` (browser) and `/server` (SSR render).

Core never imports React. The only point of contact is the HTML the server writes (the
`#kratos-settings` JSON element) plus the HTTP API.

## Location & layout

| Path                            | Role                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/index.ts`                  | Main barrel (`.`): renderers, registries, UI primitives, auth, i18n, slots, widgets. It also re-exports all of `lucide-react` (`:123`).                                                                                                                                                                                                      |
| `src/app.tsx`                   | `mountAdminPanel` (`:149`), `resolveRegistries` (`:85`), `resolveApiBaseUrl` (`:111`), `resolveInjectedI18n` (`:120`), `applyAccentColor` (`:99`). Also exported as the `./app` subpath.                                                                                                                                                     |
| `src/plugin.ts`                 | `KratosPluginClient` (`:28`), `definePluginClient` (`:79`), `mergePluginClients` (`:97`). Also exported as the `./plugin` subpath.                                                                                                                                                                                                           |
| `src/components/AdminPanel.tsx` | Root component. `<BrowserRouter basename={getRouterBasename()}>` (`:265`).                                                                                                                                                                                                                                                                   |
| `src/auth/`                     | `authApiClient.ts` (REST client, CSRF token handling), `AuthContext.tsx` (user state, sign-out on 401, challenge from the URL hash), `LoginPage.tsx` (method `fields`, email code, OAuth start, forgot/reset password, `?kratos_auth_error=`), `FreshAuthDialog.tsx` (step-up), `ProtectedRoute.tsx`, `loginRedirect.ts` (safe `?redirect=`) |
| `src/api/`                      | `authenticatedFetch.ts` (CSRF header, 419 → refetch token → retry once, 401 → signed out), `csrf.ts`, `http.ts` (`apiFetch`/`ApiError`), `tableApi.ts`, `resourceApi.ts`, `actionsApi.ts`, `exportApi.ts`, `schemaCache.ts`, `urls.ts`                                                                                                       |
| `src/contexts/`                 | Registry contexts built on `createRegistryContext.tsx` (`{...defaults, ...custom}`, `:19`): Field, Column, Widget, Block, AuthChallenge, Slot. Also PanelMetadata, ResourceModal, TableRefresh.                                                                                                                                              |
| `src/slots/`                    | Slot names (`types.ts:94` `SLOT_NAMES`), `<Slot>`, `<SlotCluster>`, `mergeSlots.ts` (append + sort)                                                                                                                                                                                                                                          |
| `src/i18n/`                     | `I18nProvider`, `useTranslation`, `buildClientI18n.ts` (`ClientI18nConfig` `:23`), built-in `locales/`                                                                                                                                                                                                                                       |
| `src/views/`                    | Views client: `hydrate.tsx` (`hydrateViewsApp` `:38`), `router.ts`, `Link.tsx`, `head.tsx`, `useForm.ts`, `pageResolver.ts` (`buildPageResolver` `:80`), `protocol.ts` (header and cookie names)                                                                                                                                             |
| `src/server/index.tsx`          | `createServerRenderer` (`:40`). It is the only module that imports `react-dom/server`.                                                                                                                                                                                                                                                       |
| `src/runtime/`                  | Condition AST evaluation and serialized-function execution (the client half of the builder DSL; `serializedFunctions.ts` uses `new Function`, hence the shell's `'unsafe-eval'`)                                                                                                                                                             |
| `src/utils/adminSettings.ts`    | `readAdminSettings()`: the `#kratos-settings` JSON, else defaults (no `window` globals); `ADMIN_SETTINGS_ELEMENT_ID`. Tested in `adminSettings.test.ts`                                                                                                                                                                                      |
| `src/styles.css`                | Tailwind v4 entry: design tokens (`--kratos-*`), `@source inline()` safelists (`:6-30`), the `.k-*` contract (`:193-246`)                                                                                                                                                                                                                    |
| `scripts/esm-extensions.mjs`    | Post-`tsc` pass that rewrites extensionless relative specifiers in `dist` to `./x.js` / `./x/index.js`                                                                                                                                                                                                                                       |
| `scripts/check-node-import.mjs` | Smoke test: `dist/views/index.js` and `dist/server/index.js` must load in plain Node                                                                                                                                                                                                                                                         |
| `vite.config.ts`                | Builds **only** `styles.css` (rollup input is the CSS file, `emptyOutDir: false`)                                                                                                                                                                                                                                                            |
| `vitest.config.ts`              | jsdom, `src/test/setup.ts`, `src/**/*.test.{ts,tsx}`                                                                                                                                                                                                                                                                                         |

Core-side files this package depends on (they live in the repo root, not in this package):

- `vite/index.mjs`: `kratosAdminVite` (`:147`), `kratosViewsVite` (`:257`), `ssrConfig` (`:83`), `optimizeDepsInclude` (`:46`); re-exports `buildAdminClient`;
- `vite/buildAdmin.mjs`: `buildAdminClient` (production admin build with core's vite); `vite/buildAdminCli.mjs`: the `kratosjs-build-admin` bin;
- `vite/kratosClient.mjs`: the `virtual:kratos-client` / `virtual:kratos-views` plugin (`:127`);
- `src/http/adminSpa.ts`: HTML injection (`transformAdminIndexHtml` `:250`);
- `src/scaffold/adminClient.ts`: the default `index.html` / `main.tsx`.

## Public API (package.json `exports`)

- `.` → `dist/index.js`. Everything in `src/index.ts`: `FormRenderer`, `FieldRenderer`, `TableRenderer`, `AdminPanel`, `mountAdminPanel`, `definePluginClient`, `mergePluginClients`, the registry providers and hooks, `apiFetch`/`apiGet`/`apiPost`/`ApiError`, `authenticatedFetch`, `TableApiClient`, `resourceApi`, `executeAction`/`executeBulkAction`, UI primitives (`Button`, `Input`, `Card`, `useToast`, `useConfirm`, …), the built-in field and column components, `AuthProvider`/`useAuth`/`LoginPage`/`AuthApiClient`, i18n hooks, `Slot`/`SLOT_NAMES`/`useSlot`, `StatsWidget`/`ChartWidget`, `SafeHtml`/`sanitizeHtml`, and `Icon` plus all Lucide icons.
- `./app` → `mountAdminPanel`, `resolveRegistries`. `./plugin` → the plugin manifest helpers.
- `./views` → `hydrateViewsApp`, `router`, `Link`, `Head`, `usePage`, `useViewProps`, `useForm`, `buildPageResolver`, `normalizePageKey`, `ViewApp`, `ViewRoot`, `DefaultLayout`, `resolveLayout` (`src/views/index.ts`).
- `./server` → `createServerRenderer({ pages, plugins, layout })` → `(page) => { html, headTags }`.
- `./styles.css` → `dist/styles.css`.

## Extension points & hooks

- **Plugin client manifest** (`plugin.ts:28`): `fields`, `columns`, `widgets`, `blocks`, `authChallenges` (keyed by challenge type, e.g. `'2fa-totp'`), `rules` (`RuleDefinition`, registered into `ValidationEngine` at mount, `app.tsx:161`), `slots`, `pages`.
    - Merge order: plugins in array order, then the app's own `fields`/`columns`/… as a final `'app'` manifest. The app wins (`app.tsx:84-96`). Later plugins override earlier ones for 1:1 registries.
    - Slots stack rather than override (`plugin.ts:115-119`).
    - Custom registry entries override the built-ins (`createRegistryContext.tsx:19`).
- **Plugin discovery**: in `vite/kratosClient.mjs:41-69`, any direct dependency or devDependency of the app whose `package.json` has `"kratosjs": { "client": "<specifier>" }` (or `"views"`) is imported into `virtual:kratos-client` → `pluginClients` (or `virtual:kratos-views` → `pluginViews`). The scaffolded `main.tsx` passes `pluginClients` to `mountAdminPanel` (`src/scaffold/adminClient.ts:35`).
- **Slots**: built-in names are listed in `slots/types.ts:94-119` (`header.right`, `table.toolbar`, `login.belowForm`, …).
- **Styling contract**: plugins ship precompiled JS that Tailwind never scans.
    - Use the `.k-*` classes (`.k-surface`, `.k-muted`, `.k-text`, `.k-text-secondary`, `.k-text-muted`, `.k-border`, `.k-accent`, `.k-input`; `styles.css:193-246`), the exported UI primitives, or the safelisted spacing utilities (`styles.css:20-30`).
    - Never build Tailwind class names dynamically.
    - Re-theme by overriding the `--kratos-*` variables or with `mountAdminPanel({ accentColor })`.
- **Views pages**: app pages come from `import.meta.glob`, with keys normalized by `normalizePageKey` (`pageResolver.ts:22`). Plugin pages are namespaced `'{plugin.name}::Key'` (`:92`).

## How settings reach the SPA

The core replaces three placeholders in the app's `index.html` (`transformAdminIndexHtml`, `src/http/adminSpa.ts:313-353`):

- `<!-- KRATOS_PANEL_TITLE -->` becomes the `<title>` (HTML-escaped, `escapeHtml` `:273`);
- `<!-- KRATOS_PANEL_FAVICON -->` becomes the favicon link (the href escaped too);
- `<!-- KRATOS_PANEL_SETTINGS -->` becomes a JSON data element, not a script that runs:
  `<script type="application/json" id="kratos-settings">{"apiBasePath":…,"panelPath":…,"i18n":{…}}</script>`
  (`apiBasePath` = `panel.getBasePath()`, `panelPath` = `panel.getPanelPath()`, `i18n` = `panel.getClientI18nConfig()`).
  `scriptSafeJson` (`:283`) writes `<`, `>`, `&`, U+2028 and U+2029 as `\uXXXX`, so no value can close the element.

The shell runs no inline script, so its Content-Security-Policy (`script-src 'self' 'unsafe-eval'`; `'unsafe-eval'` because `runtime/serializedFunctions.ts` compiles resource functions with `new Function`) holds. The older `VALAJS_*` placeholders are also accepted (`replacePlaceholder`, `:262`).

In development the HTML goes through Vite's `transformIndexHtml` first (`:199-203`). In production the
built `index.html` is read once, its `./` asset URLs are rewritten to the panel path, and the result is
cached (`getIndexHtml`, `:135-160`).

The client reads the element with `readAdminSettings()` (`utils/adminSettings.ts`): it parses `#kratos-settings` (re-parsed only when its text changes), and falls back to the defaults (`'/api'`, `'/'`, `{}`) for a missing or malformed value. The 4.x `window.__KRATOS_*__` / `__VALAJS_*__` globals are not read (5.0): server and client ship together, and a global can be clobbered by injected HTML (`<a id="__KRATOS_API_BASE_PATH__">`). The element id mirrors core's `ADMIN_SETTINGS_ELEMENT_ID`. Uses:

- API base: `resolveApiBaseUrl` (`app.tsx:111-113`) → `${location.origin}${readAdminSettings().apiBasePath}`.
- Router basename: `getPanelBasePath` / `getRouterBasename` (`utils/panelPath.ts:15-22`).
- i18n: `resolveInjectedI18n` (`app.tsx:120`). `options.i18n` is shallow-spread over it (`:167`). The server sends `resources`; mount-time overrides go in `translations`.

## Auth client (5.0 session guards)

No tokens in JS: the session is an HttpOnly cookie, every request is sent with
`credentials: 'include'`, and there is no refresh (`/auth/refresh` is gone; a 401 means signed out).

- **CSRF store** (`api/csrf.ts`): one token per API base URL (`getCsrfToken`/`setCsrfToken`/`rememberCsrfToken`), learnt from every auth answer that carries `csrfToken` or `details.csrfToken`; `fetchCsrfToken` calls `GET /auth/csrf` (concurrent callers share one request).
- **`authenticatedFetch`** (`api/authenticatedFetch.ts`): sends `X-Kratos-CSRF` on POST/PUT/PATCH/DELETE; on a 419 it fetches the token once and retries once (never a GET); on a 401 it fires `kratosjs-unauthorized` (`{ apiBaseUrl }`) and returns the 401. `AuthProvider` listens and clears the user, so `ProtectedRoute` shows the sign-in page. Caller headers go through `new Headers()` (a `Headers` instance works).
- **`AuthApiClient`**: `login` fetches the pre-session token (`GET /auth/csrf`) and posts with it (retries once on 419); `verifyChallenge(type, payload, csrfToken?)` posts `{ type, payload }` with the challenge's token and, on a 419 (a reload lost it), asks `/auth/csrf` for `pendingCsrfToken` and retries once; `getCurrentUser` keeps the token; `logout({ everywhere })`. The session is restored with `GET /auth/me` only.
- **Views router** (`views/router.ts`): sends the page's `csrfToken` prop (the server shares it in every page), never a cookie. A write answered 419 reloads only `csrfToken` (`X-Kratos-View-Only: csrfToken`) and is sent again once.
- **Step-up (G2)**: a 403 `fresh_auth_required` with `details.methods` goes to the handler set with `setFreshAuthHandler` (`authenticatedFetch.ts`); `FreshAuthProvider` (mounted in `PanelProviders`, inside the challenge registry) shows `FreshAuthDialog` (password, email code via `startConfirm`, or the registered `AuthChallengeProps` component of a method's `challengeType`), posts `POST /auth/confirm`, and the request is resent once with the new CSRF token. Concurrent 403s share one dialog; cancel returns the 403.
- **Login page (G2)**: `GET /auth/providers` buttons by `type`: `credentials` renders `fields` (inputs with `id` = field name), `email_code` asks for the address then the code, `oauth` posts `POST /auth/oauth/<name>/start` and `location.assign`s the answer, `password_reset` becomes a "Forgot your password?" link; a `?reset_token=&email=` link opens the new-password form. `AuthProvider` resumes a pending sign-in from `GET /auth/csrf` (`pendingChallenge`) when signed out and drops `?kratos_auth=`.
- **Login challenges**: `login()` returns `authenticated` or `challenge` (`:118-130`). The challenge is answered via `verifyChallenge` → `POST /auth/challenge`, whose error carries `code` (`authApiClient.ts:57-74`). An OAuth challenge arrives in the URL hash (`takeChallengeFromHash`, `AuthContext.tsx:28`).
- `login()` and `logout()` clear the schema cache because schemas carry per-user capability flags (`authApiClient.ts:37,128`).

## Actions, blocks and widgets (5.0, theme C)

- **Action downloads** (Gamnoid #6): `api/actionsApi.ts` `runAction` saves `result.download` with `saveActionDownload` (`api/actionDownload.ts`): base64 → Blob typed **`application/octet-stream`** (never the declared type) → temporary `<a download>` click → removed, URL revoked. It never navigates to the blob URL nor calls `window.open`. Every action path (row, bulk, header, form modal, view modal) goes through `runAction`. Test: `api/actionDownload.test.ts`.
- **Per-record action state** (Gamnoid #7): `table/actionState.ts` (`ROW_ACTIONS_KEY = '__actions'`, `actionsForRecord`, `actionsForSelection`). `TableActionsDropdown` (gets `row` from `TableRow`/`GridCard`) leaves out hidden actions and disables disabled ones; `TableBulkActions` (gets `selectedRows`) does it for a selection; the view modal asks `getRecord(…, { actions: true })` (`?actions=1`) and filters with `metadata.actions`; header actions with `disabled: true` render disabled. Display only: the server enforces. Test: `table/actionState.test.tsx`.
- **Widget colours** (Gamnoid #10): `useTableWidgets({ onColors })` hands over the answer's `colors`; `WidgetRenderer` `widgetColors` overrides `widget.color`. Page answers come with the colour already on the block. Test: `components/widgets/WidgetRenderer.colors.test.tsx`.
- **Form blocks** (Gamnoid #5): `FormBlockRenderer` renders the submit answer's `blocks` (with `widgetData`) under the form via `BlockRenderer`. `TableBlockRenderer` with `block.resource` loads the resource's table schema and renders `TableRenderer` on the resource's endpoints with `fixedFilters` (`{ [recordKey]: recordIds }`, merged into every list query by `useTableQuery(schema, fixedFilters)`). Tests: `components/blocks/{FormBlockRenderer,TableBlockRenderer}.test.tsx`.

## Config (options + defaults)

`MountAdminPanelOptions` (`app.tsx:15-75`):

| Option                                                                             | Default                                                                     |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `plugins`                                                                          | —                                                                           |
| `fields` / `columns` / `widgets` / `blocks` / `authChallenges` / `rules` / `slots` | —                                                                           |
| `apiBaseUrl`                                                                       | the injected base path (`:165`)                                             |
| `i18n`                                                                             | —                                                                           |
| `panelId`                                                                          | —                                                                           |
| `rootElementId`                                                                    | `'root'` (`:152`)                                                           |
| `accentColor`                                                                      | — (when set, writes `--kratos-accent`, `-hover`, `-soft`, `-fg`; `:98-108`) |

`kratosAdminVite(options)` (`vite/index.mjs:147-247`):

- `outDir`: `'dist/admin-client'`. `base`: `'./'`, which the server rewrites; `vite.base` wins over it.
- Plugins: `@vitejs/plugin-react` and `kratosClientPlugin(options.client)`.
- `resolve` (`sharedResolve(root)`, 5.1): of `react`, `react-dom`, `react-hook-form`, the ones the app root resolves are `dedupe`d; one it does not (pnpm installs kratosjs-react's `react-hook-form` peer only next to kratosjs-react) gets a `resolve.alias` (`/^id(?=\/|$)/` → the copy kratosjs-react, else core, resolves). Deduping it from the root failed the production build ("failed to resolve import react-hook-form", Gamnoid E0); development worked through `optimizeDeps`. The app's `vite.resolve` keys replace these. Test: `test/buildAdminPnpm.test.ts`. `ssr.noExternal`: kratosjs-react plus every discovered plugin package (`ssrConfig`, `:83`).
- `server`: `allowedHosts: true`, `fs.strict: false`.
- **`optimizeDeps.include`**: `react`, `react-dom`, `react-hook-form`, `@maxal_studio/kratosjs/dist/validation`, `@maxal_studio/kratosjs/dist/i18n`, each resolved for the app root (`options.root`, else `vite.root`, else `process.cwd()`) by `optimizeDepsInclude()` (5.0, Gamnoid #34): an id the app cannot find in its own `node_modules` chain (pnpm puts `react-hook-form` under kratosjs-react only) becomes Vite's nested form `@maxal_studio/kratosjs-react > react-hook-form` (or `@maxal_studio/kratosjs > …`), and one nothing provides is dropped (no "Failed to resolve dependency" warning). The app's `vite.optimizeDeps.include` is **added** to these; the rest of `vite.optimizeDeps` is spread as before.
- `build`: `chunkSizeWarningLimit: 2000`. `commonjsOptions.include` adds `dist/validation` and `dist/i18n` (`:140`). `manualChunks` puts React and friends in `react-vendor` (`:45-51`).

`kratosViewsVite` (`:186-246`) returns a config **function**:

- Client build: `views.html` → `dist/views/client` with a manifest, `base: '/views/'`.
- SSR build: `src/views/entry-server.tsx` → `dist/views/server`. It is detected via `env.isSsrBuild` or `--ssr` in argv (`:200`).
- Its `optimizeDeps.include` is the three React packages, resolved and merged the same way.

`buildAdminClient({ root, outDir, configFile, mode, logLevel })` (`vite/buildAdmin.mjs`, exported from `./vite` too; 5.0, Gamnoid #34) runs a production build with **core's own** `vite` (a lazy `import('vite')` resolved from core's directory) and `@vitejs/plugin-react`, so the app needs neither. It uses the root's `vite.config.*` when present (that file must not import `vite` itself; the scaffolded one does not), else the `kratosAdminVite({ root })` defaults (`configFile: false` forces them). Plugin clients are composed by the same `kratosClientPlugin`, so `virtual:kratos-client` matches development. Returns `{ outDir }` (absolute, read from the resolved config). No `index.html` → an error pointing at `kratosjs init`; a config that imports a missing `vite` → an error naming the three ways out. The `kratosjs-build-admin` bin (`vite/buildAdminCli.mjs`, flags `--out-dir`, `--config`, `--no-config`) and `kratosjs build-admin` (CLI) call it. There is no prebuilt bundle on purpose: it could not contain the app's plugin clients.

## Gotchas

- **`options.vite` merges are shallow, except `optimizeDeps.include`.** `resolve`, `server` and `ssr` passed in `options.vite` _replace_ the defaults rather than extending them (`ssr` in `ssrConfig()`). `optimizeDeps.include` is appended to the defaults since 5.0 (before, one app entry dropped the validation and i18n pre-bundle and the dev SPA failed on named exports).
- **Core is a hard runtime dependency.** It is declared an _optional_ peer (`package.json` `peerDependenciesMeta`), but `app.tsx:11` imports `ValidationEngine` at runtime from the deep path `@maxal_studio/kratosjs/dist/validation`. That is why `optimizeDeps` and `commonjsOptions` name core's `dist/` (core is CommonJS).
- **Tests resolve core through the workspace symlink** to the repo root `dist/` (`node_modules/@maxal_studio/kratosjs -> ../..`). Changes to core `src/validation` or `src/i18n` are invisible to this package's tests until core is rebuilt.
- **`authenticatedFetch` always sets `Content-Type: application/json`.** Uploads therefore send base64 JSON (`FileUploadField.tsx:353`), never `FormData`.
- **`AuthProvider` ignores `apiBaseUrl` changes.** It keeps `useRef(new AuthApiClient(apiBaseUrl))` (`AuthContext.tsx:52`), so a changed prop has no effect.
- **A missing settings placeholder is silent.** If `index.html` lacks `<!-- KRATOS_PANEL_SETTINGS -->`, nothing is written and the client falls back to `/api` and panel path `/` without an error (`readAdminSettings`, `utils/adminSettings.ts`). Invalid JSON in the element also falls back silently.
- **A custom shell must write the `#kratos-settings` element**: the client no longer reads the old `window.__KRATOS_*__` globals, and an inline `<script>` setting them is blocked by the shell's CSP anyway (`script-src 'self' 'unsafe-eval'`).
- **The client must be updated together with the server.** An older client reads only the globals, which a new server no longer sets, so it boots with `/api` and `/`.
- **The panel path written here is `panel.getPanelPath()`**, while `AdminSpaService` uses the normalized form (`normalizePanelPath`).
- **The protocol constants are duplicated.** `src/views/protocol.ts` copies core `src/views/protocol.ts` by convention (client uses `X-Kratos-View`, server uses lowercase; HTTP headers are case-insensitive). Change both together.
- **Unnamed plugins can override app pages.** A plugin manifest without `name` registers its pages unprefixed and can overwrite app pages of the same key, because plugins are inserted after app pages (`pageResolver.ts:86-96`). `mergePluginClients` does not merge `pages` at all. Pages go only through `buildPageResolver` (views and server).
- **Plugin discovery only scans direct dependencies.** It reads the app's own `dependencies` and `devDependencies` (`kratosClient.mjs:53`); a plugin pulled in transitively is not discovered. `ssr.noExternal` discovery uses `process.cwd()` (`vite/index.mjs:26`), but the virtual module uses Vite's `config.root` (`kratosClient.mjs:134`).
- **`vite.config.ts` must stay CSS-only.** JS comes from `tsc` plus `esm-extensions.mjs`. Vitest must not load that config, hence the separate `vitest.config.ts`. `tsconfig.json` has `strict: false` and excludes tests from the build.
- **Server-side entries must load in plain Node.** Keep relative imports resolvable by `esm-extensions.mjs` and keep `react-dom/server` out of `/views`, or `check-node-import.mjs` fails the build.

## Build / test commands

From `packages/kratosjs-react/` (`package.json` scripts):

- `npm run build`: `clean && tsc && node scripts/esm-extensions.mjs && vite build && node scripts/check-node-import.mjs`. From the repo root: `npm run build:react`.
- `npm test` (`vitest run`), `npm run test:watch`, `npm run lint` (`eslint ./src`), `npm run dev` (`tsc --watch`).
- One test file: `cd packages/kratosjs-react && npx vitest run src/auth/authApiClient.test.ts`. Other useful files are `src/auth/authFlow.test.tsx`, `src/auth/signInScreens.test.tsx`, `src/views/router.csrf.test.tsx`, `src/views/router.test.tsx` and `src/app.test.tsx`.
- Vite factory tests live in core: `npx vitest run test/adminSpaDist.test.ts test/adminClientBuild.test.ts` from the repo root (`adminClientBuild` covers the `optimizeDeps` merge and resolution, `distDir`, and real `buildAdminClient()` builds of a fixture app with no vite, through its config and without one).
