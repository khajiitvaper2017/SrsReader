---
title: "Chromium IndexedDB limits that small tests do not show"
author: Khajiitvaper2017
date: 2026-12-15
branch: main
id: l-98156d9c
scope: repo
status: active
src: agent
touches:
  - src/sync/collection.ts
  - src/sync/metadata.ts
  - src/anki/import.ts
  - src/imports/client.ts
  - src/imports/host.ts
  - src/vocabulary/storage.ts
  - patches/dexie-export-import@4.4.2.patch
---

## Decided
- Inside a Dexie transaction, await only Dexie calls. An await that finishes without a database request, such as a helper whose loop runs zero times or a timer, ends the transaction early. Later writes then land outside it.
- Commit media in separate bounded transactions, then publish the rows that use it in one transaction. A journal entry lets a failed import remove its media. Smaller writes inside one transaction do not help: Chromium opens every blob file at commit and can hit its limit of 1,024 open files.
- Keep large blobs out of rows that change often. Chromium can rewrite the whole blob on each update.
- Keep single values small. Chromium stores oversized values in separate files and can fail to read them back.

In the code: `applyRows` in `src/sync/collection.ts`, `discardStagedAnkiMedia` in `src/sync/tracking.ts`, `importFiles` in `src/imports/client.ts`.

## Watch out
- In-memory IndexedDB does not reproduce any of this. Check in a real browser.
- Dexie errors here have no useful stack. Log `Dexie.currentTransaction?.active` after each step to find the break.
- Do not call `getSettings()` in a transaction: it also waits for the interface language. Read the settings row directly.
- The patch to the backup library raises its 10 MB value limit. Without it, full backups with embedded fonts cannot be restored.
