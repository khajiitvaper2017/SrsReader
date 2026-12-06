---
title: "Reading must not trigger a Drive sync, and a download rewrites only changed rows"
author: Khajiitvaper2017
date: 2026-12-06
branch: main
cost: { minutes: 20, tokens: 324915 }
id: l-79e24275
scope: repo
status: active
src: agent
touches:
  - src/cards/encounter-key.ts
  - src/examples/sentences.ts
  - src/sync/collection.ts
---

## Decided
- Sentences cached from page scans are written without sync tracking and skipped when unchanged. They still travel inside the next full collection upload, but they never start one. Explicit actions (grading, mining, defining) still track their sentence writes.
- Applying a downloaded collection compares each row with the local one (keys sorted, so parsed rows match locally written rows) and only deletes and rewrites rows that differ. Changed rows are deleted before being rewritten so the unique review sequence cannot collide.
- RWKV state is invalidated after a download only when cards, reviews or Anki reviews changed.

## Tried and ruled out
- Treating the slow "Replacing the local collection" phase as a hang: it finished, it was just rewriting about 267 MB of JSON rows (notes ~120 MB, sentences ~98 MB) every time.
- A record-level, Anki-style delta protocol was not done as a hotfix: it needs a Drive fake in e2e to test safely.

## Watch out
- Every scan used to put() sentences into a synced table, so plain reading bumped the collection generation, the device uploaded the whole collection (~17 MB gzip), and the other device downloaded and replaced everything: syncs that never seemed to stop.
- Writes skipped by withoutSyncTracking can be lost when another device's collection is applied (rows absent from the download are deleted). That is acceptable for the scan cache only.

In the code: src/examples/sentences.ts (storeSentences, cacheScannedTexts), src/sync/collection.ts (applyRows, canonicalJson, applyCollection).
