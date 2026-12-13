---
title: "Hold back German compounds before the queue picks new cards, not after"
author: Khajiitvaper2017
date: 2026-12-13
branch: main
cost: { minutes: 12, tokens: 162732 }
id: l-d56e5ec4
scope: repo
status: active
src: agent
touches:
  - src/srs/compound-parts.ts
  - src/srs/queue.ts
  - src/srs/decks.ts
  - src/reader/scan.ts
  - src/reader/scan-terms.ts
  - e2e/misparses.spec.ts
  - src/dictionaries/resolve.ts
  - src/dictionaries/commands.ts
  - src/lookup/hooks/useLookupWord.ts
  - src/languages/analysis.ts
---

## Decided
Compounds waiting for their parts are now taken out of the ordered new cards before buildQueue chooses them, and the deck list (studyOverview) runs the same check without writing. Before, the study page removed them after the queue was built: their new-card slots stayed empty, learn-ahead was skipped because the queue had counted fresh cards, and the deck list still counted them. The user saw "4 new, 19 learning" on the deck list but "No reviews due" on the study page.
At a sentence end, a word plus its period is read as an abbreviation only when no ordinary attested word fits. This now applies whether UDPipe parsed the text or the offline path did. Before, the check ran only on the offline path, so with UDPipe "die Musik." matched the abbreviation "musik." (musikalisch).
A word's color and its popup must name the same dictionary word. They ranked candidates separately (scan in scanTexts, popup in lookup), and any rule added to one path split them: "Nein, es ist alles okay." was colored as the obsolete verb neinen while the popup showed nein. The scan puts its ranked word ids on the occurrence (occurrence.ranked); lookup orders its result by them, the popup selects ranked[0], and the lookup does not broadcast a recolor for a ranked occurrence.

## Tried and ruled out
Checking only the first 3 queued cards after buildQueue (the old approach) cannot keep counts, limits and learn-ahead right. The walk now checks new cards in order until the remaining new limit is filled. Results are cached per lemma, so mostly the first load pays for the dictionary lookups.
Sharing one part-of-speech helper between the two paths fixed only that one rule; the paths still differed elsewhere ("alles": scan alles, popup all).

## Watch out
The deck list check never creates part cards. A missing part counts as standing in for its compound, so the count can differ by one when a compound has two missing parts.
A sandbox copied from the template keeps the old extension service worker after a rebuild. Reload the extension through chrome://extensions (developerPrivate.reload) before checking new background code, or you test the old build.

In the code: teachCompoundPartsFirst / compoundTeaching in src/srs/compound-parts.ts (option create: false for counts), called from reviewQueue in src/srs/queue.ts and studyOverview in src/srs/decks.ts.
The existing misparse tests passed while this was broken: they cover the offline path, and the bug only showed with UDPipe in the saved profile. Check dotted-word cases with UDPipe too. To see what the reader picks without writing anything, send the "scan" action and then "lookup" with each span's occurrence from an extension page in the test browser.

In the code: src/reader/dotted-terms.ts (periodEndsSentence, takesAbbreviationPeriod), called from scanTexts in src/reader/scan.ts and lookupScanTerms in src/reader/scan-terms.ts; regression "a noun ending a parsed sentence is not read as an abbreviation" in e2e/misparses.spec.ts.
HDT lemmatizes nominative "ihr" as sie, and can tag a finite main verb as an auxiliary; correct such tokens in normalizeTokens or predicateOf so cached analyses are fixed on read. Changing udpipeInput changes the UDPipe cache key only when it inserts separations, so only those sentences re-analyze.

In the code: src/reader/scan.ts (occurrence.ranked), src/dictionaries/resolve.ts (sort by ranked), src/dictionaries/commands.ts (no recolor), src/lookup/hooks/useLookupWord.ts (select ranked[0]), src/languages/analysis.ts (normalizeTokens, predicateOf). To check agreement, compare a scan span's ids[0] with the lookup's first word through the scan and lookup RPCs in the test browser.
