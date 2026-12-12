import Dexie from "dexie";
import { browser } from "wxt/browser";
import { cacheAudio } from "@/audio/cache";
import { notify } from "@/background/events";
import { getWordCards } from "@/cards/storage";
import type { Card } from "@/cards/model";
import { germanCompoundEtymology } from "@/dictionaries/etymology";
import { wordFrequencyRanks } from "@/dictionaries/frequency";
import type { LookupWord } from "@/dictionaries/model";
import { lookup } from "@/dictionaries/resolve";
import { srsWrite } from "@/platform/locks";
import { db } from "@/platform/database/db";
import type { Settings } from "@/settings/model";
import { queueEntries, type QueueEntry } from "@/srs/queue-entries";
import { dayStart, studyDay } from "@/srs/study-day";
import { snapshot } from "@/vocabulary/snapshot";
import { mine } from "@/vocabulary/storage";

/** A part this many times rarer than its compound is not taught first. */
const rarerLimit = 3;
const partsCache = new Map<string, Promise<LookupWord[]>>();

async function findTeachableParts(lemma: string, settings: Settings) {
  settings = { ...settings, studyLanguage: "de" };
  const word = (await lookup(lemma, settings)).words.find(
    (word) => word.lemma === lemma && word.meanings.length,
  );
  const named = word && germanCompoundEtymology(word.meanings, lemma);
  if (!word || !named) return [];
  const parts: LookupWord[] = [];
  for (const { term, affix } of named) {
    // Prefixes and suffixes are not taught as words.
    if (affix) continue;
    const words = (await lookup(term, settings)).words.filter(
      (word) => word.meanings.length,
    );
    const part =
      words.find((word) => word.lemma === term) ??
      words.find(
        (word) =>
          word.lemma.toLocaleLowerCase("de") === term.toLocaleLowerCase("de"),
      );
    if (part && part.id !== word.id && !parts.some(({ id }) => id === part.id))
      parts.push(part);
  }
  if (!parts.length) return [];
  const ranks = await wordFrequencyRanks([word, ...parts], settings);
  const own = ranks.get(word.id) ?? Infinity;
  return parts.filter((part) => {
    if (own === Infinity) return true;
    const rank = ranks.get(part.id) ?? Infinity;
    return rank <= Math.max(own, 1) * rarerLimit;
  });
}

/**
 * Whole words a German word is built from according to its etymology, worth
 * learning before it: not prefixes or suffixes, and not parts much rarer
 * than the word itself.
 */
export function teachableParts(lemma: string, settings: Settings) {
  let found = partsCache.get(lemma);
  if (!found) {
    found = findTeachableParts(lemma, settings);
    partsCache.set(lemma, found);
    void found.catch(() => partsCache.delete(lemma));
    if (partsCache.size > 2000)
      partsCache.delete(partsCache.keys().next().value!);
  }
  return found;
}

/**
 * The part's card, adding it to the Mined deck when the word has none.
 * A word marked known needs no card and never holds a compound back.
 */
async function partCard(part: LookupWord, buriedUntil?: number) {
  const existing = await getWordCards(part.id);
  if (existing.length)
    return (
      existing.find((card) => card.schedule && card.schedule.state !== 0) ??
      existing[0]!
    );
  if ((await db.vocabulary.get(part.id))?.known) return;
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
  return card;
}

/** Whether a card was first answered before the study day that starts here. */
async function introducedBefore(card: Card, start: number) {
  const schedule = card.schedule;
  // Known and suspended words never hold a compound back.
  if (!schedule || card.suspended) return true;
  if (schedule.state === 0) return false;
  if (schedule.lastReviewAt !== null && schedule.lastReviewAt < start)
    return true;
  return !!(await db.reviews
    .where("[cardId+time]")
    .between([card.id, Dexie.minKey], [card.id, start], true, false)
    .filter((review) => review.active)
    .first());
}

/**
 * Before a German compound is introduced, teaches the words it is made of,
 * like siblings: the compound is left out of the queue until each part was
 * first answered on an earlier study day, and the parts take its place, so
 * every queue load today keeps them first. Parts without a card are added
 * to the Mined deck. Only the cards the page can show before its next queue
 * load are checked.
 */
export async function teachCompoundPartsFirst(
  queue: { words: QueueEntry[]; fresh: number },
  settings: Settings,
  now: number,
  currentCardId?: string,
) {
  const start = dayStart(
    studyDay(now, settings.rolloverHour),
    settings.rolloverHour,
  );
  const checked = new Set<string>();
  for (let round = 0; round < 8; round++) {
    const compound = queue.words
      .slice(0, 3)
      .find(
        (word) =>
          word.card?.state === 0 &&
          word.id !== currentCardId &&
          !checked.has(word.id),
      );
    if (!compound) return;
    checked.add(compound.id);
    const parts = await teachableParts(compound.lemma, settings);
    const waiting: Card[] = [];
    for (const part of parts) {
      const card = await partCard(part);
      if (card && !(await introducedBefore(card, start))) waiting.push(card);
    }
    if (!waiting.length) continue;
    const ready = waiting.filter(
      (card) => card.schedule?.state === 0 && (card.buriedUntil ?? 0) <= now,
    );
    const isReady = (word: QueueEntry) =>
      ready.some((card) => card.id === word.id);
    const queued = queue.words.filter(isReady);
    // Parts can sit in another deck than the one being studied.
    const added =
      ready.length > queued.length
        ? (await queueEntries("de")).filter(
            (entry) =>
              isReady(entry) && !queued.some(({ id }) => id === entry.id),
          )
        : [];
    // The parts take the compound's place, including ones queued later.
    const words = queue.words.filter((word) => !isReady(word));
    words.splice(words.indexOf(compound), 1, ...queued, ...added);
    queue.words = words;
    queue.fresh += added.length - 1;
  }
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
