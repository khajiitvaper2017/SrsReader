---
title: Keep one-line subtitle cues separate when mining German text
author: Khajiitvaper2017
date: 2026-12-18
branch: main
id: l-a6e0a94c
scope: repo
status: active
src: agent
touches:
  - src/mining/text.ts
  - src/reader/german-context.ts
  - src/languages/analysis.ts
  - src/dictionaries/german-classes.ts
  - src/dictionaries/german-ranking.ts
---

## Decided
Use the pattern of line endings in miningText before sentence splitting. In both German game exports over 99% of lines ended in punctuation, but one ended with a signature and the next began with “Gut gemacht”. A paragraph separator keeps them apart in both sentenceSegments and udpipeInput.

## Tried and ruled out
Treating every single newline as a space joined the signature to the next speaker. Splitting every newline would break hard-wrapped Grimm sentences.

## Watch out
fetchTerms returns only exact-case rows when available. The installed dictionaries returned only names for “Alles” and “Sind”, so ranking alone cannot help if the scan never asks for the lowercase form or its lemma. Check both initialForm and analysisTerms.

The installed Wiktionary data resolved several participles with the label “active infinitive extended”, even though the entry index also showed “past participle”. Comparing only the latter label passed the test fixture and failed in the reader. Reuse the participle resolver in german-context.ts and verify the final match against the installed dictionaries.
