import { emptySchedule } from "@/srs/model";
import type { Card, Note } from "@/cards/model";
import { readingCardIdentity } from "@/cards/encounter-key";
import { db } from "@/platform/database/db";
import type { Vocabulary } from "@/vocabulary/model";
import { frequencyGenders, noteVerbClass } from "@/srs/frequency-senses";

export function isGeneratedFrequencyCard(
  card: Card,
  note: Note,
  word: Vocabulary,
) {
  return (
    !word.mined &&
    note.noteTypeId.startsWith("reader:") &&
    !note.encounter &&
    readingCardIdentity(note, word.lemma).importedGenders === undefined &&
    card.id === note.id &&
    (card.id === word.id || !!note.frequency)
  );
}

/** Adds a new card for another word that shares this note's spelling. */
async function addVariant(
  word: Vocabulary,
  card: Card,
  note: Note,
  id: string,
  identity: Pick<Note, "frequency" | "verbClass">,
) {
  const bindings = (await db.noteTypes.get(note.noteTypeId))?.bindings;
  if (!bindings) return;
  const sharedFields = new Set([
    bindings.word,
    bindings.reading,
    bindings.definitions,
    bindings.wordAudio,
  ]);
  // A copy restored through an older version can lack the card's identity.
  if (await db.notes.update(id, identity)) return;
  const now = Date.now();
  await db.notes.add({
    id,
    noteTypeId: note.noteTypeId,
    language: note.language,
    wordId: word.id,
    mediaNamespace: note.mediaNamespace,
    ...identity,
    fields: note.fields.map((value, index) =>
      sharedFields.has(index) ? value : "",
    ),
    tags: [],
    version: 0,
    created: now,
    updated: now,
  });
  await db.cards.add({
    id,
    noteId: id,
    templateOrdinal: 0,
    deckId: card.deckId,
    minedAt: card.minedAt,
    language: card.language,
    schedule: word.known ? null : emptySchedule(now),
    suspended: card.suspended,
    leech: false,
    retentionOverride: null,
    srsVersion: 0,
    version: 0,
    created: now,
    updated: now,
  });
}

/**
 * Keeps a card on the strong or weak verb it teaches and adds a card for the
 * other one. A card mined from a sentence teaches only that sentence's verb.
 */
export async function splitVerbCard(word: Vocabulary, card: Card, note: Note) {
  if (!note.noteTypeId.startsWith("reader:")) return;
  const verbClass = note.verbClass ?? noteVerbClass(word, note);
  if (!verbClass) return;
  if (!note.verbClass)
    await db.notes.update(note.id, {
      verbClass,
      version: note.version + 1,
      updated: Date.now(),
    });
  if (note.encounter) return;
  const other = verbClass === "Strong" ? "Weak" : "Strong";
  const saved = await db.notes.where("wordId").equals(word.id).toArray();
  if (saved.some((entry) => !entry.encounter && entry.verbClass === other))
    return;
  await addVariant(
    word,
    card,
    note,
    `verb:${JSON.stringify([word.id, other])}`,
    { verbClass: other, frequency: { split: true } },
  );
}

export async function updateFrequencyVariants(
  word: Vocabulary,
  card: Card,
  note: Note,
) {
  await splitVerbCard(word, card, note);
  const genders = frequencyGenders(word.language, word.meanings);
  const gender = note.frequency?.gender ?? genders[0];
  const split = note.frequency?.split || genders.length > 1 || undefined;
  if (
    !note.frequency ||
    note.frequency.gender !== gender ||
    note.frequency.split !== split
  )
    await db.notes.update(note.id, {
      frequency: { gender, split },
      version: note.version + 1,
      updated: Date.now(),
    });
  if (!split || genders.length < 2) return;
  const alternatives = await db.notes.where("wordId").equals(word.id).toArray();
  for (const alternative of genders) {
    if (
      alternative === gender ||
      alternatives.some((entry) => entry.frequency?.gender === alternative)
    )
      continue;
    await addVariant(
      word,
      card,
      note,
      `frequency:${JSON.stringify([word.id, alternative])}`,
      { frequency: { gender: alternative, split: true } },
    );
  }
}
