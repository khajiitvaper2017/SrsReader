import type { LookupWord } from "@/dictionaries/model";
import type { Vocabulary } from "@/vocabulary/model";

export function freshWord(word: LookupWord): Vocabulary {
  return freshWordFromSnapshot({
    ...word,
    meanings: structuredClone(word.meanings),
  });
}

// snapshot() already makes a private copy of the entire definition tree.
export function freshWordFromSnapshot(word: LookupWord): Vocabulary {
  return {
    ...word,
    mined: true,
    known: false,
    version: 0,
    created: Date.now(),
    updated: Date.now(),
  };
}
