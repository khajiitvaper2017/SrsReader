import { splitVerbCard } from "@/srs/frequency-cards";
import { fieldMediaNames, mediaType } from "@/anki/media";
import { deckTree } from "@/srs/deck-tree";
import { matchesNoteType, mergeNoteType, retainedFields } from "@/anki/merge";
import { recalculateLapses } from "@/srs/lapses";
import Dexie, { type Table } from "dexie";
import { PackageReader, incompatibleNoteTypeIds } from "@/anki/read";
import {
  importOptionsSchema,
  type AnkiModel,
  type AnkiRevlog,
  type AnkiImportOptions,
  type AnkiCollection,
} from "@/anki/model";
import {
  assetId,
  type AnkiReview,
  type Card,
  type CardAsset,
  type FieldBindings,
  type Note,
  type NoteType,
} from "@/cards/model";
import { mergeConverted } from "@/anki/merge-converted";
import { db } from "@/platform/database/db";
import { srsWrite } from "@/platform/locks";
import { discardStagedAnkiMedia, stagedAnkiMediaId } from "@/sync/tracking";
import { getSettings, saveSettings } from "@/settings/store";
import { t } from "@/shared/i18n/i18n";
import type { ImportProgress } from "@/shared/download";
import {
  replayHistoricalAnswers,
  type HistoricalAnswer,
} from "@/srs/import-history";
import { emptySchedule } from "@/srs/model";
import { downloadModel, loadModel } from "@/srs/engines/rwkv/assets";
import type { Vocabulary } from "@/vocabulary/model";
import {
  ankiPartOfSpeech,
  ankiReviewAnswer,
  ankiWord,
  convertedAnkiNote,
} from "@/anki/conversion";
import { cardStyles, withCardStyles } from "@/cards/styles";

const batchSize = 100;

// Read fresh values under the write lock. Keep the previous rows only for
// this batch, since notes can include large dictionary snapshots.
async function existingRows<T extends { id: string }>(
  table: Table<T, string>,
  incoming: T[],
  visit: (saved: T, next: T) => void,
) {
  for (let start = 0; start < incoming.length; start += batchSize) {
    const keys = incoming.slice(start, start + batchSize).map((row) => row.id);
    const saved = await table.bulkGet(keys);
    saved.forEach((row, i) => {
      if (row) visit(row, incoming[start + i]!);
    });
  }
}

async function typeId(model: AnkiModel) {
  const bytes = new TextEncoder().encode(
    JSON.stringify([
      model.flds.map((field) => field.name),
      model.tmpls.map((template) => template.name),
      model.type,
      model.css,
      model.tmpls.map((template) => [template.qfmt, template.afmt]),
    ]),
  );
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return `anki:type:${model.id}:${Array.from(hash.subarray(0, 8), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function normalizedHistory(
  reviews: AnkiRevlog[],
  cardId: string,
  language: string,
  sourceId: string,
) {
  const sorted = [...reviews].sort((a, b) => Number(a.id) - Number(b.id));
  const reset = sorted.findLastIndex(
    (review) => review.type === 4 && review.factor === 0,
  );
  const events: HistoricalAnswer[] = sorted
    .slice(reset + 1)
    .filter(
      (review) =>
        review.ease >= 1 &&
        review.ease <= 4 &&
        review.type <= 3 &&
        !(review.type === 3 && review.factor === 0),
    )
    .map((review) => ({
      id: `${sourceId}:review:${review.id}`,
      cardId,
      language,
      time: Number(review.id),
      rating: review.ease as 1 | 2 | 3 | 4,
      durationMs: Math.max(0, review.time),
    }));
  const raw: AnkiReview[] = sorted.map((review) => ({
    id: `${sourceId}:review:${review.id}`,
    cardId,
    sourceId: review.id,
    data: { ...review },
  }));
  return { events, raw };
}

async function applyImportedDeckSettings(
  source: AnkiCollection,
  options: AnkiImportOptions,
) {
  if (!options.importReviewSettings || !source.deckPresets.size) return;
  const selected = new Set(options.deckIds);
  const paths = new Set<string>();
  for (const deck of source.decks) {
    if (selected.size && !selected.has(deck.id)) continue;
    const parts = deck.name.split("::");
    for (let length = 1; length <= parts.length; length++)
      paths.add(parts.slice(0, length).join("::"));
  }
  const saved = await db.decks
    .where("language")
    .equals(options.language)
    .toArray();
  const nodes = deckTree(saved);
  const byPath = new Map(nodes.map((deck) => [deck.name, deck.id]));
  const savedIds = new Set(saved.map((deck) => deck.id));
  for (const deck of source.decks) {
    const preset = source.deckPresets.get(deck.id);
    if (!preset || !paths.has(deck.name)) continue;
    const sourceId = `anki:deck:${options.language}:${deck.id}`;
    const id = savedIds.has(sourceId) ? sourceId : byPath.get(deck.name);
    if (id && savedIds.has(id))
      await db.decks.update(id, { reviewSettings: preset.settings });
  }
}

export async function importPackage(
  file: Blob,
  rawOptions: AnkiImportOptions,
  report: (progress: ImportProgress) => void = () => {},
) {
  const options = importOptionsSchema.parse(rawOptions);
  const reader = new PackageReader(file);
  const namespace = `anki:${crypto.randomUUID()}`;
  try {
    report({ phase: t("anki_reading"), done: 0, total: 0 });
    const source = await reader.open((done, total) =>
      report({ phase: t("anki_reading"), done, total }),
    );
    const settings = {
      ...(await getSettings()),
      studyLanguage: options.language,
    };
    const selected = new Set(options.deckIds);
    const sourceCards = source.cards.filter((card) => {
      const id = card.odid !== "0" ? card.odid : card.did;
      return !selected.size || selected.has(id);
    });
    const noteIds = new Set(sourceCards.map((card) => card.nid));
    const sourceNotes = source.notes.filter((note) => noteIds.has(note.id));
    const activeTypes = new Set(
      await db.notes.orderBy("noteTypeId").uniqueKeys(),
    );
    const existingTypes = (await db.noteTypes.toArray()).filter((type) =>
      activeTypes.has(type.id),
    );
    const usedModels = new Set(sourceNotes.map((note) => note.mid));
    const models = new Map(
      source.models
        .filter((model) => usedModels.has(model.id))
        .map((model) => {
          const previous = existingTypes
            .filter((type) => matchesNoteType(model, type))
            .sort(
              (a, b) =>
                b.fields.length +
                b.templates.length -
                (a.fields.length + a.templates.length),
            )[0];
          const merged =
            options.mode === "preserve" && options.mergeNoteTypes && previous
              ? mergeNoteType(model, previous)
              : {
                  model,
                  fieldMap: model.flds.map((_, index) => index),
                  templateMap: model.tmpls.map((_, index) => index),
                };
          return [model.id, { ...merged, id: typeId(merged.model) }] as const;
        }),
    );
    if (options.mode === "preserve" && !options.mergeNoteTypes) {
      const incompatible = await incompatibleNoteTypeIds(
        source.models.filter((model) => usedModels.has(model.id)),
      );
      if (incompatible.length)
        throw new Error(
          t("anki_incompatible_note_types", {
            names: source.models
              .filter((model) => incompatible.includes(model.id))
              .map((model) => model.name)
              .join(", "),
          }),
        );
    }
    const sourceDecks = new Map(source.decks.map((deck) => [deck.id, deck]));
    const sourceHistories = Map.groupBy(source.reviews, (review) => review.cid);
    const types = new Map<string, NoteType>();
    const notes: Note[] = [];
    const cards: Card[] = [];
    const words = new Map<string, Vocabulary>();
    const events: HistoricalAnswer[] = [];
    const reviews: AnkiReview[] = [];
    const snapshotAssets: CardAsset[] = [];
    const omittedMedia = new Set<string>();
    let skipped = 0;
    const now = Date.now();
    const previousTypes = new Map(existingTypes.map((type) => [type.id, type]));
    const notesPhase = t("anki_import_notes");
    const byNote = Map.groupBy(sourceCards, (card) => card.nid);
    for (const [index, original] of sourceNotes.entries()) {
      const plan = models.get(original.mid)!;
      const model = plan.model;
      const incomingBindings = options.bindings[model.id] ?? {};
      const omitted = new Set(options.omitFields[model.id]);
      for (const index of omitted)
        if (plan.fieldMap[index] === undefined)
          throw new Error(t("anki_invalid_mapping"));
      for (const value of Object.values(incomingBindings))
        if (
          value !== undefined &&
          (plan.fieldMap[value] === undefined || omitted.has(value))
        )
          throw new Error(t("anki_invalid_mapping"));
      const bindings: FieldBindings = Object.fromEntries(
        Object.entries(incomingBindings).map(([role, index]) => [
          role,
          index === undefined ? undefined : plan.fieldMap[index],
        ]),
      );
      if (options.mode === "convert" && bindings.word === undefined)
        throw new Error(t("anki_word_field_required", { name: model.name }));
      const id = `anki:note:${original.guid || `${source.created}:${original.id}`}`;
      const previous = await db.notes.get(id);
      if (
        previous &&
        options.duplicates === "keep" &&
        options.mode === "preserve"
      ) {
        skipped++;
        continue;
      }
      const previousType = previous && previousTypes.get(previous.noteTypeId);
      if (
        options.mode === "preserve" &&
        previousType &&
        !matchesNoteType(model, previousType)
      )
        throw new Error(t("anki_unrelated_note_type", { name: model.name }));
      const values =
        previousType && options.mode === "preserve" && options.mergeNoteTypes
          ? retainedFields(previousType, previous!.fields, model)
          : model.flds.map(() => "");
      const incomingValues = original.flds.split("\x1f");
      if (incomingValues.length !== plan.fieldMap.length)
        throw new Error(t("anki_invalid_package"));
      incomingValues.forEach((value, index) => {
        if (omitted.has(index)) {
          for (const name of fieldMediaNames(value)) omittedMedia.add(name);
          values[plan.fieldMap[index]!] = "";
        } else values[plan.fieldMap[index]!] = value;
      });
      const converted = options.mode === "convert";
      const imported = await ankiWord(values, bindings, settings, converted);
      const word = imported?.word;
      if (word) {
        if (converted) word.updated = now;
        words.set(word.id, word);
      }
      let note: Note;
      let noteType: NoteType;
      if (converted) {
        if (!word)
          throw new Error(t("anki_word_field_empty", { name: model.name }));
        const prepared = convertedAnkiNote(
          word,
          model.flds,
          values,
          bindings,
          namespace,
          omitted,
        );
        note = prepared.note;
        noteType = prepared.noteType;
      } else {
        noteType = {
          id: await plan.id,
          name: model.name,
          kind: model.type === 1 ? "cloze" : "standard",
          fields: model.flds.map((field) => ({ name: field.name })),
          templates: model.tmpls.map((template) => ({
            name: template.name,
            front: template.qfmt,
            back: template.afmt,
          })),
          css: model.css,
          bindings,
          created: Number(model.id) || now,
          sourceId: model.id,
          source: model,
        };
        note = {
          id,
          noteTypeId: noteType.id,
          language: options.language,
          fields: values,
          hint: previous?.hint,
          reviewAnswer:
            previous?.reviewAnswer ?? ankiReviewAnswer(values, bindings),
          tags: [],
          importedPartsOfSpeech: ankiPartOfSpeech(values, bindings),
          mediaNamespace: namespace,
          created: now,
          updated: now,
          version: 0,
        };
      }
      const { flds: _fieldText, ...noteMetadata } = original;
      note = {
        ...note,
        id,
        noteTypeId: noteType.id,
        language: options.language,
        tags: original.tags.split(/\s+/).filter(Boolean),
        ...(word ? { wordId: word.id } : {}),
        importedGenders: imported?.gender ? [imported.gender] : undefined,
        mediaNamespace: namespace,
        created: previous?.created ?? (Number(original.id) || now),
        updated: now,
        version: (previous?.version ?? -1) + 1,
        sourceId: original.id,
        source: { ...noteMetadata, collectionCreated: source.created },
      };
      types.set(noteType.id, noteType);
      notes.push(note);
      for (const originalCard of byNote.get(original.id) ?? []) {
        // Conversion merges these cards and their histories by word below.
        const ordinal =
          options.mode === "preserve" && model.type !== 1
            ? plan.templateMap[originalCard.ord]!
            : originalCard.ord;
        if (ordinal === undefined) throw new Error(t("anki_invalid_package"));
        const cardId = `anki:card:${original.guid || original.id}:${ordinal}`;
        const previousCard = await db.cards.get(cardId);
        const sourceId = `anki:${original.guid || original.id}:${ordinal}`;
        const history = normalizedHistory(
          sourceHistories.get(originalCard.id) ?? [],
          cardId,
          options.language,
          sourceId,
        );
        const did =
          originalCard.odid !== "0" ? originalCard.odid : originalCard.did;
        cards.push({
          id: cardId,
          noteId: id,
          templateOrdinal: options.mode === "convert" ? 0 : ordinal,
          deckId:
            previousCard?.language === options.language
              ? previousCard.deckId
              : `anki:deck:${options.language}:${did}`,
          language: options.language,
          schedule: previousCard?.schedule ?? emptySchedule(now),
          suspended: previousCard?.suspended ?? originalCard.queue === -1,
          leech:
            previousCard?.leech ?? original.tags.split(/\s+/).includes("leech"),
          retentionOverride: previousCard?.retentionOverride ?? null,
          srsVersion: previousCard?.srsVersion ?? 0,
          version: (previousCard?.version ?? -1) + 1,
          created: previousCard?.created ?? (Number(originalCard.id) || now),
          updated: now,
          sourceId: originalCard.id,
          source: {
            ...originalCard,
            flags: previousCard?.source?.flags ?? originalCard.flags,
            deck: sourceDecks.get(did),
            collectionCreated: source.created,
          },
        });
        events.push(...history.events);
        reviews.push(...history.raw);
      }
      report({
        phase: notesPhase,
        done: index + 1,
        total: sourceNotes.length,
      });
    }
    if (options.mode === "convert")
      skipped += await mergeConverted(
        notes,
        cards,
        types,
        words,
        events,
        reviews,
        options,
        snapshotAssets,
      );
    if (!notes.length) {
      if (options.importReviewSettings)
        await srsWrite(() =>
          db.transaction("rw", db.decks, () =>
            applyImportedDeckSettings(source, options),
          ),
        );
      return { notes: 0, cards: 0, skipped };
    }
    const usedTypes = new Set(notes.map((note) => note.noteTypeId));
    const usedWords = new Set(notes.map((note) => note.wordId));
    const retainedTypes = [...types.values()].filter((type) =>
      usedTypes.has(type.id),
    );
    if (omittedMedia.size) {
      const templates = retainedTypes.flatMap((type) => [
        type.css,
        ...type.templates.flatMap(({ front, back }) => [front, back]),
      ]);
      if (
        options.mode === "preserve" &&
        (templates.some((template) => /<script\b/i.test(template)) ||
          reader.media.some(({ name }) => /\.(?:js|css)$/i.test(name)))
      ) {
        // Original templates can load assets by name from a script or stylesheet.
        omittedMedia.clear();
      } else {
        for (const text of templates)
          for (const name of fieldMediaNames(text)) omittedMedia.delete(name);
        for (const note of notes)
          for (const field of note.fields)
            for (const name of fieldMediaNames(field))
              omittedMedia.delete(name);
      }
    }
    const mediaToImport = reader.media.filter(
      ({ name }) => !omittedMedia.has(name),
    );
    const mediaReferences = new Set<string>();
    const retainReferences = (text: string) => {
      for (const name of fieldMediaNames(text)) mediaReferences.add(name);
    };
    for (const type of retainedTypes) {
      retainReferences(type.css);
      for (const { front, back } of type.templates) {
        retainReferences(front);
        retainReferences(back);
      }
    }
    for (const note of notes)
      for (const field of note.fields) retainReferences(field);
    await srsWrite(async () => {
      await discardStagedAnkiMedia();
      await db.importFiles.where("id").startsWith("anki:").delete();
      const { algorithm, rwkvSize } = await getSettings();
      const model =
        algorithm === "rwkv"
          ? (await downloadModel(rwkvSize), await loadModel(rwkvSize))
          : undefined;
      const oldNamespaces = new Set<string>();
      await existingRows(db.notes, notes, (note) => {
        if (note.mediaNamespace !== namespace)
          oldNamespaces.add(note.mediaNamespace);
      });
      await existingRows(db.cards, cards, (card) => {
        if (card.preferredAudio && "recording" in card.preferredAudio)
          mediaReferences.add(card.preferredAudio.recording);
      });
      const stageMedia = async () => {
        await db.syncMeta.put({ id: stagedAnkiMediaId, namespace });
        let batch: CardAsset[] = [];
        let batchBytes = 0;
        const flush = async () => {
          if (!batch.length) return;
          // Each batch must commit before the next one opens more blob files.
          await db.cardAssets.bulkPut(batch);
          batch = [];
          batchBytes = 0;
        };
        const store = async (asset: CardAsset) => {
          batch.push(asset);
          batchBytes += asset.blob.size;
          if (batchBytes >= 16 * 1024 * 1024 || batch.length >= batchSize)
            await flush();
        };
        const phase = t("anki_import_media");
        for (const [index, media] of mediaToImport.entries()) {
          const bytes = await reader.bytes(media.entry, reader.compressed);
          if (media.size !== undefined && media.size !== bytes.byteLength)
            throw new Error(t("anki_invalid_package"));
          const mime = mediaType(media.name);
          await store({
            id: assetId(namespace, media.name),
            namespace,
            name: media.name,
            mime,
            blob: new Blob([bytes.slice().buffer], { type: mime }),
          });
          report({
            phase,
            done: index + 1,
            total: mediaToImport.length,
          });
        }
        for (const asset of snapshotAssets) await store(asset);
        const preserve = options.mode === "preserve";
        const names = new Set([
          ...mediaToImport.map((media) => media.name),
          ...snapshotAssets
            .filter((asset) => asset.namespace === namespace)
            .map((asset) => asset.name),
        ]);
        const related =
          preserve && options.mergeNoteTypes
            ? await db.notes
                .where("noteTypeId")
                .anyOf(
                  existingTypes
                    .filter((type) =>
                      [...models.values()].some(({ model }) =>
                        matchesNoteType(model, type),
                      ),
                    )
                    .map((type) => type.id),
                )
                .toArray()
            : [];
        const assetNamespaces = new Set([
          ...oldNamespaces,
          ...related.map((note) => note.mediaNamespace),
        ]);
        for (const oldNamespace of assetNamespaces) {
          const keys = await db.cardAssets
            .where("[namespace+name]")
            .between([oldNamespace, Dexie.minKey], [oldNamespace, Dexie.maxKey])
            .keys();
          for (const key of keys) {
            if (!Array.isArray(key) || typeof key[1] !== "string") continue;
            const name = key[1];
            if (
              names.has(name) ||
              omittedMedia.has(name) ||
              (!preserve && !mediaReferences.has(name))
            )
              continue;
            const asset = await db.cardAssets.get(assetId(oldNamespace, name));
            if (!asset) throw new Error(t("anki_invalid_package"));
            await store({
              ...asset,
              id: assetId(namespace, name),
              namespace,
            });
            names.add(name);
          }
        }
        await flush();
      };
      await stageMedia().catch(async (error: unknown) => {
        await discardStagedAnkiMedia();
        throw error;
      });
      const publication = db.transaction(
        "rw",
        db.tables.filter(
          (table) => !["importTasks", "importFiles"].includes(table.name),
        ),
        () =>
          Dexie.waitFor(
            (async () => {
              const storedTypes = await db.noteTypes.bulkGet(
                retainedTypes.map((type) => type.id),
              );
              await db.noteTypes.bulkPut(
                retainedTypes.map((type, index) => ({
                  ...type,
                  // Keep the style sections earlier cards stored.
                  css: withCardStyles(
                    type.css,
                    cardStyles(storedTypes[index]?.css ?? ""),
                    cardStyles(type.css),
                  ),
                })),
              );
              const vocabulary = [...words.values()].filter((word) =>
                usedWords.has(word.id),
              );
              await existingRows(db.vocabulary, vocabulary, (current, word) => {
                Object.assign(word, current, { meanings: word.meanings });
              });
              if (options.mode === "convert")
                for (const word of vocabulary)
                  if (!word.readingCardId) word.readingCardId = word.id;
              if (vocabulary.length) await db.vocabulary.bulkPut(vocabulary);
              await db.notes.bulkPut(notes);
              await existingRows(db.cards, cards, (current, card) => {
                card.version = current.version + 1;
                card.srsVersion = current.srsVersion;
                card.schedule = current.schedule;
                card.retentionOverride = current.retentionOverride;
                card.suspended = current.suspended;
                card.buriedUntil = current.buriedUntil;
                card.minedAt = current.minedAt;
                card.leech = current.leech;
                card.preferredAudio = current.preferredAudio;
                if (current.language === card.language)
                  card.deckId = current.deckId;
                if (card.source && current.source?.flags !== undefined)
                  card.source.flags = current.source.flags;
              });
              const language = options.language;
              const prefix = `anki:deck:${language}:`;
              const deckIds = new Set(
                cards.flatMap((card) =>
                  card.deckId?.startsWith(prefix) ? [card.deckId] : [],
                ),
              );
              const savedDecks = await db.decks
                .where("language")
                .equals(language)
                .toArray();
              const savedIds = new Set(savedDecks.map((deck) => deck.id));
              const savedNodes = deckTree(savedDecks);
              const byId = new Map(savedNodes.map((node) => [node.id, node]));
              const byName = new Map(
                savedNodes.map((node) => [node.name, node]),
              );
              const bySourceName = new Map(
                source.decks.map((deck) => [deck.name, deck]),
              );
              const targets = new Map<string, { id: string; name: string }>();
              const incoming = [...deckIds].map((id) => ({
                id,
                name:
                  sourceDecks.get(id.slice(prefix.length))?.name ??
                  byId.get(id)?.name ??
                  "Default",
                language,
                created: now,
              }));
              for (const node of deckTree(incoming)) {
                const sourceDeck = bySourceName.get(node.name);
                const sourceId = node.id.startsWith(prefix)
                  ? node.id
                  : sourceDeck && prefix + sourceDeck.id;
                const parent = node.parentId && targets.get(node.parentId);
                const path = parent
                  ? `${parent.name}::${node.label}`
                  : node.label;
                const existing =
                  (sourceId && byId.get(sourceId)) || byName.get(path);
                const id = existing?.id ?? sourceId ?? crypto.randomUUID();
                const name = existing?.name ?? path;
                if (!savedIds.has(id)) {
                  await db.decks.put({
                    id,
                    language,
                    name: existing?.label ?? node.label,
                    parentId: existing
                      ? existing.parentId
                      : parent
                        ? parent.id
                        : null,
                    legacyPath: existing?.legacyPath,
                    created: now,
                  });
                  savedIds.add(id);
                }
                targets.set(node.id, { id, name });
              }
              await applyImportedDeckSettings(source, options);
              for (const card of cards) {
                const target = card.deckId && targets.get(card.deckId);
                if (target) card.deckId = target.id;
              }
              await db.cards.bulkPut(cards);
              if (options.mode === "convert") {
                const byNote = new Map(notes.map((note) => [note.id, note]));
                for (const card of cards) {
                  const note = byNote.get(card.noteId)!;
                  await splitVerbCard(words.get(note.wordId!)!, card, note);
                }
              }
              if (reviews.length) await db.ankiReviews.bulkPut(reviews);
              const eligible = new Set(events.map((event) => event.id));
              for (const review of reviews) {
                if (
                  !eligible.has(review.id) &&
                  (await db.reviews.get(review.id))
                )
                  await db.reviews.update(review.id, { active: false });
              }
              const reportHistory = (done: number, total: number) =>
                Dexie.ignoreTransaction(() =>
                  report({ phase: t("anki_import_history"), done, total }),
                );
              const currentSettings = await getSettings();
              if (!currentSettings.studyLanguages.includes(options.language))
                await saveSettings({
                  ...currentSettings,
                  studyLanguages: [
                    ...currentSettings.studyLanguages,
                    options.language,
                  ],
                });
              reportHistory(0, events.length);
              const cardIds = cards.map((card) => card.id);
              const history = await replayHistoricalAnswers(
                events,
                cardIds,
                reportHistory,
                model,
              );
              await recalculateLapses(cardIds, history);
              reportHistory(events.length, events.length);
              for (const oldNamespace of oldNamespaces) {
                if (
                  await db.notes
                    .where("mediaNamespace")
                    .equals(oldNamespace)
                    .count()
                )
                  continue;
                const ids = await db.cardAssets
                  .where("namespace")
                  .equals(oldNamespace)
                  .primaryKeys();
                await db.cardAssets.bulkDelete(ids);
              }
              await db.syncMeta.delete(stagedAnkiMediaId);
            })(),
            2_147_483_647,
          ),
      );
      await publication.finally(discardStagedAnkiMedia);
    });
    return { notes: notes.length, cards: cards.length, skipped };
  } finally {
    await reader.close();
  }
}
