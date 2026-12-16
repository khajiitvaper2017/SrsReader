---
title: "Mining keeps the analyzed book and gives each word several short sentences"
author: Khajiitvaper2017
date: 2026-12-16
branch: main
id: l-5c7e21ab
scope: repo
status: active
src: agent
touches:
  - src/mining/parsed.ts
  - src/mining/analysis.ts
  - src/mining/decks.ts
  - src/examples/sentences.ts
---

## Decided
- A mined word gets up to ten sentences. The user wants few other unknown words first, then short ones. A single long sentence was rejected.
- Sentences are picked when words are saved, not during analysis, so picks follow what the user knows by then.
- The analysis of each book stays on the device and is not synced. More words can be mined from it later without parsing again.
- All sentences of a card share its part of speech and, for nouns, its gender, because a contextual card teaches one meaning.
- Updating saved cards never changes a schedule. A studied card only gets sentences with the same word form. A new card may change its form.

In the code: `sentencePicker` in `src/mining/parsed.ts`, `refreshMinedSentences` and `joinableDeck` in `src/mining/decks.ts`, `sourceExamples` in `src/examples/sentences.ts`.

## Watch out
- Mined words cannot join a frequency deck. Refreshing that deck deletes new words its dictionary does not list.
- About half of a book's words occur only once, so they have one sentence, however long it is.
