import type { Schedule } from "@/srs/model";
import type { SchedulingPreferences } from "@/srs/preferences";

export type QueueProgress = {
  newReview?: "fresh" | "reviews";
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
