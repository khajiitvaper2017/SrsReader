---
title: Verify German verb and noun readings against competing dictionary links
author: Khajiitvaper2017
date: 2026-12-12
branch: main
id: l-6b9f5fb4
scope: repo
status: active
src: agent
touches:
  - src/reader/german-context.ts
  - src/reader/german-inflection.ts
  - src/dictionaries/german-ranking.ts
  - src/reader/scan.ts
  - e2e/misparses.spec.ts
---

## Decided

Compare final reader spans, popup headwords and mining matches. For capitalized function words, prefer a verified parser lemma when the case-sensitive lookup only returns an incompatible class. Preserve plural-only entries. Require an attested noun plural before promoting a singular over a plural headword.

## Tried and ruled out

Treating every Partizip Perfekt link as direct turned getroffen into triefen via a variant. The imported dictionaries can instead label the useful verb link active infinitive extended. Weak past forms can also be reached via a declined adjective and a third-person present form. Skipping every von ... aus broke ruhte sich von der Anstrengung aus. Skipping any comma pair attached zu to hatte across an infinitive clause in Kafka.

## Watch out

Verse starts may capitalize function words without sentence punctuation. Compare changes on verse, prose and nonfiction, including negative controls. Exclude foreign-language archive notices when evaluating the German text. Some missing compounds can yield a whole lookup lemma from a verified head but still have no definition eligible for book mining.
