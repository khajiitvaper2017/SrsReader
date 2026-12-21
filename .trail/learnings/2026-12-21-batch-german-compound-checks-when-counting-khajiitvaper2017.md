---
title: Batch German compound checks when counting study cards
author: Khajiitvaper2017
date: 2026-12-21
branch: main
id: l-d0f766b8
scope: repo
status: active
src: agent
touches:
  - src/srs/compound-parts.ts
  - src/srs/decks.ts
  - src/srs/queue-entries.ts
  - src/examples/sentences.ts
---

## Decided
Batch German headword and part lookups for the next new cards. Use the full language's queue entries when previewing deck counts. For sentence ranking, read only the vocabulary IDs that occur alongside the target.

## Tried and ruled out
The full lookup for each candidate caused over 2,000 dictionary-list reads on the first overview of eight decks with 5,000 cards. A warm cache hid most of this cost. Time the first visible deck on a fresh sandbox copy before calling studyOverview.

## Watch out
A live review can create missing parts and a single deck may omit their existing cards. Only a preview has the complete language available. Preserve the note ordering of getWordCards when a word has several cards.
