---
title: Check German example matches before limiting results
author: Khajiitvaper2017
date: 2026-12-21
branch: main
id: l-e3281e8d
scope: repo
status: active
src: agent
touches:
  - e2e/misparses.spec.ts
  - src/examples/components/WordExamples.tsx
  - src/examples/contracts.ts
  - src/examples/import.ts
  - src/examples/matching.ts
  - src/examples/query.ts
  - src/examples/query.worker.ts
  - src/examples/sentences.ts
  - src/languages/analysis.ts
  - src/languages/text.ts
---

## Decided
- In server/tatoeba.py group by lemma and word class before limiting results because common spellings can crowd out every use of a less frequent homograph. Use preparedRows in src/examples/matching.ts for both lookups and reviews.

## Tried and ruled out
- Filtering eight spelling matches afterwards left the verb langen without examples. All eight were forms of lang, although the corpus contained real verb uses.

## Watch out
- German HDT varied between first and second person for the same verb in a subtitle question. Requiring its person tag blocked recovery of the separable verb even with an unambiguous inflection in the dictionary. Check dictionary evidence in correctGermanWordClasses in src/languages/udpipe.ts before grouping particles.
