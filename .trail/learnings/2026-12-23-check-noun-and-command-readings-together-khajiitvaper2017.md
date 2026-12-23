---
title: Check noun and command readings together in German dialogue
author: Khajiitvaper2017
date: 2026-12-23
branch: main
id: l-aaaf6ee3
scope: repo
status: active
src: agent
touches:
  - src/reader/german-context.ts
  - src/reader/german-inflection.ts
---

## Decided

Compare the chosen headword in the saved mining sentences with the spelling at the token offsets. The installed dictionaries sometimes list only a subjunctive for an imperative, as with “Warte mal.”, and sometimes give an indirect reading first, as with “geht” and “gehts”.

## Tried and ruled out

Choosing any imperative at a pause turned “Krieg.” into kriegen and “Weiß sie davon?” into weißen. Bare nouns need stronger evidence. Check the subject, the direct dictionary forms and the sentence around the word together.

## Watch out

Lookup results include chains of references. A pronoun may even reach a verb. A scan of dialogue should include possessives before nouns, pronouns before verbs, and isolated replies with question marks and ellipses.
