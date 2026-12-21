import { orderNewWords } from "@/dictionaries/frequency";
import type { Settings } from "@/settings/model";
import { buildQueue } from "@/srs/queue-policy";
import { dailyCounts } from "@/srs/workload";
import { reviewCards } from "@/vocabulary/storage";
import { db } from "@/platform/database/db";
import { studyGroups } from "@/srs/deck-words";
import { deckQueueScope } from "@/srs/deck-queue";
import { deckIdsInTree } from "@/srs/deck-tree";
import { queueRandom, type QueueProgress } from "@/srs/queue-order";
import { studyDay } from "@/srs/study-day";
import { queueEntries, type QueueEntry } from "@/srs/queue-entries";
import type { SchedulingPreferences } from "@/srs/preferences";
import {
  addPartsForReviewedCompounds,
  teachCompoundPartsFirst,
} from "@/srs/compound-parts";

export async function reviewQueue(
  defaults: Settings,
  deckId?: string,
  limits?: Pick<SchedulingPreferences, "newLimit" | "reviewLimit">,
  currentCardId?: string,
  previous?: QueueProgress,
) {
  const language = defaults.studyLanguage;
  const now = Date.now();
  const decks = await db.decks.where("language").equals(language).toArray();
  const selectedDecks =
    deckId && deckId !== "mined" ? deckIdsInTree(decks, deckId) : undefined;
  const [saved, daily] = await Promise.all([
    queueEntries(language, selectedDecks),
    dailyCounts(defaults, now),
  ]);
  const groups = studyGroups(saved, decks);
  const {
    settings,
    counts,
    words,
    newWords,
    newSlots,
    withinDeckLimit,
    deferredMined,
  } = deckQueueScope(defaults, groups, daily, now, deckId, limits);
  const deckOrder = new Map(
    [
      groups.mined,
      ...[...groups.decks]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((deck) => deck.words),
    ].flatMap((entries, index) =>
      entries.map((word) => [word.id, index] as const),
    ),
  );
  const day = studyDay(now, settings.rolloverHour);
  const byCreated = (a: QueueEntry, b: QueueEntry) =>
    a.created - b.created || a.id.localeCompare(b.id);
  const byRandom = (a: QueueEntry, b: QueueEntry) =>
    queueRandom(a.id, day) - queueRandom(b.id, day) || byCreated(a, b);
  const byDeck = (a: QueueEntry, b: QueueEntry) =>
    deckOrder.get(a.id)! - deckOrder.get(b.id)!;
  const gatherOrder = {
    deck: (a: QueueEntry, b: QueueEntry) => byDeck(a, b) || byCreated(a, b),
    deck_random: (a: QueueEntry, b: QueueEntry) =>
      byDeck(a, b) || byRandom(a, b),
    oldest: byCreated,
    newest: (a: QueueEntry, b: QueueEntry) => byCreated(b, a),
    random: byRandom,
  };
  let orderedNew =
    settings.newGatherOrder === "frequency"
      ? await orderNewWords(newWords, settings)
      : newWords.sort(gatherOrder[settings.newGatherOrder]);
  if (language === "de" && newWords.length)
    orderedNew = await teachCompoundPartsFirst(
      orderedNew,
      newSlots,
      settings,
      now,
      { currentCardId },
    );
  const queue = buildQueue(
    words,
    counts,
    settings,
    now,
    orderedNew,
    deckOrder,
    withinDeckLimit,
    previous,
  );
  if (language === "de") addPartsForReviewedCompounds(settings);
  // The page passes only the card it shows and has not answered. Keep it while
  // it is still active, even when the rebuilt queue would start elsewhere.
  const current =
    currentCardId &&
    (queue.words.find((word) => word.id === currentCardId) ??
      words.find((word) => word.id === currentCardId));
  const upcoming = current
    ? [current, ...queue.words.filter((word) => word !== current).slice(0, 2)]
    : queue.words.slice(0, 3);
  const details = await reviewCards(
    (await db.cards.bulkGet(upcoming.map((word) => word.id))).filter(
      (card) => !!card,
    ),
  );
  const forecast = [1, 2, 3].map((days) => ({ days, count: 0 }));
  for (const { card } of words) {
    if (!card || card.state === 0) continue;
    const bucket =
      forecast[studyDay(card.dueAt, settings.rolloverHour) - day - 1];
    if (bucket) bucket.count++;
  }
  return {
    ...queue,
    deferredMined,
    remaining: queue.fresh + queue.reviews + queue.learning + queue.relearning,
    words: details.map(({ document: _document, ...word }) => word),
    document: details[0]?.document,
    today: counts.today,
    total: selectedDecks
      ? await db.cards.where("language").equals(language).count()
      : saved.length,
    limits: {
      newLimit: Math.max(settings.newLimit, counts.introduced),
      reviewLimit:
        settings.reviewLimit === null
          ? null
          : Math.max(settings.reviewLimit, counts.reviews),
    },
    forecast,
  };
}
