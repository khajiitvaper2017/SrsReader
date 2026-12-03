import { emptySchedule } from "@/srs/model";
import type { Card, Note } from "@/cards/model";
import { readingCardIdentity } from "@/cards/encounter-key";
import { db } from "@/platform/database/db";
import type { Vocabulary } from "@/vocabulary/model";
import { frequencyGenders } from "@/srs/frequency-senses";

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

export async function updateFrequencyVariants(
  word: Vocabulary,
  card: Card,
  note: Note,
) {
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
  const bindings = (await db.noteTypes.get(note.noteTypeId))?.bindings;
  if (!bindings) return;
  const sharedFields = new Set([
    bindings.word,
    bindings.reading,
    bindings.definitions,
    bindings.wordAudio,
  ]);
  const now = Date.now();
  for (const alternative of genders) {
    if (
      alternative === gender ||
      alternatives.some((entry) => entry.frequency?.gender === alternative)
    )
      continue;
    const id = `frequency:${JSON.stringify([word.id, alternative])}`;
    await db.notes.add({
      id,
      noteTypeId: note.noteTypeId,
      language: note.language,
      wordId: word.id,
      mediaNamespace: note.mediaNamespace,
      frequency: { gender: alternative, split: true },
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
      language: card.language,
      schedule: word.known ? null : emptySchedule(now),
      suspended: false,
      leech: false,
      retentionOverride: null,
      srsVersion: 0,
      version: 0,
      created: now,
      updated: now,
    });
  }
}
