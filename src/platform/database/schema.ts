import type Dexie from "dexie";

// Version 28 is the baseline: upgrade steps for earlier versions were removed.
// Add each later change as a new version below with its upgrade. `through`
// opens a restored backup at its own version before upgrading it.
export const oldestSupportedVersion = 28;

export function defineSchema(database: Dexie, through = Infinity) {
  database.version(28).stores({
    settings: "id",
    dictionaries: "id, revisionId, order",
    entries: "id, revisionId, [revisionId+folded]",
    entryMatches: "id, [revisionId+folded], *lemmaReferences",
    frequencies: "id, revisionId, [revisionId+folded], [revisionId+rank]",
    ipa: "id, revisionId, [revisionId+folded]",
    tags: "id, revisionId",
    dictionaryMedia: "id, revisionId",
    phrases: "id, revisionId, [revisionId+first]",
    archives: "id",
    exampleCorpora: "language",
    morphology: "language",
    nechybujte: "term",
    spanishdict: "term",
    analyses: "key",
    sentences: "id, language, *wordIds",
    vocabulary: "id, language, lemma, updated, readingCardId",
    reviews:
      "id, cardId, wordId, language, time, [cardId+time], [time+sequence], &sequence",
    decks: "id, language",
    srsMeta: "id",
    rwkvMeta: "id",
    rwkvEntities: "id",
    rwkvCards: "id",
    noteTypes: "id, sourceId",
    notes: "id, noteTypeId, wordId, mediaNamespace, sourceId, language",
    cards: "id, noteId, deckId, language, sourceId",
    cardAssets: "id, namespace, [namespace+name]",
    ankiReviews: "id, cardId, sourceId",
    audio: "id",
    importTasks: "id",
    importFiles: "id",
    syncMeta: "id",
    syncMedia: "key, table, hash, missing, generation",
  });
  if (through <= 28) return;
  // Grammar drill misses stay on this device; they are not synced.
  database.version(29).stores({ drillMisses: "id, language" });
  if (through <= 29) return;
  // Analyzed books stay on this device too; only cards made from them sync.
  database.version(30).stores({ miningSources: "id" });
  if (through <= 30) return;
  // database.version(31)...
}
