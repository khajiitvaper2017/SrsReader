---
title: "RWKV uses the Small two-head model, and its inputs match the manual"
author: Khajiitvaper2017
date: 2026-12-16
branch: main
cost: { minutes: 15, tokens: 103687 }
id: l-485ed2bd
scope: repo
status: active
src: agent
touches:
  - src/srs/engines/rwkv/asset-names.ts
  - src/srs/engines/rwkv/features.ts
  - src/srs/engines/rwkv/interval.ts
  - src/srs/history.ts
---

## Decided
- Use the Small two-head package. Curve mode and instant mode both need to work from one model. The Instant-Only packages have an untrained curve head.
- Each card counts as its own note, the language counts as the deck, and all cards share one preset. Moving a card to another deck then never invalidates its saved state.
- The user chose the 2026-11-28 release.

In the code: `src/srs/engines/rwkv/asset-names.ts`, `buildFeatures` in `src/srs/engines/rwkv/features.ts`, `recall` in `src/srs/engines/rwkv/interval.ts`.

## Watch out
- Each release has its own input rules. Before switching, read INTEGRATION.md in the zip and run its test vectors through our model and `buildFeatures`. SM118 matched on all 6,309 rows within 1e-6 for outputs.
- A new model needs a new name in the review history's `scheduler` list. Older versions reject a synced collection that contains it.
- The test that rebuilds RWKV downloads the model from GitHub. On a slow connection it times out without a bug.
- The weights' license allows research and personal use only. Anki must permit shipping them in an app.
