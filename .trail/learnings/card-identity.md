---
title: "A card keeps its identity, and different meanings get their own card"
author: Khajiitvaper2017
date: 2026-12-15
branch: main
id: l-e3222327
scope: repo
status: active
src: agent
touches:
  - src/srs/frequency-cards.ts
  - src/srs/frequency-senses.ts
  - src/srs/frequency-upgrade.ts
  - src/cards/study.ts
  - src/anki/conversion.ts
  - src/srs/deck-tree.ts
  - src/srs/study-day.ts
  - src/vocabulary/state.ts
---

## Decided
- Never change the ID of a saved word, card or deck. History, notes and sync all point to it. Match an imported reading to the dictionary when showing the card instead.
- Noun genders and strong and weak verbs with separate dictionary entries get separate cards. The existing card keeps its history and takes the meaning that fits its short answer. The other meaning becomes a new card.
- A mined noun card shows one gender. A gender that dictionaries mark only as regional, rare or dated, such as Austrian "das Mensch", is another word: it stays off the card and gets its own when a sentence uses it. Hiding all dialect entries was rejected.
- A verb card mined from a sentence takes the verb that fits the mined form and gets no second card.
- A renamed or moved deck stores only its own name and parent. Full paths are built for display and Anki export.
- The next-day delay applies only to cards mined without a rating. A rating in the popup already starts learning.
- The short answer is the user's own text. Installing or changing a dictionary must not replace it.
- Words that differ only in missing or differently written IPA are one word. Any check for an already saved word must ignore phonetic readings, because imported cards have IPA that dictionary words lack. Other readings, such as kana, still separate words.
- Joining duplicates keeps the row with IPA and moves the cards to it. Only unstudied generated copies of an imported card are removed. If either row was mastered, the word is mastered.

In the code: `addVariant` and `splitVerbCard` in `src/srs/frequency-cards.ts`, `withoutRareGenders` in `src/dictionaries/grammar-tags.ts`, `noteVerbClass` in `src/srs/frequency-senses.ts`, `deckTree` and `deckBranch` in `src/srs/deck-tree.ts`, `minedCardDeferredUntil` in `src/srs/study-day.ts`, `headwordId` in `src/dictionaries/pronunciation.ts`, `mergeDuplicateWords` in `src/vocabulary/duplicates.ts`.

## Tried and ruled out
- Comparing strong and weak labels across dictionaries. The editions disagree about ordinary verbs such as bringen. An entry with both labels is one verb.

## Watch out
- German Wiktionary marks only the strong verb. The unmarked entry beside it is the weak one.
- A deck refresh merges generated cards into imported ones, so it must compare gender and verb type first.
- The reader cannot tell which verb "bewegt" is, so a new second card must not recolor a learned word.
- A joined card keeps its old ID, which can equal the ID of the removed word. Creating that word again would collide.
