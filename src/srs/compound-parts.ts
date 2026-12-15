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
function teachableParts(lemma: string, settings: Settings) {
  let found = partsCache.get(lemma);
  if (!found) {
    found = findTeachableParts(lemma, settings);
    partsCache.set(lemma, found);
    void found.catch(() => {
      if (partsCache.get(lemma) === found) partsCache.delete(lemma);
    });
    if (partsCache.size > 2000)
      partsCache.delete(partsCache.keys().next().value!);
  }
  return found;
}

/**
 * The part's card, adding it to the Mined deck when the word has none and
 * `create` is set. A word marked known needs no card and never holds a
 * compound back.
 */
async function partCard(part: LookupWord, buriedUntil?: number, create = true) {
  const [existing, word] = await Promise.all([
    getWordCards(part.id),
    db.vocabulary.get(part.id),
  ]);
  if (word?.known) return;
  if (existing.length)
    return (
      existing.find((card) => card.schedule && card.schedule.state !== 0) ??
      existing[0]!
    );
  if (!create) return null;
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

/** Whether a compound waits for its parts, and its parts ready to show now. */
async function compoundTeaching(
  compound: QueueEntry,
  settings: Settings,
  now: number,
  start: number,
  create: boolean,
): Promise<{ held: boolean; parts: QueueEntry[] }> {
  let held = false;
  const parts: QueueEntry[] = [];
  for (const part of await teachableParts(compound.lemma, settings)) {
    const card = await partCard(part, undefined, create);
    // Without `create`, a missing part stands in for the compound, which
    // keeps its place: the part it becomes takes one new-card slot as well.
    if (!card || (await introducedBefore(card, start))) continue;
    held = true;
    // A part mined today waits for the next study day like any mined card.
    if (
      card.schedule?.state === 0 &&
      (card.buriedUntil ?? 0) <= now &&
      !minedCardDeferredUntil(card.minedAt, settings, now)
    )
      parts.push(
        queueEntry(card, {
          wordId: part.id,
          lemma: part.lemma,
          reading: part.reading,
          known: false,
        }),
      );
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
 * With `create`, parts without a card are added to the Mined deck. Without
 * it nothing is written, for counts such as the deck list.
 */
export async function teachCompoundPartsFirst(
  orderedNew: QueueEntry[],
  wanted: number,
  settings: Settings,
  now: number,
  {
    currentCardId,
    create = true,
  }: { currentCardId?: string; create?: boolean } = {},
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
    const teaching =
      word.id === currentCardId
        ? undefined
        : await compoundTeaching(word, settings, now, start, create);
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
