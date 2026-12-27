---
title: Keep review selection actions available alongside the native menu
author: Khajiitvaper2017
date: 2026-12-27
branch: main
id: l-a3410ab5
scope: repo
status: active
src: agent
touches:
  - e2e/misparses.spec.ts
  - src/app/pages/ReviewPage.tsx
  - src/cards/encounter-key.ts
  - src/cards/sandbox/runtime.ts
  - src/dictionaries/grammar-tags.ts
  - src/dictionaries/grammar.ts
  - src/languages/analysis.ts
  - src/languages/udpipe.ts
---

## Decided
In src/cards/sandbox/runtime.ts let selectionchange update the card menu independently because contextmenu can arrive while the user is extending a selection. In src/app/pages/ReviewPage.tsx leave room below touch selections for the handles.

## Tried and ruled out
Cancelling contextmenu removes native Copy and Search. Dismissing the app menu on contextmenu can cancel the pending selection report.

## Watch out
In a signed-out sandbox, select a word in the answer iframe, extend it to a phrase, and dispatch contextmenu before and after the selection debounce. Verify the saved phrase. Headless Chromium cannot show the Android toolbar.
