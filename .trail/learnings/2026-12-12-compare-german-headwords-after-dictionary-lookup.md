---
title: Compare German headwords after dictionary lookup as well as before it
date: 2026-12-12
branch: main
scope: repo
status: active
src: agent
touches:
  - src/reader/german-context.ts
  - src/reader/german-agreement.ts
  - src/dictionaries/german-ranking.ts
  - src/dictionaries/lookup-rows.ts
  - src/dictionaries/resolve.ts
  - src/mining/analysis.ts
  - src/mining/decks.ts
  - e2e/misparses.spec.ts
---

## Decided

- Use German context hints to rank dictionary matches. Keep alternatives available. A gender inferred from nearby words belongs to that occurrence and must stay out of card identity.
- Reuse dictionary reads within one mining run. Recheck saved words before writing because another tab may save a word while its definitions load. Keep the shared stylesheet on the note type.
- Measure the selected headword and example span in the reader and miner. Inspect the original model token when the online path goes wrong.

## Tried and ruled out

- Candidate counts alone were misleading. Extra local candidates often captured inflected forms. The online path sometimes joined unrelated words.
- Scoring only raw UDPipe lemmas missed errors introduced later. For example, the model correctly classified sentence-initial “In” as a preposition, yet lookup selected “Inspektion”. The reverse also happens when a split verb needs a combined headword.

## Watch out

- The German offline path did well on a random sample from one nonfiction book. UDPipe did better on a separate sample of longer words, especially finite verbs. Keep both distributions in future comparisons.
- A missing compound with automatic splitting disabled can reflect dictionary coverage even if the model returned the right lemma.
- Test offline parsing with UDPipe disabled as well as disconnected. Previously cached UDPipe analyses remain available without a connection.
