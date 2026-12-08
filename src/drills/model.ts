import { z } from "zod";

export const drillKinds = [
  "article",
  "plural",
  "irregular",
  "paradigm",
] as const;
export type DrillKind = (typeof drillKinds)[number];

export const drillPools = ["mature", "reviewed"] as const;
export type DrillPool = (typeof drillPools)[number];

/** Grammar features of the asked form, as Universal Dependencies values. */
export type DrillCell = Record<string, string>;

export type DrillItem = {
  /** Stable per card and asked form, so misses can be found again. */
  id: string;
  cardId: string;
  lemma: string;
  kind: DrillKind;
  /** Undefined for article items. */
  cell?: DrillCell;
  answers: string[];
  /** Closed answer sets, such as articles, are chosen instead of typed. */
  choices?: string[];
  missed: boolean;
};

export const drillMissSchema = z.object({
  id: z.string(),
  cardId: z.string(),
  language: z.string(),
  misses: z.number().int().positive(),
  missedAt: z.number().finite(),
});
export type DrillMiss = z.infer<typeof drillMissSchema>;

/** Compares a typed answer with an expected form, ignoring case and spacing. */
export function matchesDrillAnswer(answer: string, expected: string) {
  const clean = (text: string) =>
    text.normalize("NFC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("de");
  return clean(answer) === clean(expected);
}
