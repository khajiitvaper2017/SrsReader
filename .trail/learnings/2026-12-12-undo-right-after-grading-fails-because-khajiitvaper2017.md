---
title: "Undo right after grading fails because the undo handler holds the previous review's id"
author: Khajiitvaper2017
date: 2026-12-12
branch: main
cost: { minutes: 29, tokens: 377572 }
id: l-d124b9c7
scope: repo
status: active
src: agent
touches:
  - src/srs/hooks/useReviewSession.ts
  - src/srs/undo.ts
  - src/srs/queue.ts
  - src/dictionaries/lookup.ts
  - src/shared/styles/dictionary.css
  - src/dictionaries/etymology.ts
  - src/srs/compound-parts.ts
  - e2e/misparses.spec.ts
---

## Decided
Not fixed yet (planned for issue #35). The cause: grading shows the next card at once and saves the grade in the background. Undo waits for that background save, but it still holds the last-review id it read before the save finished, so it sends the answer before that one. The server rejects it as "only the latest answer can be undone". A second tap undoes the right answer, but the queue reloads without that card first, so a due relearning card shows before it.
Split compound words using the etymology text from the imported Wiktionary dictionaries first, because the author wrote the split by hand there ("Verhör und Raum"). The dictionary-lookup splitter only guesses from which substrings are dictionary words. Fall back to the splitter only when there's no etymology.
Parse compound and derivation parts from the Etymology section of both Wiktionary dictionaries, and accept a split only when the parts spell the word in order (umlauts folded). This rejects historical etymologies ("From Middle High German …") without a language list. On a 6,000-entry sample from the saved profile, this reads parts from about 72% of German-edition and 61% of English-edition etymologies. A random 70 of the results were all correct. Compounds wait like siblings: a new compound is buried until each part was first answered on an earlier study day. Missing parts are added to the Mined deck, because a part from another deck must still be shown or the compound would stay buried.
Filter a compound out of the queue on each load while any of its parts was first answered on the current study day or not yet, and put those parts in its place. Filtering writes nothing for the compound and ends by itself once the parts have a day behind them.

## Watch out
Read the last review id after awaiting the pending background work (keep it in a ref set inside the grade task), not from React state captured when the handler was created. After undo, pass the undone card as the current card when reloading so the queue keeps it at the front.

In the code: src/srs/hooks/useReviewSession.ts undo() (awaits work.current, then uses the stale `last`), gradeWord/leaveCard/inBackground; src/srs/undo.ts undoReview; src/srs/queue.ts reviewQueue currentCardId keeps a given card first.
English edition: plain "ent- + tarnen" / "X + Y" text. German edition: "Determinativkompositum aus den Substantiven Verhör und Raum" (it may add the linking element "sowie dem Fugenelement -s"). Sense tags such as mil/polit are separate tag elements, not part of the gloss text. Making them unselectable therefore doesn't touch the definition. Otherwise selecting gloss text for a short answer drags the tags in.

In the code: entries.definitions structured content -> details[data.content="details-entry-Etymology"] > div[data.content="Etymology-content"]; gloss tags are div[data.content="tags"] > span[data.content="tag"] (rendered as data-sc-content). No code reads etymology yet; the current splitter is splitGermanCompound / lookupGermanCompounds in src/dictionaries/lookup.ts.
Etymologies write prefixes without a hyphen ("ver + sorgen", "für + Sorge"), so a fixed prefix/particle list marks them as affixes. Otherwise the queue would create cards for "ver". German phrasing varies a lot: "zusammengesetzt aus", "bestehend aus", "(Zusammensetzung) aus", "der Substantive", "mit dem Fugenelement", "Partikel X als Verbzusatz", "Derivation zum Verb X mit dem Derivatem ver-". Opening the review page in the saved test profile now writes cards (parts, burials), so check queue behavior in a throwaway profile with a small imported dictionary.

In the code: src/dictionaries/etymology.ts (germanEtymologyParts, spells), src/srs/compound-parts.ts (teachCompoundPartsFirst, addPartsForReviewedCompounds with cursor key compound-parts-cursor:de, rarity limit 3x), regression cases in e2e/misparses.spec.ts.
Part cards created for compounds already in review are buried until the next day at creation, so they never show on the day their compound is reviewed.

In the code: teachCompoundPartsFirst in src/srs/compound-parts.ts changes only queue.words and queue.fresh.

## Tried and ruled out
Reading only the first sentence of English etymologies missed most of them. The useful split is often later ("By surface analysis, persönlich + -keit", "Equivalent to vor- + tragen"), so every "X + Y" chain is tried. Treating 1–2 letter affixes as linking elements broke -er/-ig/-en/-in derivations. A linking element is now skipped only when it doesn't fit at the current position (the German edition lists "Fugenelement -s" last).
Burying the compound until the next day: once it was buried, later queue loads no longer pulled its parts forward, so parts gathered late (e.g. "oldest first" order) fell behind other new cards and the compound slipped another day.
