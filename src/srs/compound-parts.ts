import Dexie from "dexie";
import { browser } from "wxt/browser";
import { cacheAudio } from "@/audio/cache";
import { notify } from "@/background/events";
import { getWordCards } from "@/cards/storage";
import { displayedWords } from "@/dictionaries/display";
import { germanCompoundEtymology } from "@/dictionaries/etymology";
import { wordFrequencyRanks } from "@/dictionaries/frequency";
import type { LookupWord } from "@/dictionaries/model";
import { lookupMany } from "@/dictionaries/lookup";
import { listDictionaries } from "@/dictionaries/storage";
import { normalize } from "@/languages/text";
import type { Vocabulary } from "@/vocabulary/model";
import { srsWrite } from "@/platform/locks";
import { db } from "@/platform/database/db";
import type { Settings } from "@/settings/model";
import { queueEntry, type QueueEntry } from "@/srs/queue-entries";
import { dayStart, minedCardDeferredUntil, studyDay } from "@/srs/study-day";
import { snapshot } from "@/vocabulary/snapshot";
import { mine } from "@/vocabulary/storage";

/** A part this many times rarer than its compound is not taught first. */
const rarerLimit = 3;
const partsCache = new Map<string, Promise<LookupWord[]>>();

// Dictionary imports and preference changes can alter both the etymology
// and which parts pass the frequency cutoff.
Dexie.on("storagemutated", (changes) => {
  if (
    Object.keys(changes).some(
      (key) =>
        key.startsWith(`idb://${db.name}/dictionaries/`) ||
        key.startsWith(`idb://${db.name}/settings/`),
    )
  )
    partsCache.clear();
});

// Resolve just the headwords and their etymologies for a window of new cards.
async function findTeachableParts(lemmas: string[], settings: Settings) {
  const dictionaries = await listDictionaries(settings);
  const vocabulary = new Map<string, Vocabulary>();
  async function headwords(terms: string[]) {
    const matches = await lookupMany(terms, "de", true, true, undefined, {
      vocabulary,
    });
    return (term: string) =>
      displayedWords(
        matches.get(normalize(term))?.words ?? [],
        settings,
        dictionaries,
        [term],
        vocabulary,
      ).filter((word) => word.meanings.length);
  }

  const words = await headwords(lemmas);
  const compounds = lemmas.flatMap((lemma) => {
    const word = words(lemma).find((word) => word.lemma === lemma);
    const names =
      word &&
      germanCompoundEtymology(word.meanings, lemma)
        ?.filter((part) => !part.affix)
        .map((part) => part.term);
    return word && names?.length ? [{ word, names }] : [];
  });
  if (!compounds.length) return new Map<string, LookupWord[]>();
  const candidates = await headwords(compounds.flatMap(({ names }) => names));
  const resolved = compounds.map(({ word, names }) => {
    const parts = new Map<string, LookupWord>();
    for (const term of names) {
      const matches = candidates(term);
      const part =
        matches.find((word) => word.lemma === term) ??
        matches.find(
          (word) =>
            word.lemma.toLocaleLowerCase("de") === term.toLocaleLowerCase("de"),
        );
      if (part && part.id !== word.id) parts.set(part.id, part);
    }
    return { word, parts: [...parts.values()] };
  });
  const ranks = await wordFrequencyRanks(
    resolved.flatMap(({ word, parts }) => [word, ...parts]),
    settings,
  );
  return new Map(
    resolved.map(({ word, parts }) => {
      const limit = Math.max(ranks.get(word.id) ?? Infinity, 1) * rarerLimit;
      return [
        word.lemma,
        parts.filter((part) => (ranks.get(part.id) ?? Infinity) <= limit),
      ];
    }),
  );
}

function teachableParts(
  lemma: string,
  settings: Settings,
  batch?: () => string[],
) {
  const cached = partsCache.get(lemma);
  if (cached) return cached;
  const lemmas = new Set(batch?.()).add(lemma);
  const missing = [...lemmas].filter((term) => !partsCache.has(term));
  const pending = findTeachableParts(missing, settings);
  for (const lemma of missing) {
    const found = pending.then((parts) => parts.get(lemma) ?? []);
    partsCache.set(lemma, found);
    void found.catch(() => {
      if (partsCache.get(lemma) === found) partsCache.delete(lemma);
    });
    if (partsCache.size > 2000)
      partsCache.delete(partsCache.keys().next().value!);
  }
  return partsCache.get(lemma)!;
}

type Preview = Map<QueueEntry["wordId"], QueueEntry[]>;

// The deck list already has every card. Only a live review can add missing parts.
async function partCard(
  part: LookupWord,
  buriedUntil?: number,
  preview?: Preview,
) {
  // Multiple cards need the same note ordering as getWordCards.
  const entries = preview?.get(part.id);
  if (preview && !entries) return;
  if (entries?.length === 1) return entries[0];
  const [existing, word] = await Promise.all([
    getWordCards(part.id),
    db.vocabulary.get(part.id),
  ]);
  if (word?.known) return;
  const fields = {
    wordId: part.id,
    lemma: part.lemma,
    reading: part.reading,
    known: false,
  };
  if (existing.length)
    return queueEntry(
      existing.find((card) => card.schedule && card.schedule.state !== 0) ??
        existing[0]!,
      fields,
    );
  if (preview) return;
  const card = await srsWrite(async () => {
    const saved = await mine(await snapshot(part), undefined, "review");
    const card = await db.cards.get(saved.linkedCards[0]?.id ?? "");
    if (card && buriedUntil) {
      await db.cards.update(card.id, { buriedUntil });
      card.buriedUntil = buriedUntil;
    }
    return card;
  });
  cacheAudio(part);
  await notify(part.id);
  return card && queueEntry(card, fields);
}

/** Whether a card was first answered before the study day that starts here. */
async function introducedBefore(entry: QueueEntry, start: number) {
  const schedule = entry.card;
  // Known and suspended words never hold a compound back.
  if (entry.known || !schedule || entry.suspended) return true;
  if (schedule.state === 0) return false;
  if (schedule.lastReviewAt !== null && schedule.lastReviewAt < start)
    return true;
  return !!(await db.reviews
    .where("[cardId+time]")
    .between([entry.id, Dexie.minKey], [entry.id, start], true, false)
    .filter((review) => review.active)
    .first());
}

/** Whether a compound waits for its parts, and its parts ready to show now. */
async function compoundTeaching(
  candidates: LookupWord[],
  settings: Settings,
  now: number,
  start: number,
  preview?: Preview,
): Promise<{ held: boolean; parts: QueueEntry[] }> {
  let held = false;
  const parts: QueueEntry[] = [];
  for (const part of candidates) {
    const entry = await partCard(part, undefined, preview);
    // In a preview, a missing part stands in for the compound, which
    // keeps its place: the part it becomes takes one new-card slot as well.
    if (!entry || (await introducedBefore(entry, start))) continue;
    held = true;
    // A part mined today waits for the next study day like any mined card.
    if (
      entry.card?.state === 0 &&
      (entry.buriedUntil ?? 0) <= now &&
      !minedCardDeferredUntil(entry.minedAt, settings, now)
    )
      parts.push(entry);
  }
  return { held, parts };
}

/**
 * Before a German compound is introduced, teaches the words it is made of,
 * like siblings: the compound is left out of the new cards until each part
 * was first answered on an earlier study day, and the parts take its place.
 * Runs on the ordered new cards before the queue takes them, so other new
 * cards fill the slots of compounds that wait and the queue's counts, limits
 * and learn-ahead see only cards it can show. Walks the new cards in order
 * until `wanted` are kept; later ones are returned unchecked.
 *
 * Pass the language's entries for a read-only preview of deck counts.
 */
export async function teachCompoundPartsFirst(
  orderedNew: QueueEntry[],
  wanted: number,
  settings: Settings,
  now: number,
  {
    currentCardId,
    preview,
  }: { currentCardId?: string; preview?: Preview } = {},
) {
  const start = dayStart(
    studyDay(now, settings.rolloverHour),
    settings.rolloverHour,
  );
  const kept: QueueEntry[] = [];
  const placed = new Set<string>();
  let index = 0;
  for (; index < orderedNew.length && kept.length < wanted; index++) {
    const word = orderedNew[index]!;
    if (placed.has(word.id)) continue;
    let teaching;
    if (word.id !== currentCardId) {
      const candidates = await teachableParts(word.lemma, settings, () =>
        orderedNew
          .slice(index, index + Math.min(64, wanted - kept.length))
          .map((entry) => entry.lemma),
      );
      if (candidates.length)
        teaching = await compoundTeaching(
          candidates,
          settings,
          now,
          start,
          preview,
        );
    }
    if (!teaching?.held) {
      kept.push(word);
      placed.add(word.id);
      continue;
    }
    for (const part of teaching.parts)
      if (!placed.has(part.id)) {
        kept.push(part);
        placed.add(part.id);
      }
  }
  return [
    ...kept,
    ...orderedNew.slice(index).filter((word) => !placed.has(word.id)),
  ];
}

const cursorKey = "compound-parts-cursor:de";
let sweeping: Promise<void> | undefined;

async function sweepReviewedCompounds(settings: Settings) {
  const stored = (await browser.storage.local.get(cursorKey))[cursorKey];
  let cursor = typeof stored === "number" ? stored : -1;
  const reviews = await db.reviews
    .where("sequence")
    .above(cursor)
    .limit(400)
    .toArray();
  const now = Date.now();
  const tomorrow = dayStart(
    studyDay(now, settings.rolloverHour) + 1,
    settings.rolloverHour,
  );
  const seen = new Set<string>();
  const start = cursor;
  for (const review of reviews) {
    if (seen.size >= 40) break;
    cursor = review.sequence;
    if (review.language !== "de" || seen.has(review.cardId)) continue;
    seen.add(review.cardId);
    const card = await db.cards.get(review.cardId);
    const note = card && (await db.notes.get(card.noteId));
    const word = note?.wordId && (await db.vocabulary.get(note.wordId));
    if (!card?.schedule || card.schedule.state === 0 || !word) continue;
    try {
      // A new part waits a day so it is not shown with its compound.
      for (const part of await teachableParts(word.lemma, settings))
        await partCard(part, tomorrow);
    } catch (error) {
      // One word that cannot be looked up must not stop the rest.
      console.warn(error);
    }
  }
  if (cursor !== start)
    await browser.storage.local.set({ [cursorKey]: cursor });
}

/**
 * Adds missing part cards for German compounds that are already being
 * reviewed, a few at a time after each queue load, following the review log.
 */
export function addPartsForReviewedCompounds(settings: Settings) {
  sweeping ??= sweepReviewedCompounds(settings)
    .catch(console.warn)
    .finally(() => {
      sweeping = undefined;
    });
}
