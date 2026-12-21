import { folded, normalize } from "@/languages/text";

export function isCompleteExample(sentence: string) {
  return (
    !/^[\s\p{P}\p{S}]*\p{Ll}/u.test(sentence) &&
    /(?:\p{Sentence_Terminal}|…)[\s\p{Pe}\p{Quotation_Mark}]*$/u.test(sentence)
  );
}

export function exampleFormRank(
  sentence: string,
  start: number,
  end: number,
  lemma: string,
  language: string,
  verifiedInflection = false,
) {
  const surface = sentence.slice(start, end);
  if (
    start < 0 ||
    end > sentence.length ||
    !surface ||
    /[\p{L}\p{M}\p{N}_]$/u.test(sentence.slice(0, start)) ||
    /^[\p{L}\p{M}\p{N}_]/u.test(sentence.slice(end)) ||
    (language === "de" && /^\p{Lu}/u.test(lemma) && !/^\p{Lu}/u.test(surface))
  )
    return;
  if (normalize(surface) === normalize(lemma)) return 0;
  if (folded(surface, language) === folded(lemma, language))
    return language === "de" ? 1 : 0;
  if (verifiedInflection) return 2;
}

type PreparedRow = [number, string, string, number, number];

export function preparedRows(
  index: Record<string, Record<string, PreparedRow[]>>,
  lemma: string,
  parts: string[],
) {
  if (!Object.hasOwn(index, lemma)) return [];
  return Object.entries(index[lemma]!).flatMap(([pos, rows]) =>
    !parts.length || parts.includes(pos) ? rows : [],
  );
}
