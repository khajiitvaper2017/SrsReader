import { fieldText } from "@/cards/field-text";
import {
  cardEncounterKey,
  cardsForEncounter,
  readingCardIdentity,
} from "@/cards/encounter-key";
import { deleteCards } from "@/cards/storage";
import { db } from "@/platform/database/db";
import { srsWrite } from "@/platform/locks";
import { meaningKey } from "@/vocabulary/definitions";
import type { Vocabulary } from "@/vocabulary/model";
import { headwordId } from "@/dictionaries/pronunciation";

/** The target row with everything the user saved on either row. */
export function mergedWord(source: Vocabulary, target: Vocabulary): Vocabulary {
  const meanings = new Map(
    [...source.meanings, ...target.meanings].map((meaning) => [
      meaningKey(meaning),
      meaning,
    ]),
  );
  const overrides = { ...target.definitionOverrides };
  for (const [key, values] of Object.entries(source.definitionOverrides ?? {}))
    overrides[key] = [...new Set([...(overrides[key] ?? []), ...values])];
  return {
    ...target,
    meanings: [...meanings.values()],
    definitionOverrides: overrides,
    known: target.known || source.known,
    mined: target.mined || source.mined,
    version: Math.max(target.version, source.version) + 1,
    updated: Date.now(),
  };
}

/** Deletes a word whose cards have moved and points its records at the target. */
export async function replaceWord(source: Vocabulary, target: Vocabulary) {
  const remap = (ids: string[]) => [
    ...new Set(ids.map((id) => (id === source.id ? target.id : id))),
  ];
  await db.sentences
    .where("wordIds")
    .equals(source.id)
    .modify((row) => {
      row.wordIds = remap(row.wordIds);
      if (row.selectedWordIds) row.selectedWordIds = remap(row.selectedWordIds);
      for (const token of row.tokens) token.ids = remap(token.ids);
    });
  await db.reviews
    .where("wordId")
    .equals(source.id)
    .modify({ wordId: target.id });
  const audio = await db.audio.get(source.id);
  if (audio) {
    if (!(await db.audio.get(target.id)))
      await db.audio.put({ ...audio, id: target.id, lemma: target.lemma });
    await db.audio.delete(source.id);
  }
  await db.vocabulary.delete(source.id);
}

const duplicateTables = () => [
  db.vocabulary,
  db.notes,
  db.noteTypes,
  db.cards,
  db.cardAssets,
  db.reviews,
  db.sentences,
  db.audio,
  db.srsMeta,
  db.rwkvMeta,
  db.rwkvCards,
  db.rwkvEntities,
];

async function linkedCards(word: Vocabulary) {
  const notes = await db.notes.where("wordId").equals(word.id).toArray();
  const cards = await db.cards
    .where("noteId")
    .anyOf(notes.map((note) => note.id))
    .toArray();
  const types = await db.noteTypes.bulkGet(notes.map((n) => n.noteTypeId));
  return cards.map((card) => {
    const index = notes.findIndex((note) => note.id === card.noteId);
    const note = notes[index]!;
    return {
      ...card,
      ...readingCardIdentity(note, word.lemma),
      note,
      type: types[index],
    };
  });
}
type LinkedCard = Awaited<ReturnType<typeof linkedCards>>[number];

/** Whether an unstudied generated card only repeats an imported one. */
function redundant({ note, type, ...card }: LinkedCard, others: LinkedCard[]) {
  const imported = others.filter((other) => other.importedGenders);
  if (
    !type?.id.startsWith("reader:") ||
    card.importedGenders ||
    card.schedule?.reps ||
    note.hint ||
    note.reviewAnswer ||
    note.verbClass ||
    note.frequency?.split ||
    !imported.length ||
    (note.encounter &&
      !cardsForEncounter(imported, cardEncounterKey(note.encounter)).length)
  )
    return false;
  // Keep a card with recordings, pictures or text the user added.
  const { word, reading, definitions, sentence, translation } = type.bindings;
  const generated = [word, reading, definitions, sentence, translation];
  return note.fields.every(
    (value, index) =>
      generated.includes(index) ||
      (!fieldText(value) && !/\[sound:|<img/iu.test(value)),
  );
}

/**
 * Joins rows of one word that differ only in a missing or differently written
 * IPA reading. Studied, imported and edited cards all stay, on one word.
 */
export async function mergeDuplicateWords() {
  const duplicates = async () =>
    [
      ...Map.groupBy(
        (await db.vocabulary.toCollection().primaryKeys()) as string[],
        headwordId,
      ).values(),
    ].filter((ids) => ids.length > 1);
  if (!(await duplicates()).length) return false;
  await srsWrite(() =>
    db.transaction("rw", duplicateTables(), async () => {
      for (const ids of await duplicates()) {
        const rows: { word: Vocabulary; cards: LinkedCard[] }[] = [];
        for (const word of await db.vocabulary.bulkGet(ids))
          if (word) rows.push({ word, cards: await linkedCards(word) });
        const reviews = ({ cards }: { cards: LinkedCard[] }) =>
          cards.reduce((sum, card) => sum + (card.schedule?.reps ?? 0), 0);
        // Every device must pick the same row, so the ID breaks ties.
        rows.sort(
          (a, b) =>
            Number(!!b.word.reading) - Number(!!a.word.reading) ||
            reviews(b) - reviews(a) ||
            (a.word.id < b.word.id ? -1 : 1),
        );
        const [target, ...sources] = rows;
        let word = target!.word;
        const kept = target!.cards;
        const dropped: string[] = [];
        for (const source of sources) {
          for (const card of source.cards)
            if (redundant(card, kept)) dropped.push(card.id);
            else kept.push(card);
          await db.notes
            .where("wordId")
            .equals(source.word.id)
            .modify((note) => {
              note.wordId = word.id;
              note.version++;
              note.updated = Date.now();
            });
          word = mergedWord(source.word, word);
          await replaceWord(source.word, word);
        }
        if (!kept.some((card) => card.id === word.readingCardId))
          word.readingCardId = kept[0]?.id;
        await db.vocabulary.put(word);
        if (dropped.length) await deleteCards(dropped);
      }
      // Undo data can name a word or card that no longer exists.
      await db.srsMeta.update("main", { undo: undefined });
    }),
  );
  return true;
}
