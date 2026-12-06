---
title: "Unused-code check knows the alias, store-config and site entry points; the scan summary log feeds the benchmark"
author: Khajiitvaper2017
date: 2026-12-06
branch: main
cost: { minutes: 9, tokens: 160516 }
id: l-eb5dd3bf
scope: repo
status: active
src: agent
touches:
  - knip.jsonc
  - src/platform/validation.ts
  - wxt.config.ts
  - wxt.store.config.ts
  - site/src/prerender.tsx
  - e2e/actions.bench.ts
  - src/reader/scan-cache.ts
  - src/backups/full.ts
  - src/srs/model.ts
  - src/sync/service.ts
---

## Decided
The unused-code check (knip) treats three files as real entry points it cannot discover on its own: the CSP-safe zod wrapper (reached only through a build alias), the Store zip config (passed with --config), and the website's SSR prerender file (in the site workspace's build script). adb is an expected system binary for phone updates.
Translation code no longer logs input or output text; only failures are warned.
The owner is the only user and both devices run the latest version, so the 28 incremental database upgrades were replaced by one declaration of the current schema (version 28). Full backups restore only at the same database version. The old "upgrade to the new sync format" prompt and the retired immersion-dictionary cleanup for archives were removed too.
Background syncs and storage checks renew the Google token without UI. Chrome's silent renewal can fail briefly (browser startup, offline, a stale cached token) and every unexplained failure is reported as "authorization required". Those failures now count as temporary for background runs: up to 4 consecutive attempts retry with the normal backoff before the reauth warning appears. A sync the user starts shows the problem at once. Account change, missing scope and missing permission still ask immediately.
Migrations restart from version 28 as the baseline: full backups from version 28 up to the current one restore and upgrade; earlier upgrade steps were removed.

## Watch out
Do not remove the "[SrsReader] Scan summary" console log in the scanner: the action benchmark reads it from the page console. The "Scan started" log has no consumer.
The Store config must still strip the manifest key even though all Chromium builds share one ID; the build mode no longer changes anything.

In the code: knip.jsonc workspaces; src/platform/validation.ts (alias in wxt.config.ts); wxt.store.config.ts; site/src/prerender.tsx; e2e/actions.bench.ts reads "Scan summary".
For the next schema change, bump the version in the schema file and add an upgrade step there. Make sure the declared stores still match the real database (all 33 stores and indexes matched when this was checked).

In the code: src/platform/database/schema.ts defineSchema; src/backups/full.ts version check; src/srs/model.ts scheduleSchema; src/sync/service.ts synchronize (conflict-only choice).
The retry only runs if automatic sync is on; with it off, nothing retries in the background until the user syncs.

In the code: src/sync/service.ts recordFailure (background flag, silentAuthAttempts, transfer.authFailures), syncNow(decision, background); src/platform/database/schema.ts defineSchema(through), oldestSupportedVersion; src/backups/full.ts.

## Tried and ruled out
Dropping the old schedule formats from the schedule schema: the version 23 upgrade converted card schedules but not the schedules stored inside review history (before/after). Undo, rescheduling, the RWKV replay and Anki export still parse those, so the old-format branches stay.
Removing a deck's legacyPath: it anchors Anki-style "::" deck paths and is not compatibility-only code.
Showing the warning on the first failed silent renewal made it appear although clicking Sync worked right away.
