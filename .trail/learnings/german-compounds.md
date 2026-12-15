---
title: "German compounds wait until their parts are learned"
author: Khajiitvaper2017
date: 2026-12-15
branch: main
id: l-d124b9c7
scope: repo
status: active
src: agent
touches:
  - src/srs/compound-parts.ts
  - src/dictionaries/etymology.ts
  - src/srs/queue.ts
  - src/srs/decks.ts
  - src/srs/study-day.ts
---

## Decided
- A new compound waits until each part was first answered on an earlier study day. Its parts take its place in the queue.
- Split compounds by the Wiktionary etymology first, because a person wrote that split. Accept it only if the parts spell the word in order. Guess from dictionary words only when there is no etymology.
- Remove waiting compounds before the queue picks new cards. Removing them afterwards left empty slots and wrong counts.
- The deck list and the study session must apply the same rules, including the next-day delay for mined cards. Otherwise the list promises cards that no session shows.

In the code: `teachCompoundPartsFirst` and `compoundTeaching` in `src/srs/compound-parts.ts`, `germanEtymologyParts` in `src/dictionaries/etymology.ts`.

## Tried and ruled out
- Burying the compound until the next day. Later queue loads no longer brought its parts forward, so it kept slipping.

## Watch out
- The deck list never creates part cards, so its count can be off by one when two parts are missing.
- Etymologies write prefixes without a hyphen ("ver + sorgen"), so a fixed list marks them. Without it, the queue would teach "ver".
