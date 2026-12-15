import { ankiDictionarySnapshot } from "@/anki/conversion";
import type { AnkiImportOptions } from "@/anki/model";
import { readerNoteType } from "@/cards/defaults";
import type {
  AnkiReview,
  Card,
  CardAsset,
  Note,
  NoteType,
} from "@/cards/model";
import { withCardStyles } from "@/cards/styles";
import { db } from "@/platform/database/db";
import type { HistoricalAnswer } from "@/srs/import-history";
import type { Vocabulary } from "@/vocabulary/model";

const base = readerNoteType();
const exampleFields = [
  base.bindings.sentence!,
  base.bindings.sentenceFurigana!,
  base.bindings.translation!,
  base.bindings.sentenceAudio!,
  base.bindings.image!,
];
const examples = base.fields.findIndex(({ name }) => name === "Examples");

function mergeFields(group: Note[], types: Map<string, NoteType>) {
  const first = group[0]!;
  if (group.length === 1)
    return { noteType: types.get(first.noteTypeId)!, fields: first.fields };

  const extras = new Map<string, Set<string>>();
  for (const note of group) {
    const type = types.get(note.noteTypeId)!;
    for (let index = base.fields.length; index < type.fields.length; index++) {
      const field = type.fields[index]!;
      const name = field.label ?? field.name;
      const values = extras.get(name) ?? new Set<string>();
      if (note.fields[index]) values.add(note.fields[index]!);
      extras.set(name, values);
    }
  }
  const extra = [...extras].map(([name, values]) => ({
    name,
    value: [...values].join("<hr>"),
  }));
  const noteType = extra.length ? readerNoteType(extra) : base;
  const fields = [
    ...first.fields.slice(0, base.fields.length),
    ...extra.map((field) => field.value),
  ];
  // Keep a sentence with its own translation, reading, recording and image.
  const primary =
    group.find(({ fields }) => fields[base.bindings.sentence!]) ??
    group.find(({ fields }) => exampleFields.some((index) => fields[index]));
  if (primary) {
    for (const index of exampleFields) fields[index] = primary.fields[index]!;
    const contexts = new Set(
      group.map(({ fields }) =>
        exampleFields
          .map((index) => fields[index])
          .filter(Boolean)
          .join("<br>"),
      ),
    );
    contexts.delete("");
    if (contexts.size > 1)
      fields[examples] = [...contexts]
        .map((context) => `<section>${context}</section>`)
        .join("<hr>");
  }
  const audio = base.bindings.wordAudio!;
  fields[audio] =
    group.find(({ fields }) => fields[audio])?.fields[audio] ?? "";
  return { noteType, fields };
}

export async function mergeConverted(
  notes: Note[],
  cards: Card[],
  types: Map<string, NoteType>,
  words: Map<string, Vocabulary>,
  events: HistoricalAnswer[],
  reviews: AnkiReview[],
  options: AnkiImportOptions,
  snapshotAssets: CardAsset[],
) {
  const groups = Map.groupBy(notes, (note) => note.wordId!);
  const cardsByNote = Map.groupBy(cards, (card) => card.noteId);
  const stylesByType = new Map<string, Map<string, string>>();
  const mergedNotes: Note[] = [],
    mergedCards: Card[] = [];
  const cardTargets = new Map<string, string>();
  let skipped = 0;
  for (const [id, group] of groups) {
    const previous = await db.notes.get(id);
    if (previous && options.duplicates === "keep") {
      skipped += group.length;
      continue;
    }
    const { noteType, fields } = mergeFields(group, types);
    const originalNotes = group.map((note) => note.source!);
    const sourceGuids = [
      ...new Set(originalNotes.map((note) => String(note.guid ?? note.id))),
    ];
    const previousGuids = Array.isArray(previous?.source?.importedNotes)
      ? previous.source.importedNotes.filter(
          (value): value is string => typeof value === "string",
        )
      : [];
    const note = {
      ...group[0]!,
      id,
      noteTypeId: noteType.id,
      fields,
      hint:
        [...new Set(group.flatMap((note) => note.hint || []))].join("\n") ||
        previous?.hint,
      reviewAnswer:
        previous?.reviewAnswer ??
        group.find((note) => note.reviewAnswer)?.reviewAnswer,
      verbClass: previous?.verbClass,
      importedGenders: [
        ...new Set(group.flatMap((note) => note.importedGenders ?? [])),
      ],
      importedPartsOfSpeech: [
        ...new Set(group.flatMap((note) => note.importedPartsOfSpeech ?? [])),
      ],
      tags: [...new Set(group.flatMap((note) => note.tags))],
      sourceId: undefined,
      created: previous?.created ?? group[0]!.created,
      version: (previous?.version ?? -1) + 1,
      source: {
        importedNotes: [...new Set([...previousGuids, ...sourceGuids])],
      },
    };
    const snapshot = await ankiDictionarySnapshot(
      words.get(id)!,
      note.mediaNamespace,
      note.importedPartsOfSpeech,
      note.importedGenders,
    );
    note.fields[noteType.bindings.definitions!] = snapshot.html;
    snapshotAssets.push(...snapshot.assets);
    const groupCards = group.flatMap((note) => cardsByNote.get(note.id)!);
    const first = groupCards[0]!;
    const previousCard = await db.cards.get(id);
    const card: Card = {
      ...first,
      id,
      noteId: id,
      templateOrdinal: 0,
      schedule: previousCard?.schedule ?? first.schedule,
      suspended: groupCards.every((card) => card.suspended),
      leech: groupCards.some((card) => card.leech),
      retentionOverride: previousCard?.retentionOverride ?? null,
      srsVersion: previousCard?.srsVersion ?? 0,
      created: previousCard?.created ?? first.created,
      version: (previousCard?.version ?? -1) + 1,
      sourceId: undefined,
      // The original Anki rows are not kept: nothing reads them back.
      source: undefined,
    };
    for (const source of groupCards) cardTargets.set(source.id, id);
    const styles = stylesByType.get(noteType.id) ?? new Map<string, string>();
    for (const [key, value] of snapshot.styles) styles.set(key, value);
    stylesByType.set(noteType.id, styles);
    types.set(noteType.id, noteType);
    mergedNotes.push(note);
    mergedCards.push(card);
  }
  for (const [id, styles] of stylesByType) {
    const type = types.get(id)!;
    types.set(id, { ...type, css: withCardStyles(type.css, styles) });
  }
  const retainedEvents = events.filter((event) =>
    cardTargets.has(event.cardId),
  );
  retainedEvents.forEach((event) => {
    event.cardId = cardTargets.get(event.cardId)!;
  });
  const retainedReviews = reviews.filter((review) =>
    cardTargets.has(review.cardId),
  );
  retainedReviews.forEach((review) => {
    review.cardId = cardTargets.get(review.cardId)!;
  });
  notes.length = cards.length = events.length = reviews.length = 0;
  for (const note of mergedNotes) notes.push(note);
  for (const card of mergedCards) cards.push(card);
  for (const event of retainedEvents) events.push(event);
  for (const review of retainedReviews) reviews.push(review);
  return skipped;
}
