---
title: "Store shared data once and keep study rows small"
author: Khajiitvaper2017
date: 2026-12-15
branch: main
id: l-4204b6ca
scope: repo
status: active
src: agent
touches:
  - src/cards/styles.ts
  - src/srs/fsrs-config.ts
  - src/srs/scheduler.ts
  - src/srs/queue-entries.ts
  - src/platform/database/schema.ts
  - src/backups/full.ts
  - src/cards/field-text.ts
---

## Decided
- The user does not accept repeated or unread data on rows: it once cost about 250 MB for 3,500 cards. Dictionary styles live on the note type, schedules store a short model key instead of the weights, and Anki source rows are not kept.
- Fix the shape of the data before adding a cache.
- Study metadata is saved outside the database with a fingerprint, because decoding every note took 1.5 to 2 seconds at each start.
- Version 28 is the oldest supported database. Add later changes as new versions with an upgrade step.

In the code: `fsrsModelKey` in `src/srs/fsrs-config.ts`, `metadataStamp` in `src/srs/queue-entries.ts`, `src/platform/database/schema.ts`.

## Tried and ruled out
- Rewriting rows in a database version upgrade. Those writes skip sync tracking, so other devices keep the old rows. Use a tracked background task with a marker.
- Caching cards in memory. They change on every grade and from several pages, so a missed update shows an answered card.
- Removing the old schedule formats or a deck's `legacyPath`. Review history still contains the old formats, and the path anchors Anki-style deck names.

## Watch out
- Anything that changes a word's learned state or reading must update its `updated` time, or the saved metadata stays stale.
- Code that reads raw schedules must accept both the key and whole weights, because old backups still hold the weights.
- Card rendering needs a page's `DOMParser`. Do not call it from the background worker.
