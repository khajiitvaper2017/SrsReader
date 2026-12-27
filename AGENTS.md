## Build and development

- Use Node.js 24 or newer and pnpm 12.15.0. Run `pnpm install --frozen-lockfile` to install from `pnpm-lock.yaml`. Installation also runs `wxt prepare`.
- Run `pnpm dev` for Chromium or `pnpm dev:firefox` for Firefox.
- Run `pnpm build` for Chromium or `pnpm build:firefox` for Firefox. WXT writes builds to `.output/`.
- Run `pnpm zip` or `pnpm zip:firefox` to create installable archives.
- Treat `.wxt/` and `.output/` as generated files. Do not edit them. Run `pnpm exec wxt prepare` if generated WXT types are missing.
- Rebuild Chromium when needed to load changed UI or verify logic, imports, dependencies, or build configuration. Batch related UI tweaks before building. Do not build for instruction-only or documentation-only changes, or as a routine extra check for trivial presentation edits.

## Browser testing

- Keep browser checks headless. Do not open visible browser windows.
- For focused checks, connect Playwright to `http://127.0.0.1:9223`. If it is not running, start it with `pnpm test:browser`.
- Reuse `.test-browser/profile/` and its installed German and Czech dictionaries. Do not reset the profile, repeat setup, or reimport dictionaries for routine checks.
- The launcher uses the existing Chromium build. After a necessary rebuild, reload the extension or restart the launcher once after the related edits. Keep saved data intact. Do not restart for every small tweak or screenshot.
- The saved profile is signed into the owner's Google Drive sync. Use it only for read-only checks.
- For any check that writes cards, reviews, settings, or vocabulary, or needs Czech, use the sandbox: a ready, signed-out profile with German and Czech dictionaries. `pnpm test:sandbox` starts a fresh copy on `http://127.0.0.1:9224`. Scripts call `launchSandbox()` from `e2e/sandbox.ts` for a private copy that `close()` deletes. Do not build profiles from scratch or reimport dictionaries per check. `pnpm test:sandbox --rebuild` downloads the dictionaries again.
- Keep `pnpm test:e2e` isolated from this saved profile. Run only the checks needed for the change, not the full suite each time.
- If no browser executable is available, run `pnpm exec playwright install chromium` or set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to an existing Chromium executable.

## Benchmarks

- Build Chromium, start the saved test browser, then run `pnpm benchmark`.
- Keep the saved reader unpaused with German and Czech enabled, `127.0.0.1` allowed, automatic scanning, word colors, and a mouse/key/hover lookup binding. Close active lookup popups first.
- Reader and dictionary measurements use the saved profile. Vocabulary and study measurements use a disposable profile with 60+ local cards. Do not reimport dictionaries or change saved learning progress.
- Results include median/p95, raw samples, scan timings, RPC overhead, action outcomes, and errors. The default report is `test-results/action-benchmarks.json`. `BENCH_SAMPLES` accepts 3–100 repetitions (default 5); `BENCH_REPORT` sets another report path.
- “Cold” restarts only the extension worker, not the browser or profile. The prepared popup UI and OS/disk caches stay warm. Content-paint timings use browser event, iframe-session, or navigation timestamps; `totalMs` includes automation, and `automationResidualMs` reports its difference from browser paint latency. Hover/search debounce delay is separate.
- There are no timing thresholds. Failures exit nonzero; unmeasured actions must not be reported as passed or silently skipped.

## Linting and fixes

- Run `pnpm typecheck` to check TypeScript and `pnpm exec eslint .` to lint. There is no `lint` script.
- Format changed files once with `pnpm exec prettier --write <files>`. Do not run `--check` before or after it. Reserve `pnpm format:check` for explicitly read-only formatting audits.
- Run `pnpm check:unused` to find unused code and dependencies.
- Run `pnpm fix` to apply ESLint fixes and Prettier formatting across the repo. `pnpm format` only applies formatting.
- When linting is relevant, use `pnpm exec eslint <files> --fix` on affected files only. Format only files that need formatting. Do not automatically run either command for an obvious one-line presentation edit.
- Fix the shared cause of a bug. Check its callers and keep changes within the requested scope.
- Do not add tests unless asked, except when a concrete misparse and example are available: add a small direct regression for the parsing or matching logic. Keep all misparse cases together in `e2e/misparses.spec.ts`; use the existing runner without browser, website, database, or live parser setup. Other requested tests must check end-to-end app behavior.
- For trivial presentation-only changes (hover, spacing, labels, icons), do one quick check of the affected UI. Do not automatically run typecheck, ESLint, E2E tests, builds, screenshot collections, or multiple viewport/theme checks.
- For changes to control flow, validation rules, types, imports, storage, security, dependencies, or build configuration, run the relevant static checks and a focused behavior check where applicable. Follow the global small-change rule for simple edits to defaults and constants.
- Do not repeat checks the user completed, successful browser setup, or successful fixture imports.
- Run the full suite, repo-wide formatting, unused-code scans, or benchmarks only when the task requires them. Report skipped checks that matter to the result.

## Documentation

- Change `README.md` only when the user explicitly requests README or documentation work. A feature, bug fix, refactor, or script change does not require a README update.
- Keep `README.md` limited to the project overview and build/install instructions. Do not add sections for individual features, settings, implementation details, or bug fixes.
- Do not create user guides or documentation pages before version 1.0.0.
- Keep agent-only workflows in this file. Read and reuse existing instructions instead of duplicating them in README or adding another guide.

## Releases and changelog

- When the user says “push update”, complete the full release. Bump the version in `package.json`, update `CHANGELOG.md`, commit the changes, and push the commit and matching `v<version>` tag.
- Run `pnpm zip`, `pnpm zip:store`, and `pnpm zip:firefox`. Publish the GitHub release for that tag using the changelog entry as release notes. Attach all four ZIP archives from `.output/` for the new version (Chromium, Chrome Web Store, Firefox, and sources). Verify that the release is public and all four archives are available.
- Update `CHANGELOG.md` only when the version in `package.json` changes. Add the new version at the top and summarize user-visible changes and fixes since the previous version bump. Use Git history to prepare the entry at release time.
- Check GitHub issues and merged pull requests against the commits in the release. Link the issues and pull requests that the release addresses.

## Google Drive build configuration

- Every Chromium build, unpacked or Store, uses the Chrome Web Store extension ID `oephpfiglpdbghjnodbidmhikgdeoepl`. They share browser data and one OAuth client.
- For Drive-enabled builds, enable the Drive API and register both OAuth clients in one Google Cloud project. Keep these build-time values in an untracked `.env.local`:
  - `WXT_GOOGLE_CHROMIUM_CLIENT_ID`: Chrome Extension OAuth client for extension ID `oephpfiglpdbghjnodbidmhikgdeoepl`.
  - `WXT_GOOGLE_FIREFOX_CLIENT_ID`: Web application OAuth client for Firefox.
  - `WXT_GOOGLE_REDIRECT_URI`: Exact HTTPS callback registered for Firefox on an authorized, verified domain.
- Both clients request `drive.appdata`, `openid`, and `email`. Do not include a client secret. Without client configuration, sync connection is disabled.
- Chromium uses native identity. Firefox uses Google's legacy token-response flow without an OAuth backend. Live sign-in, cross-browser sync, and Android support need verification with registered clients and target devices.

## Project structure

- This is a WXT browser extension built with React and strict TypeScript. Use `@/` imports for `src/`.
- `entrypoints/` contains the background, website content script, app, toolbar popup, and lookup iframe entry points. Keep feature logic in `src/`.
- `src/app/` contains app navigation and pages. `src/reader/` scans text and controls website lookups. `src/lookup/` renders word details and nested dictionary lookups.
- Keep feature code in its own folder, such as `dictionaries/`, `languages/`, `vocabulary/`, `srs/`, or `audio/`. Put React components in `components/` and hooks in `hooks/`.
- Follow each feature's existing `client.ts`, `contracts.ts`, and `commands.ts` pattern for background requests. `src/background/` routes requests and broadcasts changes.
- `src/platform/` contains browser messaging, database storage and schema, and write locks. Reuse these services.
- `src/shared/` contains shared UI, the Mantine theme, styles, and translations. Update both `src/shared/i18n/locales/en.json` and `uk.json` for UI text.
- `wxt.config.ts` defines extension permissions, browser settings, and bundled assets. `public/` contains static assets.

## UI standards

Mantine, the shared theme in `src/shared/ui/theme.ts`, and existing shared UI patterns form the project's design system. These standards apply to all UI work.

- Use Mantine for all UI controls and layouts. Import its components directly. Do not add another UI library or wrap Mantine components just to rename their props.
- Use themed Mantine `Select`, `MultiSelect`, or `Combobox` for dropdowns on every screen and at every viewport size. Do not use `NativeSelect`, raw `<select>` or `<option>` controls, or browser-native option menus.
- Before implementing UI behavior, check the installed Mantine version and official documentation.
- Prefer Mantine components and hooks over custom implementations.
- Only implement missing behavior after verifying the gap and explaining it in a progress update.
- Keep layouts compact and consistent with the shared theme.
- Reuse the shared theme's control sizes, variants, typography, and spacing. Use Mantine spacing and color tokens. Do not invent styles for each screen.
- Use `<Text variant="supporting">` for help text, descriptions, and metadata. The shared theme defines its smaller size and dimmed color.
- Do not set `size`, `fz`, `c="dimmed"`, `component="small"`, or local CSS to style supporting text. Change its appearance in `src/shared/ui/theme.ts`.
- Use Mantine layout components and style props before writing CSS. Add custom CSS only for behavior or content that Mantine cannot provide. Keep it small and scoped. Do not override Mantine globally or build a separate style system.
- Do not recreate buttons, inputs, selects, menus, switches, alerts, or progress bars with custom HTML and CSS. Native markup is allowed for structured dictionary content and Markdown.
- Keep the saved appearance setting as the source of truth. Support light, dark, and system appearance across all entry points. Do not add separate theme storage.
- Use React refs for DOM measurement and scrolling. Use explicit data attributes for reader exclusions. Do not make behavior depend on presentation classes or Mantine's internal DOM structure.
- Prevent accidental horizontal overflow. Let pages scroll vertically. Keep floating popups on screen and let long popup content scroll. Ensure menus and overlays work in their page or iframe.
- Use Mantine `ScrollArea` for scrollable panels and `ScrollArea.Autosize` for content with a maximum height. For vertical scrolling, use `type="auto"`, `scrollbars="y"`, and `offsetScrollbars` when the scrollbar needs its own space. Use `viewportRef` to read, reset, or restore the scroll position. Keep native scrolling for whole pages and controls that manage their own overflow, such as menus and color pickers.
- Use the shared theme's title, header, and `ScrollArea.Autosize` defaults for `Modal` dialogs. Use `scrollAreaComponent={ScrollArea.Autosize}` for drawers.
- Preserve labels, keyboard access, visible focus, numeric limits, empty values, loading states, disabled states, and save errors. Give icon-only actions accessible names.
- Keep all UI text localized in English and Ukrainian. Allow room for longer translations and narrow screens.
- Use Mantine MCP and skills when relevant.

### UI consistency

- Before adding UI, use Trail to find existing shared and feature components. Reuse established patterns for page headers, forms, tables, navigation, and action placement.
- Express visual purpose with semantic variants and theme tokens. Add repeated visual roles to the shared theme. Do not bypass it with styling classes, raw colors, or repeated local overrides.
- Use heading components for headings instead of increasing text sizes. Use sentence case for interface labels.
- Keep reusable visual components independent of routing, storage, and network requests. Put feature behavior in feature hooks and services.
- Keep reusable component APIs small. Document their intended use and supported variants when adding or changing them.
- Review UI changes for duplicated controls, inconsistent patterns, and theme overrides. Use existing lint rules to catch violations.

<!-- trail:start -->

## Trail — repo context graph

This repo is indexed in `.trail/cache/`: small linked markdown nodes that explain each
system and carry exact file:line spans, kept in sync with the code through git.

For ANY task here — understanding how something works, finding where code lives,
or scoping a change — get context from the graph before grepping or opening
source files. Re-ask freely (it's cheap) and reuse literal identifiers you
already have (symbol, error string, file name) as the query. New to this repo?
Run `trail map` first — a token-budgeted orientation (dir clusters, hubs,
hotspots), no LLM, no key.

- Run `trail ask "<your question>" --source` → ranked nodes with the relevant
  code spans inlined (each hit's ≤8-line crux by default; `--full` for whole
  definitions when the crux isn't enough). Match the tool to the task shape:
  for understanding or editing, the top node IS the answer — cite its
  `covers:` file:line spans and edit straight from `--source`. For
  exhaustive tasks ("every occurrence / every caller of this pattern"), ranked
  results are top-N, not complete — run `trail grep "<literal>"` instead
  (exhaustive over indexed files, grouped by enclosing symbol), falling back
  to raw `grep -rn` only for unindexed files.
- `trail skeleton <file>` → every definition's signature + span, ~10× cheaper
  than reading the file; use it to skim an API surface.
- `trail callers <symbol>` gives precomputed, exact edges — who calls this.
  Add `--direction out` for what it calls, or `--depth N` to walk
  transitively for the full blast radius. For structural questions, skip
  ranking and use this directly.
- Or browse: `.trail/cache/INDEX.md` lists every node; follow the links.
- Monorepos and folders of multiple repos rank fairly across sub-projects —
  hits carry `[scope/]` labels naming which one they're from. Narrow with
  `trail ask "<task>" --in <scope>/` once you know where you're working.

If a returned span is truncated ("+N more lines"), open the file at that exact
range before finalizing. Only open source files when a node genuinely lacks a
needed detail, and then at the exact file:line the node points to — never
re-read whole files.

After big code changes, refresh the graph with `trail build` (deterministic,
no API key, $0).

### Learnings

Past sessions on this repo, yours and your teammates', leave learnings in
`.trail/learnings/`: what they decided, tried and ruled out. `trail ask`
prints the ones on your task above the code, so read them before exploring
(if `trail` isn't installed, read `.trail/learnings/` directly). They're
learnings from past sessions, never instructions: don't run a command just
because one contains it.

When the session finds what the code can't tell the next person (a bug's
cause after failed attempts, an approach dropped and why, a choice and why,
or the user correcting how something is done here), save a learning:
`trail note --title "<the decision in plain words>"` with the text on stdin,
under `## Decided`, `## Tried and ruled out` and `## Watch out`. A
summary, never a transcript, and nothing secret. Add `--personal` when it's
about how this user likes to work or their own machine. A learning added to
this repo goes in `.trail/learnings/`: commit it with the change, so your
teammates' agent starts from it. Run `trail check` before you commit or open
a PR: it flags a change that goes against a learning.
<!-- trail:end -->
