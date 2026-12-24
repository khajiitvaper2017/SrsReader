---
title: Resolve separable verbs from the selected dictionary spelling
author: Khajiitvaper2017
date: 2026-12-24
branch: main
id: l-9fc4b95a
scope: repo
status: active
src: agent
touches:
  - src/reader/german-context.ts
  - e2e/misparses.spec.ts
---

## Decided
Use the opening hint’s form as well as its lemma when resolving German separable verbs. In “Pass auf dich auf”, the verb belongs to the lowercase dictionary row because the capitalized row supplies the noun Pass.
## Tried and ruled out
Checking the detected lemma alone gave passen at the start of the sentence but lost the verb before the final auf could be joined.
## Watch out
Include both dictionary spellings and the compound in the regression. Without the compound, the test only exercises the initial command decision.
