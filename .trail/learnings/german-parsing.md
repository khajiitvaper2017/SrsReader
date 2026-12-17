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
- Punctuation stuck to a word is the exception: separate it before parsing. The parser also guesses a wrong base form from it (…Häusern gives aäus), so trimming the result afterwards is not enough. Dots after a word are the reverse: a space before them loses the particle in "atmest ein…", so trim them afterwards, except on conjunctions. Texts that change need their own cache key.
- A word the parser cannot classify (X or PUNCT) must not be matched by word class. An entry without a class then wins: "ihn" opened gehts.
- Only nouns are capitalized, so at the start of a sentence a noun may win only if the parser calls the word a noun, a name or an adjective used as a noun (der Erste).
- A gendered plural-only entry cannot simply go to its singular: that fixes Karten, but turns Schulden (debts) into Schuld (guilt).
- Judge a change by the final word shown, not by the parser's lemma. Compare prose, verse and nonfiction, with UDPipe on and off.
- The two Wiktionary editions label forms differently and contain errors. Compare labels within one dictionary, and keep only the forms both agree on.
