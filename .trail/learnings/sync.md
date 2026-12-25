---
title: "Sync replaces one whole collection, and the user decides every conflict"
author: Khajiitvaper2017
date: 2026-12-15
branch: main
id: l-8b615914
scope: repo
status: active
src: agent
touches:
  - src/sync/service.ts
  - src/sync/drive-sync.ts
  - src/sync/server-sync.ts
  - src/sync/run.ts
  - src/sync/collection.ts
  - src/sync/tracking.ts
  - src/examples/sentences.ts
---

## Decided
- All devices share one collection. If one side changed, sync copies it automatically. If both changed, the user picks which copy to keep. Record-level merging was more complexity than this needs.
- The user also decides when a copy comes from a newer app version, because an older version drops fields it does not know. Sync pauses and warns. A hard refusal was rejected because it took the choice away. Older data loads without asking.
- Upload the new copy before deleting the ones it replaces, so two devices uploading at once cannot lose a copy.
- Plain reading must never start a sync. Sentences cached by page scans are written without sync tracking. Tracked, they made every device re-upload and download everything endlessly.
- Never show an error that one click or an automatic retry would fix. Failed background syncs and silent Google renewals retry first. A sync the user starts reports at once.
- One-time data upgrades run after a completed sync when automatic sync is on. Otherwise two devices both change their data and the user gets a conflict.
- No sync runs during FSRS optimization, rescheduling, a scheduler or FSRS model switch, or RWKV preparation, because a sync between their batches would copy or replace a half-changed collection. Automatic sync skips and retries. A sync the user starts waits. Study work waits for a running sync.

In the code: `applyDownload` and `newerCopy` in `src/sync/run.ts`, `recordFailure` in `src/sync/service.ts`, `withoutSyncTracking` in `src/sync/tracking.ts`, `cacheScannedTexts` in `src/examples/sentences.ts`, `studyWorkLock` in `src/sync/contracts.ts`, `withSrsProgress` in `src/srs/progress.ts`.

## Watch out
- Rename the collection and delta formats whenever a new field would be lost by an older version. Version 0.4.3 and earlier cannot ask: they show an error and keep their data.
- Untracked rows are deleted when another device's collection is applied, so use that only for rebuildable data.
- Clearing learning data or reviews is a normal edit: the emptied collection reaches every device.
- Google Drive's hidden files belong to one Google Cloud project. Clients from different projects never see the same collection.
- Run new long study work through `withSrsProgress`, otherwise sync will not wait for it. Only the outermost call takes the lock, because a nested request would queue behind a waiting sync and both would hang.
