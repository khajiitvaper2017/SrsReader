import {
  cardsForEncounter,
  type ReadingCardIdentity,
} from "@/cards/encounter-key";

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
  schedule: { state: number; dueAt: number; scheduledDays: number } | null;
};

export function stateOf(
  word: { known: boolean; linkedCards?: readonly LearningCard[] } | undefined,
  matureIntervalDays: number,
  encounterKey?: string,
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
  const active = cards.filter((card) => !card.suspended);
  if (!active.length) return "suspended";
  if (
    includeDue &&
    active.some(
      (card) =>
        card.schedule &&
        card.schedule.state !== 0 &&
        card.schedule.dueAt <= Date.now(),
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
): ReadingWordState {
  const state = stateOf(word, matureIntervalDays, encounterKey);
  const learningState =
    state === "due"
      ? stateOf(word, matureIntervalDays, encounterKey, false)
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
): ReadingWordState {
  return encounterKey === undefined || update.state === "known"
    ? { state: update.state, unlearned: update.unlearned }
    : (update.encounterStates[encounterKey] ??
        readingWordState(
          { known: false, linkedCards: update.nonEncounterCards },
          matureIntervalDays,
          encounterKey,
        ));
}
