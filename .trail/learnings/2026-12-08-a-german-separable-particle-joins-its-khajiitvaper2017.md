---
title: A German separable particle joins its verb only when a dictionary has the joined verb
author: Khajiitvaper2017
date: 2026-12-08
branch: main
cost: { minutes: 90, tokens: 1284249 }
id: l-4204b6ca
scope: repo
status: active
src: agent
touches:
  - src/languages/analysis.ts
  - src/reader/scan.ts
  - src/languages/udpipe.ts
  - src/dictionaries/resolve.ts
  - e2e/misparses.spec.ts
  - src/dictionaries/grammar.ts
  - src/dictionaries/components/Meanings.tsx
  - src/cards/encounter-key.ts
  - src/drills/model.ts
  - src/drills/paradigm.ts
---

## Decided
- UDPipe sometimes tags an adverb as a separable particle (compound:prt, PTKVZ), e.g. "geht gleich" -> "gleichgehen". The analysis cannot see dictionaries, so it records the joined verb plus fallback terms; the scan and the popup lookup check the dictionary and, if the joined verb has no entry, treat the particle as its own word and drop the group highlight.
- Rejecting particles by a word list was ruled out: gleich, ein, etc. also form real separable verbs (gleichkommen, eintreten).
- A German surface that is itself a plural-tagged noun headword (Leute, "n pl pl-only") ranks above the parser's singular lemma (Leut). Moving every plural surface first was ruled out: "Arme" (arms) would prefer the noun "Arme" (poor person).
- A nominalized infinitive parsed as NOUN ("beim Einsteigen") counts as found when the verb entry matches case-insensitively, so the popup does not invent a capitalized stem headword ("Einsteig").
- German modal auxiliaries (STTS VM*, e.g. "kannst" in "du kannst losfahren") stop the aux-to-main-verb walk, so they resolve to können instead of the main verb. haben/sein/werden still group with their verb.
- UDPipe tags sentence-initial vocatives like "Papa," as ADJD. Before analysis terms are built (scan and popup), a capitalized German ADJ/ADV token is retagged NOUN when the enabled dictionaries' defined entries for it have noun tags and no adjective/adverb tags. "Gut,", "Klar,", "Schade," keep ADJ because they have adjective entries.
- When every dictionary entry conflicts with the sentence grammar (e.g. "90" -> noun "Neunzig"), the popup shows all entries instead of collapsing them.
- UDPipe lemmatizes attributive present participles to the infinitive ("angehender" -> angehen). normalizeTokens turns an ADJ token whose lemma ends in -n and whose form starts with lemma+"d" into the participle lemma (angehend, laufend), so the popup ranks the adjective entry first; the infinitive stays a lower candidate.
- UDPipe sometimes keeps a subtitle dialogue dash inside the first token ("-Geschäftspartner", "-Treten", "-Danke"), lemma included, so the word fails lookup or resolves differently from run to run. normalizeTokens now strips a leading -, ‐, ‑, – or — from the first token of a sentence; the span start moves past the dash because start is derived from the stripped form.
- This is the likely cause of the unreproduced "-Treten yellow / ein red" report: whether the dash stays in the lemma depends on the UDPipe run, so the dashed token's terms differed while the particle still resolved to eintreten.
- Grammar drills (issue #32) are free practice, not FSRS items: sessions of 20 from mature (default) or reviewed cards, German only. Misses go to a local drillMisses table (schema v29) that is not in the sync tracking set and come first next session.
- Form tables come from Wiktionary form-of labels in both wty-de-en (English labels) and wty-de-de (German labels), parsed per dictionary. A noun's singular cell missing from a dictionary's table is that dictionary's headword; when dictionaries disagree on a cell, only shared forms are kept and an empty intersection drops the cell. This removes archaic or wrong rows such as "Frauen" as genitive singular and "kömmt".
- Irregular verbs are those whose 3rd person preterite is not stem+te/ete (handles separable "ging an", mixed "brachte", "hatte").
- UDPipe's German model returns Swiss spellings as lemmas (Spaß -> Spass), so the Swiss dictionary entry ranked first and the reader colored the word by it instead of the saved Spaß card. normalizeTokens restores ß in the lemma when the text before each "ss" equals the form's text before an "ß", with umlauts folded (Füße -> Fuß, heißt -> heißen).
- UDPipe's lemmatizer guesses lemmas for forms it does not know (reingekommen -> reinnehmen, Spaß -> Spass, Perseiden -> Perseide), and lookups ranked that guess first. For German, a token whose terms start with its own parser lemma now records it as parserLemma; the scan and popup rank the surface's own dictionary lemmas first whenever the dictionary resolves the surface and the parser lemma is not among them. When the dictionary lists the parser lemma as one option (weißt: wissen/weiß/weißen), the parser still decides.
- Construction lemmas (auxiliaries, separable verbs, reflexives) are exempt because the surface alone cannot name them (habe -> sehen, kam ... an -> ankommen).
- "K.O.-Tropfen" had no match: Wiktionary spells it "K.-o.-Tropfen", and the letter-based compound splitter drops the dots, so it cannot split initials. The hyphenated-compound join used for lookup now rewrites leading dotted initials with hyphens (K.O.- -> K.-O.-), which matches the entry case-insensitively in the scan and the popup; the popup's noun fallback accepts that spelling as the noun.
- "Google Drive could not be reached" was shown for SrsReader-account sync too, because both providers report SYNC_NETWORK and the text named Drive. The sync hook now maps it to a provider-specific key. The server itself answered in about 0.2 s when probed; the reported error matched transient network failures on this machine, which automatic sync retries.

In the code: joinedGermanCompound (src/languages/text.ts), hasNoun in lookup (src/dictionaries/resolve.ts), errorKey in useSync (src/sync/hooks/useSync.ts).

## Watch out
- wty-de-de lists "gleichen" as a form of "weich" (bad source data), and lookup follows form references transitively (gleich -> gleichen -> weich), so weich still appears as a lower candidate for "gleich". Restricting two-hop chains was not done: it would also cut declined participles (verheirateten -> verheiratet -> verheiraten).
- Tests in e2e/misparses.spec.ts cannot import modules that pull in i18n JSON (e.g. dictionaries/grammar.ts); test pure helpers from i18n-free modules only.

In the code: SurfaceAnalysis.separableVerb (src/languages/analysis.ts), fallback in scanTexts (src/reader/scan.ts) and lookup (src/dictionaries/resolve.ts), preferPluralHeadword (src/dictionaries/grammar.ts).
- Papa still lists Mami/Vati/Mutti: the dictionaries store gender counterparts as references labeled "masculine"/"feminine", which lookup follows like inflections. Not fixed yet.

In the code: predicateOf (src/languages/analysis.ts), correctGermanWordClasses (src/languages/udpipe.ts), anyMatching in Meanings (src/dictionaries/components/Meanings.tsx).
- "-Treten Sie ein." showing "-Treten" yellow (treten, young) while "ein" was red (eintreten, unknown) did not reproduce: a direct scan, a local page, and the user's saved asbplayer page all color both parts as eintreten. A dictionary-only pass is ruled out (it would leave "ein" uncolored as known) and asbplayer did not merge neighbor cues (cue 13 ends with a period). Likely cause: UDPipe kept the dialogue dash in the first token; fixed by stripping it.

In the code: normalizeTokens (src/languages/analysis.ts).
- Subjunctive, adjective-declension, diminutive and archaic labels are excluded on purpose; there are no subjunctive translations yet.
- Czech is not supported: the test profile has no Czech dictionary, so its labels are unverified.

In the code: src/drills/ (paradigm.ts parses labels, generate.ts builds sessions), dictionaryInflectionSources (src/dictionaries/inflections.ts), drillMisses in src/platform/database/schema.ts and src/backups/full-model.ts.
- This replaces one-off lemma patches as the first line of defense; keep word-specific normalizeTokens fixes only for forms the dictionary also links to the wrong lemma.

In the code: SurfaceAnalysis.parserLemma (src/languages/analysis.ts), preferAttestedLemmas (src/dictionaries/grammar.ts), used in scanTexts (src/reader/scan.ts) and lookup (src/dictionaries/resolve.ts).

## Tried and ruled out
- A pure rule without the dictionary (capitalized + comma at sentence start) cannot separate "Papa," from "Gut,".
- Merging all dictionaries' labels into one list (as the study card's forms do) let one dictionary's archaic or mislabeled rows into the answers.
- Comparing only the letter before ß/ss turned the corrected "wissen" (for "weißt") into "wißen"; the whole prefix must match, which also keeps ließ -> lassen and aß -> essen.

In the code: germanEszett (src/languages/analysis.ts).
