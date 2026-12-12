import type { Phrase } from "@/dictionaries/model";
import {
  collapseWhitespace,
  folded,
  germanInitialAbbreviations,
  normalize,
} from "@/languages/text";

type IndexedPhrase = {
  text: string;
  literal: string;
  order: number;
  pattern?: RegExp;
};
export type PhraseIndex = {
  count: number;
  prefixes: Map<string, IndexedPhrase[]>;
};

// First word and the initial of the next one. Punctuation-only joins such
// as hyphens use the empty prefix and still compete in dictionary order.
function prefix(text: string) {
  return /^\S+\s+\S/u.exec(text)?.[0].replace(/\s+/u, " ") || "";
}

export function indexPhrases(rows: Phrase[]): PhraseIndex {
  const prefixes = new Map<string, IndexedPhrase[]>();
  for (const [order, { text }] of rows.entries()) {
    const key = prefix(text);
    const list = prefixes.get(key) ?? [];
    list.push({ text, literal: text.trimEnd().replace(/\s+/gu, " "), order });
    prefixes.set(key, list);
  }
  return { count: rows.length, prefixes };
}

function candidates({ prefixes }: PhraseIndex, key: string) {
  const general = prefixes.get("");
  const specific = key && prefixes.get(key);
  if (!specific) return general ?? [];
  if (!general) return specific;
  return [...general, ...specific].sort((a, b) => a.order - b.order);
}

function phrasePattern(text: string) {
  const escaped = text
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\s+/g, "\\s+");
  return new RegExp("^" + escaped + "(?=$|[^\\p{L}\\p{M}\\p{N}])", "u");
}

function originalLength(
  written: string,
  length: number,
  language: string,
  graphemes: Intl.Segmenter,
) {
  let end = 0;
  for (const { segment } of graphemes.segment(written)) {
    length -= folded(segment, language).length;
    if (length < 0) break;
    end += segment.length;
  }
  return end;
}

export function phraseMatcher(
  text: string,
  language: string,
  graphemes: Intl.Segmenter,
) {
  // Share the folded block only when its offsets still address the original
  // text. Final sigma is contextual and can change when folding a suffix.
  const normalized = normalize(text);
  const lower = normalized.toLocaleLowerCase(language);
  const aligned =
    lower.length === text.length && normalized === text && !text.includes("Σ");
  const compact =
    aligned && /[^\S ]| {2}/u.test(lower)
      ? collapseWhitespace(lower)
      : undefined;
  return (start: number, indexes: PhraseIndex[]) => {
    const remaining = aligned
      ? lower.slice(start)
      : folded(text.slice(start), language);
    const key = prefix(remaining);
    const literal = compact
      ? compact.text.slice(compact.offset(start))
      : aligned
        ? remaining
        : remaining.replace(/\s+/gu, " ");
    const matches = new Map<string, number>();
    for (const index of indexes) {
      for (const candidate of candidates(index, key)) {
        if (!literal.startsWith(candidate.literal)) continue;
        const phrase = candidate.text;
        if (
          matches.has(phrase) ||
          (language === "de" &&
            germanInitialAbbreviations(phrase).next().value?.[0] === phrase)
        )
          continue;
        candidate.pattern ??= phrasePattern(phrase);
        const match = candidate.pattern.exec(remaining)?.[0];
        if (!match || match.includes("\u2029")) continue;
        const length = aligned
          ? match.length
          : originalLength(
              text.slice(start),
              match.length,
              language,
              graphemes,
            );
        matches.set(phrase, start + length);
      }
    }
    return matches;
  };
}
