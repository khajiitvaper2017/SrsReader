---
title: "The parser suggests German words, and the dictionary decides"
author: Khajiitvaper2017
date: 2026-12-15
branch: main
id: l-d56e5ec4
scope: repo
status: active
src: agent
touches:
  - src/languages/analysis.ts
  - src/languages/udpipe.ts
  - src/reader/scan.ts
  - src/dictionaries/resolve.ts
  - src/dictionaries/german-ranking.ts
  - src/reader/german-context.ts
  - src/mining/analysis.ts
---

## Decided
- UDPipe guesses lemmas and particles it does not know. Accept its answer only if the dictionary supports it for that spelling. Auxiliaries, separable verbs and reflexives are the exception, because the spelling alone cannot name them.
- A word's color and its popup must name the same dictionary word. The scan ranks once and passes its choice to the lookup. Rules added to only one path made them disagree.
- The reader, popup and book mining share one ranking. Put new rules there.
- The owner wants one card per word. Declined articles, pronouns and old spellings go to the base word. Plural-only words with their own meaning, such as Leute, keep their card.
- Context hints rank the matches but never remove the alternatives. A gender guessed from nearby words belongs to that sentence, not to the card.

In the code: `occurrence.ranked` in `src/reader/scan.ts`, `preferAttestedLemmas` in `src/dictionaries/grammar.ts`, `baseHeadword` in `src/dictionaries/german-ranking.ts`, `normalizeTokens` in `src/languages/analysis.ts`.

## Tried and ruled out
- Word lists that reject separable particles. The same words form real verbs: gleichkommen, eintreten.
- Broad spelling or tense rules without the dictionary. Each fixed one word and broke others, such as führen becoming fahren.
- Frequency to separate words with the same spelling. The lists count the spelling, not the word.

## Watch out
- Correct parser mistakes when an analysis is read, so cached analyses are fixed too.
- Judge a change by the final word shown, not by the parser's lemma. Compare prose, verse and nonfiction, with UDPipe on and off.
- The two Wiktionary editions label forms differently and contain errors. Compare labels within one dictionary, and keep only the forms both agree on.
