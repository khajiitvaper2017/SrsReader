import {
  cardsForEncounter,
  compatibleFormKey,
  compatibleVerbKey,
  type ReadingCardIdentity,
} from "@/cards/encounter-key";
import { scheduledDueAt } from "@/srs/study-day";

export const wordStates = [
  "unknown",
  "new",
  "learning",
  "review",
  "due",
  "known",
  "suspended",
] as const;

export type WordState = (typeof wordStates)[number];

export const wordStateLabels = {
  unknown: "new",
  new: "saved",
  learning: "young",
  review: "mature",
  due: "due",
  known: "mastered",
  suspended: "suspended",
  ignored: "ignored",
  unparsed: "unparsed",
};

export type LearningCard = ReadingCardIdentity & {
  suspended: boolean;
  schedule:
    (Parameters<typeof scheduledDueAt>[0] & { scheduledDays: number }) | null;
};

export function stateOf(
  word: { known: boolean; linkedCards?: readonly LearningCard[] } | undefined,
  matureIntervalDays: number,
  encounterKey?: string,
  rolloverHour = 4,
  includeDue = true,
): WordState {
  if (!word) return "unknown";
  if (word.known) return "known";
  const linked = word.linkedCards ?? [];
  const matches =
    encounterKey === undefined
      ? linked
      : cardsForEncounter(linked, encounterKey);
  const cards = matches.length
    ? matches
    : linked.filter(
        (card) =>
          card.encounterKey === undefined &&
          card.importedGenders === undefined &&
          !card.frequencyGender,
      );
  if (!cards.length) return encounterKey === undefined ? "new" : "unknown";
  let active = cards.filter((card) => !card.suspended);
  if (!active.length) return "suspended";
  // The other verb's unstudied card must not reset a learned spelling.
  const studied = active.filter((card) => card.schedule?.state);
  if (studied.length)
    active = active.filter((card) => !card.verbClass || studied.includes(card));
  if (
    includeDue &&
    active.some(
      (card) =>
        card.schedule &&
        card.schedule.state !== 0 &&
        scheduledDueAt(card.schedule, rolloverHour) <= Date.now(),
    )
  )
    return "due";
  if (active.some((card) => !card.schedule || card.schedule.state === 0))
    return "new";
  return active.some(
    (card) =>
      card.schedule!.state !== 2 ||
      card.schedule!.scheduledDays < matureIntervalDays,
  )
    ? "learning"
    : "review";
}

export type ReadingWordState = {
  state: WordState;
  unlearned: boolean;
};

export function readingWordState(
  word: Parameters<typeof stateOf>[0],
  matureIntervalDays: number,
  encounterKey?: string,
  rolloverHour = 4,
): ReadingWordState {
  const state = stateOf(word, matureIntervalDays, encounterKey, rolloverHour);
  const learningState =
    state === "due"
      ? stateOf(word, matureIntervalDays, encounterKey, rolloverHour, false)
      : state;
  return {
    state,
    unlearned:
      learningState === "unknown" ||
      learningState === "new" ||
      learningState === "learning",
  };
}

export type WordStateUpdate = ReadingWordState & {
  encounterStates: Record<string, ReadingWordState>;
  nonEncounterCards?: LearningCard[];
};

export function stateForEncounter(
  update: WordStateUpdate,
  encounterKey?: string,
  matureIntervalDays = 0,
  rolloverHour = 4,
): ReadingWordState {
  if (encounterKey === undefined || update.state === "known")
    return { state: update.state, unlearned: update.unlearned };
  const { encounterStates } = update;
  const keys = Object.keys(encounterStates);
  const saved =
    encounterStates[encounterKey] ??
    encounterStates[compatibleVerbKey(keys, encounterKey) ?? ""];
  if (saved) return saved;
  const other = readingWordState(
    { known: false, linkedCards: update.nonEncounterCards },
    matureIntervalDays,
    encounterKey,
    rolloverHour,
  );
  return other.state === "unknown"
    ? (encounterStates[compatibleFormKey(keys, encounterKey) ?? ""] ?? other)
    : other;
}
