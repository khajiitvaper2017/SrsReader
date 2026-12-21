import Dexie, { type Collection } from "dexie";
import { browser } from "wxt/browser";
import type { Card } from "@/cards/model";
import { noteHeadword } from "@/cards/storage";
import { db } from "@/platform/database/db";
import type { Vocabulary } from "@/vocabulary/model";
import { textHash } from "@/shared/hash";

type QueueWord = Pick<Vocabulary, "lemma" | "reading" | "known">;
type MetadataRows = {
  notes: [string, QueueWord & { wordId?: string }][];
  total: number;
  known: number;
};
type StoredMetadata = { stamp: string; rows: MetadataRows };

const storedKey = (language: string) => `queue-metadata:${language}`;

/**
 * Changes whenever queue metadata can change: words or notes added or
 * removed, a word edited (learned state, reading), or note types changed.
 * Note field edits do not change it, so they reuse the stored metadata.
 */
async function metadataStamp(language: string) {
  const [words, latest, notes, types] = await Promise.all([
    db.vocabulary.where("language").equals(language).count(),
    db.vocabulary.orderBy("updated").lastKey(),
    db.notes.where("language").equals(language).primaryKeys(),
    db.noteTypes.toCollection().primaryKeys(),
  ]);
  return JSON.stringify([
    words,
    latest ?? null,
    notes.length,
    textHash(notes.join("\u0000")),
    textHash(types.join("\u0000")),
  ]);
}

// IndexedDB can return a whole range in one request. Stream larger
// collections to avoid keeping every definition and note HTML in memory.
async function readRange<T>(
  rows: Collection<T, string>,
  visit: (row: T) => void,
) {
  if ((await rows.count()) > 10000) return rows.each(visit);
  for (const row of await rows.toArray()) visit(row);
}

async function readRows(language: string): Promise<MetadataRows> {
  const words = new Map<string, QueueWord>();
  await readRange(
    db.vocabulary.where("language").equals(language),
    ({ id, lemma, reading, known }) => {
      words.set(id, { lemma, reading, known });
    },
  );
  const types = new Map(
    (await db.noteTypes.toArray()).map((type) => [type.id, type]),
  );
  const notes: MetadataRows["notes"] = [];
  await readRange(db.notes.where("language").equals(language), (note) => {
    const type = types.get(note.noteTypeId);
    if (!type) return;
    const saved = note.wordId && words.get(note.wordId);
    notes.push([
      note.id,
      saved
        ? { ...saved, wordId: note.wordId }
        : {
            wordId: note.wordId,
            ...noteHeadword(note, type),
            known: false,
          },
    ]);
  });
  return {
    notes,
    total: words.size,
    known: [...words.values()].filter((word) => word.known).length,
  };
}

/**
 * Notes and words for the queue. Decoding every note and word costs about a
 * second for a few thousand cards (notes hold their definition HTML), so the
 * result is kept in extension storage and reused while its stamp matches.
 */
async function readMetadata(language: string) {
  const key = storedKey(language);
  const stored = (await browser.storage.local.get(key))[key] as
    StoredMetadata | undefined;
  const { stamp, rows } = await db.transaction(
    "r",
    [db.vocabulary, db.notes, db.noteTypes],
    async () => {
      const stamp = await metadataStamp(language);
      return {
        stamp,
        rows: stored?.stamp === stamp ? stored.rows : await readRows(language),
      };
    },
  );
  if (stored?.stamp !== stamp)
    void browser.storage.local
      .set({ [key]: { stamp, rows } satisfies StoredMetadata })
      .catch(() => {});
  return { notes: new Map(rows.notes), total: rows.total, known: rows.known };
}

const metadata = new Map<string, ReturnType<typeof readMetadata>>();
Dexie.on("storagemutated", (changes) => {
  if (
    ["vocabulary", "notes", "noteTypes"].some((table) =>
      Object.keys(changes).some((key) =>
        key.startsWith(`idb://${db.name}/${table}/`),
      ),
    )
  )
    metadata.clear();
});
export function queueMetadata(language: string) {
  const cached = metadata.get(language);
  if (cached) return cached;
  const result = readMetadata(language);
  metadata.set(language, result);
  void result.catch(() => {
    if (metadata.get(language) === result) metadata.delete(language);
  });
  return result;
}
export function queueEntry(card: Card, word: QueueWord & { wordId?: string }) {
  return {
    ...word,
    id: card.id,
    noteId: card.noteId,
    deckId: card.deckId,
    language: card.language,
    created: card.created,
    card: card.schedule,
    suspended: card.suspended,
    buriedUntil: card.buriedUntil,
    minedAt: card.minedAt,
  };
}
export type QueueEntry = ReturnType<typeof queueEntry>;

export async function queueEntries(language: string, deckIds?: string[]) {
  const [{ notes }, cards] = await Promise.all([
    queueMetadata(language),
    deckIds
      ? Promise.all(
          deckIds.map((id) => db.cards.where("deckId").equals(id).toArray()),
        ).then((groups) => groups.flat())
      : db.cards.where("language").equals(language).toArray(),
  ]);
  return cards.flatMap((card) => {
    const note = notes.get(card.noteId);
    return note ? [queueEntry(card, note)] : [];
  });
}
