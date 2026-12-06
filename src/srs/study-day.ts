import type { SchedulingPreferences } from "@/srs/preferences";

export const DAY = 86400000;

export function studyDay(time: number, rolloverHour: number) {
  const date = new Date(time);
  if (date.getHours() < rolloverHour) date.setDate(date.getDate() - 1);
  return Math.floor(
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY,
  );
}

export function dayStart(day: number, rolloverHour: number) {
  const date = new Date(day * DAY);
  return new Date(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate(),
    rolloverHour,
  ).getTime();
}

export function scheduledDueAt(
  card: {
    dueAt: number;
    state: number;
    lastReviewAt?: number | null;
    interday?: boolean;
  },
  rolloverHour: number,
) {
  if (card.state !== 2 && !card.interday) return card.dueAt;
  const day = studyDay(card.dueAt, rolloverHour);
  // A short step after an answer today still has to wait for its own timer.
  return card.lastReviewAt != null &&
    studyDay(card.lastReviewAt, rolloverHour) >= day
    ? card.dueAt
    : dayStart(day, rolloverHour);
}

export function minedCardDeferredUntil(
  minedAt: number | undefined,
  settings: Pick<SchedulingPreferences, "delayMinedCards" | "rolloverHour">,
  now = Date.now(),
) {
  if (!settings.delayMinedCards || minedAt === undefined) return;
  const { rolloverHour } = settings;
  const available = dayStart(studyDay(minedAt, rolloverHour) + 1, rolloverHour);
  if (available > now) return available;
}
