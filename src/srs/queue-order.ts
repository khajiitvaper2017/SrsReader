import type { Schedule } from "@/srs/model";
import type { SchedulingPreferences } from "@/srs/preferences";

export type QueueProgress = {
  day: number;
  newSeen: number;
  reviewsSeen: number;
  interdayReview?: "interday" | "reviews";
};

export function queueGroup(card: Schedule, startOfDay: number) {
  if (card.state === 0) return "fresh";
  if (card.state === 2) return "reviews";
  // An unanswered same-day step can outlive the day on which it was scheduled.
  return card.interday ||
    (card.lastReviewAt !== null && card.lastReviewAt < startOfDay)
    ? "interday"
    : "learning";
}

export function queueRandom(key: string, day: number) {
  let hash = 2166136261 ^ day;
  for (let index = 0; index < key.length; index++)
    hash = Math.imul(hash ^ key.charCodeAt(index), 16777619);
  return (hash >>> 0) / 2 ** 32;
}

export function mergeQueues<T>(
  cards: T[],
  reviews: T[],
  order: SchedulingPreferences["newReviewOrder"],
  startWithCards: boolean,
) {
  if (order === "before") return [...cards, ...reviews];
  if (order === "after") return [...reviews, ...cards];
  const first = startWithCards ? cards : reviews;
  const second = startWithCards ? reviews : cards;
  const pairs = Math.min(first.length, second.length);
  const mixed: T[] = [];
  for (let index = 0; index < pairs; index++)
    mixed.push(first[index]!, second[index]!);
  return [...mixed, ...first.slice(pairs), ...second.slice(pairs)];
}

export function orderNewAndReviews<T>(
  fresh: T[],
  reviews: T[],
  order: SchedulingPreferences["newReviewOrder"],
  progress?: QueueProgress,
) {
  if (order !== "mix") return mergeQueues(fresh, reviews, order, false);
  if (!fresh.length || !reviews.length) return [...reviews, ...fresh];

  const newSeen = progress?.newSeen ?? 0;
  const reviewsSeen = progress?.reviewsSeen ?? 0;
  const totalNew = newSeen + fresh.length;
  // Include the cards already shown so a queue refresh preserves the spacing.
  const reviewsInMix = Math.floor(((reviewsSeen + reviews.length) * 9) / 10);
  const mixed: T[] = [];
  let nextReview = 0;
  for (const [index, card] of fresh.entries()) {
    const reviewsBefore = Math.floor(
      (reviewsInMix * (newSeen + index + 1)) / totalNew,
    );
    while (reviewsSeen + nextReview < reviewsBefore)
      mixed.push(reviews[nextReview++]!);
    mixed.push(card);
  }
  return [...mixed, ...reviews.slice(nextReview)];
}
