import { db } from "@/platform/database/db";
import { srsWrite } from "@/platform/locks";
import type { Card, Note } from "@/cards/model";
import { readingCardIdentity } from "@/cards/encounter-key";
import { germanArticleSpellings, germanNounField } from "@/cards/noun-article";
import { normalize } from "@/languages/text";
import { isPhoneticReading } from "@/dictionaries/pronunciation";
import { invalidateRwkv } from "@/srs/engines/rwkv/storage";
import {
  isGeneratedFrequencyCard,
  splitVerbCard,
  updateFrequencyVariants,
} from "@/srs/frequency-cards";
import { frequencyGenders, verbClasses } from "@/srs/frequency-senses";
import { meaningKey } from "@/vocabulary/definitions";
import type { Vocabulary } from "@/vocabulary/model";

const upgradeId = "frequency-card-upgrade";
export const verbUpgradeId = "verb-class-upgrade";

type SavedCard = { card: Card; note: Note; word: Vocabulary };

function headword(word: Vocabulary) {
  const lemma =
    word.language === "de" ? germanNounField(word.lemma).lemma : word.lemma;
  return JSON.stringify([word.language, normalize(lemma)]);
}

function equivalent(source: SavedCard, target: SavedCard) {
  if (
    source.note.verbClass &&
    target.note.verbClass &&
    source.note.verbClass !== target.note.verbClass
  )
    return false;
  const left = normalize(source.word.reading.trim());
  const right = normalize(target.word.reading.trim());
  if (
    left !== right &&
    !(!left && isPhoneticReading(right)) &&
    !(!right && isPhoneticReading(left))
  )
    return false;
  const sourceGender = source.note.frequency?.gender;
  const targetGenders = readingCardIdentity(
    target.note,
    target.word.lemma,
  ).importedGenders;
  const genders = targetGenders?.length
    ? targetGenders
    : frequencyGenders(target.word.language, target.word.meanings);
  return source.note.frequency?.split && sourceGender
    ? genders.length === 1 && genders[0] === sourceGender
    : !sourceGender || !genders.length || genders.includes(sourceGender);
}

async function merge(source: SavedCard, target: SavedCard) {
  const { card, note, word } = target;
  const types = await db.noteTypes.bulkGet([
    source.note.noteTypeId,
    note.noteTypeId,
  ]);
  if (!types[0] || !types[1]) return false;
  const fields = [...note.fields];
  const bindings = types[0].bindings;
  const generated = new Set([
    bindings.word,
    bindings.reading,
    bindings.definitions,
  ]);
  // An extra field or media with no equivalent slot keeps its original card.
  for (const [index, value] of source.note.fields.entries()) {
    if (!value || generated.has(index)) continue;
    const from = types[0].fields[index]?.name;
    const to = types[1].fields.findIndex(({ name }) => name === from);
    if (
      to < 0 ||
      (fields[to] && fields[to] !== value) ||
      (source.note.mediaNamespace !== note.mediaNamespace &&
        /\[sound:|<[^>]+\bsrc\s*=/iu.test(value))
    )
      return false;
    fields[to] = value;
  }
  if (
    (note.hint && source.note.hint && note.hint !== source.note.hint) ||
    (note.reviewAnswer &&
      source.note.reviewAnswer &&
      note.reviewAnswer !== source.note.reviewAnswer)
  )
    return false;
  const separateWord = source.word.id !== word.id;
  const lastWordCard =
    separateWord &&
    (await db.notes.where("wordId").equals(source.word.id).count()) === 1;
  const sourceAudio = lastWordCard
    ? await db.audio.get(source.word.id)
    : undefined;
  const targetAudio = sourceAudio ? await db.audio.get(word.id) : undefined;

  const now = Date.now();
  const sourceLast = source.card.schedule?.lastReviewAt;
  // Preserve both logs. The schedule follows the card with the latest saved answer.
  const latest =
    sourceLast != null &&
    sourceLast > (card.schedule?.lastReviewAt ?? -Infinity)
      ? source.card
      : card;
  await db.cards.put({
    ...card,
    schedule: latest.schedule,
    preferredAudio: card.preferredAudio ?? source.card.preferredAudio,
    buriedUntil:
      Math.max(card.buriedUntil ?? 0, source.card.buriedUntil ?? 0) ||
      undefined,
    suspended: card.suspended || source.card.suspended,
    leech: card.leech || source.card.leech,
    retentionOverride: card.retentionOverride ?? source.card.retentionOverride,
    srsVersion: Math.max(card.srsVersion, source.card.srsVersion) + 1,
    version: Math.max(card.version, source.card.version) + 1,
    updated: now,
  });
  await db.notes.put({
    ...note,
    fields,
    hint: note.hint ?? source.note.hint,
    reviewAnswer: note.reviewAnswer ?? source.note.reviewAnswer,
    tags: [...new Set([...note.tags, ...source.note.tags])],
    version: note.version + 1,
    updated: now,
  });
  const meanings = new Map(
    [...source.word.meanings, ...word.meanings].map((meaning) => [
      meaningKey(meaning),
      meaning,
    ]),
  );
  const overrides = { ...word.definitionOverrides };
  for (const [key, values] of Object.entries(
    source.word.definitionOverrides ?? {},
  ))
    overrides[key] = [...new Set([...(overrides[key] ?? []), ...values])];
  await db.vocabulary.put({
    ...word,
    meanings: [...meanings.values()],
    definitionOverrides: overrides,
    known: word.known || source.word.known,
    mined: word.mined || source.word.mined,
    readingCardId:
      !word.readingCardId || word.readingCardId === source.card.id
        ? card.id
        : word.readingCardId,
    version: Math.max(word.version, source.word.version) + 1,
    updated: now,
  });
  await db.reviews
    .where("cardId")
    .equals(source.card.id)
    .modify((review) => {
      review.cardId = card.id;
      review.wordId = word.id;
      if (review.before) review.before.id = card.id;
      if (review.fsrsLog) review.fsrsLog.cardId = card.id;
    });
  await db.ankiReviews
    .where("cardId")
    .equals(source.card.id)
    .modify({ cardId: card.id });
  await db.cards.delete(source.card.id);
  await db.notes.delete(source.note.id);
  if (
    !(await db.notes
      .where("mediaNamespace")
      .equals(source.note.mediaNamespace)
      .count())
  )
    await db.cardAssets
      .where("namespace")
      .equals(source.note.mediaNamespace)
      .delete();
  if (lastWordCard) {
    const remap = (ids: string[]) => [
      ...new Set(ids.map((id) => (id === source.word.id ? word.id : id))),
    ];
    await db.sentences
      .where("wordIds")
      .equals(source.word.id)
      .modify((row) => {
        row.wordIds = remap(row.wordIds);
        if (row.selectedWordIds)
          row.selectedWordIds = remap(row.selectedWordIds);
        for (const token of row.tokens) token.ids = remap(token.ids);
      });
    await db.reviews
      .where("wordId")
      .equals(source.word.id)
      .modify({ wordId: word.id });
    if (sourceAudio && !targetAudio)
      await db.audio.put({ ...sourceAudio, id: word.id, lemma: word.lemma });
    if (sourceAudio) await db.audio.delete(source.word.id);
    await db.vocabulary.delete(source.word.id);
  } else if (separateWord && source.word.readingCardId === source.card.id) {
    const remaining = await db.notes
      .where("wordId")
      .equals(source.word.id)
      .primaryKeys();
    const replacement = await db.cards.where("noteId").anyOf(remaining).first();
    await db.vocabulary.update(source.word.id, {
      readingCardId: replacement?.id,
      version: source.word.version + 1,
      updated: now,
    });
  }
  return true;
}

export const frequencyRepairTables = () => [
  db.decks,
  db.cards,
  db.notes,
  db.noteTypes,
  db.vocabulary,
  db.reviews,
  db.ankiReviews,
  db.audio,
  db.cardAssets,
  db.sentences,
  db.syncMeta,
  db.srsMeta,
  db.rwkvMeta,
  db.rwkvCards,
  db.rwkvEntities,
];

export function repairFrequencyCards(once = false, inDeck?: string) {
  return db.transaction("rw", frequencyRepairTables(), async () => {
    if (once && (await db.syncMeta.get(upgradeId))) return;
    const decks = inDeck
      ? await db.decks.bulkGet([inDeck])
      : await db.decks.toArray();
    const deckIds = decks.flatMap((deck) =>
      deck?.dictionaryId ? [deck.id] : [],
    );
    if (deckIds.length) {
      const cards = await db.cards.where("deckId").anyOf(deckIds).toArray();
      const sourceNotes = await db.notes.bulkGet(
        cards.map((card) => card.noteId),
      );
      const sourceWords = await db.vocabulary.bulkGet(
        sourceNotes.map((note) => note?.wordId ?? ""),
      );
      const lemmas = new Set<string>();
      const sources = cards.flatMap((card, index) => {
        const note = sourceNotes[index];
        const word = sourceWords[index];
        if (!note || !word || !isGeneratedFrequencyCard(card, note, word))
          return [];
        lemmas.add(word.lemma);
        if (word.language === "de")
          for (const alias of germanArticleSpellings(word.lemma))
            lemmas.add(alias);
        return [{ card, note, word }];
      });
      const words = new Map(
        (
          await db.vocabulary
            .where("lemma")
            .anyOf([...lemmas])
            .toArray()
        ).map((word) => [word.id, word]),
      );
      const noteWords = new Map<string, Vocabulary>();
      const wordNotes = Map.groupBy(
        await db.notes
          .where("wordId")
          .anyOf([...words.keys()])
          .toArray(),
        (note) => note.wordId!,
      );
      for (const [id, notes] of wordNotes) {
        const word = words.get(id)!;
        const isImported = (note: Note) =>
          readingCardIdentity(note, word.lemma).importedGenders !== undefined;
        // An imported verb's second card belongs to the import as well.
        const hasImport = notes.some(isImported);
        for (const note of notes)
          if (
            isImported(note) ||
            (hasImport && note.verbClass && !note.encounter)
          )
            noteWords.set(note.id, word);
      }
      const imports = new Map<string, Card[]>();
      for (const card of await db.cards
        .where("noteId")
        .anyOf([...noteWords.keys()])
        .toArray()) {
        const key = headword(noteWords.get(card.noteId)!);
        const group = imports.get(key) ?? [];
        group.push(card);
        imports.set(key, group);
      }
      let merged = false;
      for (const { card, note, word } of sources)
        await updateFrequencyVariants(word, card, note);
      const expanded = await db.cards.where("deckId").anyOf(deckIds).toArray();
      const expandedNotes = await db.notes.bulkGet(
        expanded.map((card) => card.noteId),
      );
      for (const [index, card] of expanded.entries()) {
        const note = expandedNotes[index];
        const word = words.get(note?.wordId ?? "");
        if (!note || !word || !isGeneratedFrequencyCard(card, note, word))
          continue;
        const source = { card, note, word };
        const matches: SavedCard[] = [];
        for (const candidate of imports.get(headword(word)) ?? []) {
          if (candidate.id === card.id) continue;
          const target = {
            card: (await db.cards.get(candidate.id))!,
            note: (await db.notes.get(candidate.noteId))!,
            word: (await db.vocabulary.get(
              noteWords.get(candidate.noteId)!.id,
            ))!,
          };
          if (equivalent(source, target)) matches.push(target);
        }
        if (matches.length === 1 && (await merge(source, matches[0]!)))
          merged = true;
      }
      if (merged) {
        await invalidateRwkv();
        await db.srsMeta.update("main", {
          undo: undefined,
          reschedule: undefined,
        });
      }
    }
    if (once) await db.syncMeta.put({ id: upgradeId });
  });
}

/**
 * Splits strong and weak verbs saved on one card by earlier versions. With
 * automatic sync this runs after a sync, so a second device receives the
 * split cards instead of making its own and asking which copy to keep.
 */
export async function splitSavedVerbs() {
  if (await db.syncMeta.get(verbUpgradeId)) return false;
  await srsWrite(() =>
    db.transaction(
      "rw",
      [db.vocabulary, db.notes, db.noteTypes, db.cards, db.syncMeta],
      async () => {
        const words = await db.vocabulary
          .where("language")
          .equals("de")
          .filter(({ meanings }) => verbClasses("de", meanings).length > 0)
          .toArray();
        for (const word of words)
          for (const note of await db.notes
            .where("wordId")
            .equals(word.id)
            .toArray()) {
            const card = await db.cards.where("noteId").equals(note.id).first();
            if (card) await splitVerbCard(word, card, note);
          }
        await db.syncMeta.put({ id: verbUpgradeId });
      },
    ),
  );
  return true;
}

export async function runFrequencyUpgrade() {
  if (!(await db.syncMeta.get(upgradeId)))
    await srsWrite(() => repairFrequencyCards(true));
}
