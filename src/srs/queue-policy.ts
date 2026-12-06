import type { SchedulingPreferences } from "@/srs/preferences";
import { dayStart, scheduledDueAt, studyDay } from "@/srs/study-day";
import type { ReviewWord } from "@/vocabulary/model";
import {
  mergeQueues,
  orderNewAndReviews,
  queueGroup,
  queueRandom,
  type QueueProgress,
} from "@/srs/queue-order";

export function buildQueue<T extends Pick<ReviewWord, "id" | "card">>(
  words: T[],
  counts: { today: number; introduced: number; reviews: number },
  settings: SchedulingPreferences,
  now: number,
  orderedNew: T[],
  deckOrder: ReadonlyMap<string, number> = new Map(),
  withinDeckLimit?: (
    id: string,
    kind: "fresh" | "reviews",
    consume: boolean,
  ) => boolean,
  previous?: QueueProgress,
) {
  const available = Math.max(
    0,
    (settings.reviewLimit ?? Infinity) - counts.reviews,
  );
  const byDue = (a: T, b: T) =>
    a.card!.dueAt - b.card!.dueAt || a.id.localeCompare(b.id);
  const day = studyDay(now, settings.rolloverHour);
  const progress = previous?.day === day ? previous : undefined;
  const startOfDay = dayStart(day, settings.rolloverHour);
  const rollover = dayStart(day + 1, settings.rolloverHour);
  const byRandom = (a: T, b: T) =>
    queueRandom(a.id, day) - queueRandom(b.id, day) || a.id.localeCompare(b.id);
  const byDeck = (a: T, b: T) =>
    (deckOrder.get(a.id) ?? 0) - (deckOrder.get(b.id) ?? 0);
  const byDueDay = (a: T, b: T) =>
    studyDay(a.card!.dueAt, settings.rolloverHour) -
    studyDay(b.card!.dueAt, settings.rolloverHour);
  const reviewOrder = {
    due: byDue,
    due_random: (a: T, b: T) => byDueDay(a, b) || byRandom(a, b),
    due_deck: (a: T, b: T) => byDueDay(a, b) || byDeck(a, b) || byDue(a, b),
    deck_due: (a: T, b: T) => byDeck(a, b) || byDue(a, b),
    interval_asc: (a: T, b: T) =>
      a.card!.scheduledDays - b.card!.scheduledDays || byDue(a, b),
    interval_desc: (a: T, b: T) =>
      b.card!.scheduledDays - a.card!.scheduledDays || byDue(a, b),
    random: byRandom,
  };
  const learning: T[] = [];
  const interday: T[] = [];
  const reviews: T[] = [];
  const future: T[] = [];
  let nextScheduledDue = rollover;
  for (const word of words) {
    const card = word.card!;
    const group = queueGroup(card, startOfDay);
    const dueAt = scheduledDueAt(card, settings.rolloverHour);
    if (dueAt <= now) {
      if (group === "learning") learning.push(word);
      else if (group === "interday") interday.push(word);
      else if (group === "reviews") reviews.push(word);
    } else if (dueAt < rollover) {
      if (group === "learning") future.push(word);
      else if (group === "interday" || group === "reviews")
        nextScheduledDue = Math.min(nextScheduledDue, dueAt);
    }
  }
  function take(entries: T[], limit: number, kind: "fresh" | "reviews") {
    if (!withinDeckLimit) return entries.slice(0, limit);
    const selected: T[] = [];
    for (const word of entries) {
      if (selected.length === limit) break;
      if (withinDeckLimit(word.id, kind, true)) selected.push(word);
    }
    return selected;
  }
  const scheduled = take(
    mergeQueues(
      interday.sort(byDue),
      reviews.sort(reviewOrder[settings.reviewSortOrder]),
      settings.interdayReviewOrder,
      progress?.interdayReview === "reviews",
    ),
    available,
    "reviews",
  );
  learning.sort(byDue);
  const due = [...learning, ...scheduled];
  const fresh =
    available > 0
      ? take(
          orderedNew,
          Math.max(0, settings.newLimit - counts.introduced),
          "fresh",
        )
      : [];
  if (settings.newSortOrder === "random")
    fresh.sort(
      (a, b) =>
        queueRandom(a.id, day + 1) - queueRandom(b.id, day + 1) ||
        a.id.localeCompare(b.id),
    );
  future.sort(byDue);
  const hasReadyCards = due.length > 0 || fresh.length > 0;
  const learnAhead = settings.learnAheadMinutes * 60000;
  const ahead = hasReadyCards
    ? []
    : future.filter((word) => word.card!.dueAt <= now + learnAhead);
  const nextLearningDue = future[0]?.card!.dueAt ?? rollover;
  // Learn-ahead cannot affect the queue while other cards are ready.
  const waiting =
    !hasReadyCards && future.length && nextLearningDue > now + learnAhead
      ? nextLearningDue - learnAhead
      : nextLearningDue;
  const queued = [
    ...learning,
    ...orderNewAndReviews(fresh, scheduled, settings.newReviewOrder, progress),
    ...ahead,
  ];
  const steps = [...learning, ...scheduled, ...future];
  return {
    words: queued,
    learning: steps.filter((word) => word.card!.state === 1).length,
    relearning: steps.filter((word) => word.card!.state === 3).length,
    reviews: queued.filter((word) => word.card!.state === 2).length,
    ahead: ahead.length,
    due: due.length,
    fresh: fresh.length,
    waiting: future.length ? waiting : null,
    wakeAt: Math.min(waiting, nextScheduledDue),
    canStudyMore:
      words.some(
        (word) =>
          word.card!.state === 0 &&
          (withinDeckLimit?.(word.id, "fresh", false) ?? true),
      ) ||
      [...reviews, ...interday].some(
        (word) => withinDeckLimit?.(word.id, "reviews", false) ?? true,
      ),
  };
}
