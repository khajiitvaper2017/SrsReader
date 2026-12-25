import { listFrequencyDictionaries } from "@/dictionaries/storage";
import type { LookupWord } from "@/dictionaries/model";
import { clearLookupCache, lookupMany } from "@/dictionaries/lookup";
import { analyzeWords } from "@/languages/morphology";
import { folded, normalize } from "@/languages/text";
import { db } from "@/platform/database/db";
import type { Settings } from "@/settings/model";
import { t } from "@/shared/i18n/i18n";
import { buildQueue } from "@/srs/queue-policy";
import { teachCompoundPartsFirst } from "@/srs/compound-parts";
import { dailyCounts } from "@/srs/workload";
import { queueEntries } from "@/srs/queue-entries";
import { deckQueueScope } from "@/srs/deck-queue";
import type { Vocabulary } from "@/vocabulary/model";
import { freshWord, freshWordFromSnapshot } from "@/vocabulary/service";
import { dictionaryRevisions, snapshot } from "@/vocabulary/snapshot";
import { studyGroups } from "@/srs/deck-words";
import {
  frequencyHeadwordRank,
  importedFrequencyCoverage,
  isFrequencyWord,
} from "@/srs/frequency-headword";
import {
  allReviewCards,
  deleteWords,
  languageWords,
  replaceMeanings,
  wordWriteTables,
} from "@/vocabulary/storage";
import { deleteCards, ensureReaderCard } from "@/cards/storage";
import { readingCardIdentity } from "@/cards/encounter-key";
import {
  frequencyRepairTables,
  repairFrequencyCards,
} from "@/srs/frequency-upgrade";
import {
  isGeneratedFrequencyCard,
  updateFrequencyVariants,
} from "@/srs/frequency-cards";
import { frequencyGenders, frequencyMeaning } from "@/srs/frequency-senses";
import Dexie from "dexie";
import {
  deckBranch,
  deckIdsInTree,
  deckTree,
  type DeckNode,
} from "@/srs/deck-tree";
import type { Deck } from "@/srs/deck-model";
import type { Request } from "@/srs/contracts";
import { dayStart, studyDay } from "@/srs/study-day";
import { emptySchedule } from "@/srs/model";
import type { Card } from "@/cards/model";
import type { DeckReviewSettings } from "@/srs/preferences";

async function keepParentDecks(
  decks: Deck[],
  nodes: DeckNode[],
  id: string | null,
) {
  const saved = new Set(decks.map((deck) => deck.id));
  const parents: Deck[] = [];
  while (id) {
    const node = nodes.find((deck) => deck.id === id)!;
    const { id: parent, label, parentId, language, legacyPath, created } = node;
    if (!saved.has(parent))
      parents.push({
        id: parent,
        name: label,
        parentId,
        language,
        legacyPath,
        created,
      });
    id = parentId;
  }
  if (parents.length) await db.decks.bulkPut(parents);
}

export async function studyOverview(settings: Settings) {
  const decks = await db.decks.toArray();
  return Promise.all(
    settings.studyLanguages.map(async (language) => {
      const preferences = { ...settings, studyLanguage: language };
      const now = Date.now();
      const [counts, entries] = await Promise.all([
        dailyCounts(preferences, now),
        queueEntries(language),
      ]);
      const preview =
        language === "de"
          ? Map.groupBy(entries, (word) => word.wordId)
          : undefined;
      const groups = studyGroups(
        entries,
        decks.filter((deck) => deck.language === language),
      );
      async function summary(deckId?: string) {
        const scope = deckQueueScope(preferences, groups, counts, now, deckId);
        let fresh = scope.newWords;
        // Count what the study page shows: compounds waiting for their
        // parts leave their slots to other new cards.
        if (preview && fresh.length)
          fresh = await teachCompoundPartsFirst(
            fresh,
            scope.newSlots,
            scope.settings,
            now,
            { preview },
          );
        const queue = buildQueue(
          scope.words,
          scope.counts,
          scope.settings,
          now,
          fresh,
          undefined,
          scope.withinDeckLimit,
        );
        return {
          fresh: queue.fresh,
          learning: queue.learning + queue.relearning,
          due: queue.reviews,
          total: scope.words.length + scope.deferredMined,
          wordCount: new Set(
            scope.entries.map((word) => word.wordId || word.noteId),
          ).size,
        };
      }
      return {
        language,
        ...(await summary()),
        mined: {
          ...(await summary("mined")),
          reviewSettings: preferences.minedReviewSettings[language],
        },
        decks: await Promise.all(
          groups.decks.map(async (deck) => ({
            id: deck.id,
            name: deck.name,
            label: deck.label,
            depth: deck.depth,
            parentId: deck.parentId,
            dictionaryId: deck.dictionaryId,
            reviewSettings: deck.reviewSettings,
            ...(await summary(deck.id)),
          })),
        ),
      };
    }),
  );
}

export async function manageStudyDeck(
  language: string,
  deckId: string,
  operation: "refresh" | "clear" | "clearNew" | "delete",
  dictionaryId?: string,
) {
  if (operation === "refresh")
    return refreshFrequencyDeck(language, deckId, dictionaryId);
  const mined = deckId === "mined";
  if (mined && operation === "delete")
    throw new Error(t("study_deck_not_found"));
  const decks = await db.decks.where("language").equals(language).toArray();
  const ids = mined ? [] : deckIdsInTree(decks, deckId);
  if (!mined && operation === "delete") {
    const nodes = deckTree(decks);
    await keepParentDecks(
      decks,
      nodes,
      nodes.find((deck) => deck.id === deckId)!.parentId,
    );
  }
  const cards = await db.cards
    .where("language")
    .equals(language)
    .filter(
      (card) =>
        (mined ? card.deckId === null : ids.includes(card.deckId!)) &&
        // A mastered word has no schedule, so it is kept too.
        (operation !== "clearNew" || card.schedule?.reps === 0),
    )
    .primaryKeys();
  await deleteCards(cards);
  if (!mined && operation === "delete") await db.decks.bulkDelete(ids);
}

export async function manageWords(
  {
    language,
    ids,
    deckId,
    operation,
    targetDeckId,
  }: Extract<Request, { action: "manageWords" }>,
  settings: Settings,
) {
  const decks = await db.decks.where("language").equals(language).toArray();
  const deckIds =
    deckId && deckId !== "mined" ? deckIdsInTree(decks, deckId) : [];
  const notes = await db.notes.where("wordId").anyOf(ids).toArray();
  const wordCards = await db.cards
    .where("noteId")
    .anyOf(notes.map((note) => note.id))
    .toArray();
  const cards = wordCards.filter(
    (card) =>
      !deckId ||
      (deckId === "mined"
        ? card.deckId === null
        : deckIds.includes(card.deckId!)),
  );
  if (operation === "delete") {
    await deleteCards(cards.map((card) => card.id));
    const noteIds = new Set(wordCards.map((card) => card.noteId));
    const withCards = new Set(
      notes.filter((note) => noteIds.has(note.id)).map((note) => note.wordId),
    );
    await deleteWords(ids.filter((id) => !withCards.has(id)));
    return;
  }
  const nodes = deckTree(decks);
  const target = nodes.find((deck) => deck.id === targetDeckId);
  // A frequency deck removes words that are not in its list.
  if (
    operation === "move" &&
    targetDeckId !== "mined" &&
    (!target || target.dictionaryId)
  )
    throw new Error(t("study_deck_not_found"));
  const now = Date.now();
  const buriedUntil = dayStart(
    studyDay(now, settings.rolloverHour) + 1,
    settings.rolloverHour,
  );
  await db.transaction(
    "rw",
    [db.cards, db.vocabulary, db.decks, db.srsMeta],
    async () => {
      if (operation === "move" && target)
        await keepParentDecks(decks, nodes, target.id);
      if (operation === "master" || operation === "unmaster")
        await db.vocabulary
          .where("id")
          .anyOf(ids)
          .modify((word) => {
            word.known = operation === "master";
            word.version++;
            word.updated = now;
          });
      await db.cards.bulkPut(
        cards.map((card) => ({
          ...card,
          ...(operation === "move"
            ? { deckId: target?.id ?? null }
            : operation === "bury"
              ? { buriedUntil }
              : operation === "suspend" || operation === "resume"
                ? { suspended: operation === "suspend" }
                : operation === "unmaster"
                  ? { schedule: card.schedule ?? emptySchedule() }
                  : {}),
          srsVersion: card.srsVersion + 1,
          version: card.version + 1,
          updated: now,
        })),
      );
      await db.srsMeta.update("main", { undo: undefined });
    },
  );
}

export async function saveStudyDeck(
  language: string,
  name: string,
  parentId: string | null,
  id?: string,
) {
  const decks = await db.decks.where("language").equals(language).toArray();
  const nodes = deckTree(decks);
  const current = id ? nodes.find((deck) => deck.id === id) : undefined;
  const parent = parentId
    ? nodes.find((deck) => deck.id === parentId)
    : undefined;
  if ((id && !current) || (parentId && !parent))
    throw new Error(t("study_deck_not_found"));
  if (
    current &&
    parent &&
    deckBranch(nodes, nodes.indexOf(current)).some(
      (deck) => deck.id === parent.id,
    )
  )
    throw new Error(t("study_deck_parent_invalid"));
  if (
    nodes.some(
      (node) =>
        node.id !== id && node.parentId === parentId && node.label === name,
    )
  )
    throw new Error(t("study_deck_name_exists"));
  await db.transaction("rw", db.decks, async () => {
    await keepParentDecks(decks, nodes, parentId);
    if (current && current.parentId !== parentId)
      await keepParentDecks(decks, nodes, current.parentId);
    await db.decks.put({
      ...decks.find((deck) => deck.id === id),
      id: current?.id ?? crypto.randomUUID(),
      created: current?.created ?? Date.now(),
      language,
      name,
      parentId,
      legacyPath: current?.legacyPath,
    });
  });
}

export async function saveDeckReviewSettings(
  language: string,
  id: string,
  reviewSettings: DeckReviewSettings | null,
) {
  await db.transaction("rw", db.decks, async () => {
    const decks = await db.decks.where("language").equals(language).toArray();
    const nodes = deckTree(decks);
    if (!nodes.some((deck) => deck.id === id))
      throw new Error(t("study_deck_not_found"));
    await keepParentDecks(decks, nodes, id);
    await db.decks.update(id, { reviewSettings: reviewSettings ?? undefined });
  });
}

export async function deckReviewSettingsForCards(
  cards: Pick<Card, "deckId">[],
) {
  const ids = [
    ...new Set(cards.flatMap((card) => (card.deckId ? [card.deckId] : []))),
  ];
  const decks = await db.decks.bulkGet(ids);
  return new Map(
    decks.flatMap((deck) =>
      deck?.reviewSettings ? [[deck.id, deck.reviewSettings] as const] : [],
    ),
  );
}

async function frequencyDeckWords(
  dictionaryId: string,
  limit: number,
  language?: string,
) {
  const dictionary = (await listFrequencyDictionaries()).find(
    (dictionary) => dictionary.id === dictionaryId,
  );
  if (!dictionary?.enabled || (language && dictionary.language !== language))
    throw new Error(t("frequency_deck_dictionary_missing"));
  const entries = new Map<string, { key: string; reading: string | null }>();
  await db.frequencies
    .where("[revisionId+rank]")
    .between(
      [dictionary.revisionId, Dexie.minKey],
      [dictionary.revisionId, Dexie.maxKey],
    )
    .until(() => entries.size >= limit)
    .each((row) => {
      if (!isFrequencyWord(row.key)) return;
      const key = JSON.stringify([row.key, row.reading]);
      if (!entries.has(key)) entries.set(key, row);
    });
  const selected = [...entries.values()];
  const words = new Map<string, LookupWord>();
  for (let offset = 0; offset < selected.length; offset += 100) {
    const batch = selected.slice(offset, offset + 100);
    const terms = batch.map((entry) => entry.key);
    const [results, analyses] = await Promise.all([
      lookupMany(terms, dictionary.language),
      analyzeWords(terms, dictionary.language),
    ]);
    for (const entry of batch) {
      const key = folded(entry.key, dictionary.language);
      const candidates = results.get(normalize(entry.key))?.words ?? [];
      if (
        folded(analyses.get(entry.key) ?? entry.key, dictionary.language) !==
          key ||
        candidates.some(
          (word) =>
            word.forms.length > 0 &&
            folded(word.lemma, dictionary.language) !== key,
        )
      )
        continue;
      let result: LookupWord | undefined;
      for (const word of candidates) {
        const meanings = word.meanings.filter((meaning) =>
          frequencyMeaning(meaning),
        );
        if (
          !meanings.some((meaning) => meaning.tags !== "ipa") ||
          (entry.reading !== null && word.reading !== entry.reading)
        )
          continue;
        const rank = frequencyHeadwordRank(
          entry.key,
          word.lemma,
          dictionary.language,
        );
        if (rank === undefined) continue;
        const lexical = { ...word, meanings };
        result ??= lexical;
        if (rank === 0) {
          result = lexical;
          break;
        }
      }
      if (result) words.set(result.id, result);
    }
  }
  return { dictionary, words: [...words.values()] };
}

export async function createFrequencyDeck(
  dictionaryId: string,
  limit: number,
  name: string,
) {
  const { dictionary, words } = await frequencyDeckWords(dictionaryId, limit);
  if (
    deckTree(
      await db.decks.where("language").equals(dictionary.language).toArray(),
    ).some((deck) => deck.name === name)
  )
    throw new Error(t("study_deck_name_exists"));
  const existing = await languageWords(dictionary.language);
  const savedIds = new Set(existing.map((word) => word.id));
  const coveredByImport = importedFrequencyCoverage(
    existing.filter((word) =>
      word.linkedCards.some((card) => card.importedGenders !== undefined),
    ),
  );
  const vocabulary: Vocabulary[] = [];
  const revisions = await dictionaryRevisions();
  for (const word of words) {
    if (
      !savedIds.has(word.id) &&
      (!coveredByImport(word) ||
        frequencyGenders(word.language, word.meanings).length > 1)
    ) {
      const saved = freshWordFromSnapshot(await snapshot(word, revisions));
      saved.mined = false;
      vocabulary.push(saved);
    }
  }
  if (!vocabulary.length) throw new Error(t("frequency_deck_no_new_words"));
  const deck = {
    id: crypto.randomUUID(),
    language: dictionary.language,
    name,
    parentId: null,
    dictionaryId,
    limit,
    created: Date.now(),
  };
  const reconcile = vocabulary.some(coveredByImport);
  const tables = [
    ...new Set([
      ...wordWriteTables(),
      db.decks,
      ...(reconcile ? frequencyRepairTables() : []),
    ]),
  ];
  await db.transaction("rw", tables, async () => {
    for (const word of vocabulary) {
      await db.vocabulary.put(word);
      const card = await ensureReaderCard(word);
      await db.cards.update(card.id, { deckId: deck.id });
      await updateFrequencyVariants(
        word,
        { ...card, deckId: deck.id },
        (await db.notes.get(card.noteId))!,
      );
    }
    await db.decks.add(deck);
    if (reconcile) await repairFrequencyCards(deck.id);
  });
  return deck;
}

async function refreshFrequencyDeck(
  language: string,
  deckId: string,
  dictionaryId?: string,
) {
  const deck = await db.decks.get(deckId);
  if (
    !deck ||
    deck.language !== language ||
    !deck.dictionaryId ||
    deck.limit === undefined
  )
    throw new Error(t("study_deck_not_found"));
  clearLookupCache();
  const { dictionary, words: listed } = await frequencyDeckWords(
    dictionaryId ?? deck.dictionaryId,
    deck.limit,
    language,
  );
  if (!listed.length) throw new Error(t("frequency_deck_no_matching_words"));
  await repairFrequencyCards(deckId);
  const [saved, cards] = await Promise.all([
    db.vocabulary.where("language").equals(language).toArray(),
    allReviewCards(language),
  ]);
  const byId = new Map(saved.map((word) => [word.id, word]));
  // A joined duplicate's card keeps the ID its own word had.
  const byCard = new Map(
    cards.map((card) => [card.id, byId.get(card.wordId ?? "")]),
  );
  const words = listed.map((word) => {
    const { id, reading } = byId.get(word.id) ?? byCard.get(word.id) ?? word;
    return { ...word, id, reading };
  });
  const members = new Set(
    cards
      .filter((card) => card.document.card.deckId === deckId)
      .map((card) => card.wordId),
  );
  const assigned = new Set(
    cards
      .filter((card) => card.document.card.deckId !== deckId)
      .flatMap((card) => (card.wordId ? [card.wordId] : [])),
  );
  const importedCards = cards.filter(
    (card) =>
      readingCardIdentity(card.document.note, card.lemma).importedGenders !==
      undefined,
  );
  const importedCardIds = new Set(importedCards.map((card) => card.id));
  const coveredByImport = importedFrequencyCoverage(importedCards);
  const selected = words.filter(
    (word) =>
      (!coveredByImport(word) ||
        frequencyGenders(word.language, word.meanings).length > 1) &&
      (members.has(word.id) ||
        (!assigned.has(word.id) &&
          (!byId.has(word.id) || byId.get(word.id)!.mined === false))),
  );
  const selectedIds = new Set(selected.map((word) => word.id));
  const revisions = await dictionaryRevisions();
  const snapshots = await Promise.all(
    selected.map((word) => snapshot(word, revisions)),
  );
  await db.transaction(
    "rw",
    [
      ...wordWriteTables(),
      db.decks,
      db.audio,
      db.srsMeta,
      db.rwkvCards,
      db.rwkvEntities,
      db.rwkvMeta,
    ],
    async () => {
      for (const word of snapshots) {
        if (byId.has(word.id))
          await replaceMeanings(
            word.id,
            word.meanings.filter(
              (meaning) => meaning.dictionaryId !== "personal",
            ),
          );
        else await db.vocabulary.put({ ...freshWord(word), mined: false });
        const savedWord = (await db.vocabulary.get(word.id))!;
        const existing = cards.find(
          (card) =>
            card.wordId === word.id && card.document.card.deckId === deckId,
        );
        if (existing) {
          const { card, note } = existing.document;
          if (isGeneratedFrequencyCard(card, note, savedWord))
            await updateFrequencyVariants(
              savedWord,
              card,
              (await db.notes.get(note.id))!,
            );
        } else {
          const card = await ensureReaderCard(savedWord);
          await db.cards.update(card.id, { deckId });
          await updateFrequencyVariants(
            savedWord,
            { ...card, deckId },
            (await db.notes.get(card.noteId))!,
          );
        }
      }
      await deleteCards(
        cards
          .filter(
            (card) =>
              card.document.card.deckId === deckId &&
              !importedCardIds.has(card.id) &&
              !card.known &&
              !card.card?.reps &&
              !coveredByImport(card) &&
              (!card.wordId || !selectedIds.has(card.wordId)),
          )
          .map((card) => card.id),
      );
      if (deck.dictionaryId !== dictionary.id)
        await db.decks.update(deckId, { dictionaryId: dictionary.id });
    },
  );
}
