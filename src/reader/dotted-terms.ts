import type { LookupWord } from "@/dictionaries/model";
import { meaningTags } from "@/dictionaries/model";
import { folded } from "@/languages/text";

/**
 * Whether the period after a word ends its sentence: nothing but closing
 * quotes or brackets follows it, a capitalized word does, or the dot
 * starts an ellipsis interrupting the speaker.
 */
export function periodEndsSentence(text: string, period: number) {
  return /^(?:\.\.|[”»“"’)]*(?:\s*$|\s+\p{Lu}))/u.test(text.slice(period + 1));
}

// A subtitle consisting only of an abbreviated sound ("Sch.") gives no
// evidence for an expansion. English titles can also point to unrelated
// entries in German dictionaries ("Mrs." → Monsieur, "Ms." → Manuskript).
export function uncertainAbbreviation(
  text: string,
  start: number,
  end: number,
  abbreviation: boolean,
) {
  const surface = text.slice(start, end);
  const tail = text.slice(end);
  if (/^Mr?s\.?$/u.test(surface) && /^\.?[ \t]+\p{Lu}/u.test(tail)) return true;
  if (!abbreviation) return false;
  if (!surface.endsWith(".")) return !/^[A-ZÄÖÜ]{2,}$/u.test(surface);
  return (
    /^\p{Lu}\p{Ll}+\.$/u.test(surface) &&
    /(?:^|\u2029)[ \t]*$/u.test(text.slice(0, start)) &&
    /^[ \t]*(?:$|\u2029)/u.test(tail)
  );
}

/**
 * Whether a word and the period after it read as one abbreviation. At a
 * sentence boundary an ordinary attested word wins over an incidental
 * abbreviation ("zu tun." is not short for "tunesisch", "die Musik." not
 * for "musikalisch").
 */
export function takesAbbreviationPeriod(
  term: string,
  sentenceFinal: boolean,
  plain: readonly LookupWord[] | undefined,
  dotted: readonly LookupWord[] | undefined,
  language: string,
) {
  if (
    sentenceFinal &&
    plain?.some(
      (word) =>
        word.lemma === term ||
        word.forms.some((form) => /plural|singular|participle/iu.test(form)),
    )
  )
    return false;
  return !!dotted?.some(
    (word) =>
      word.meanings.length &&
      (folded(word.lemma, language) === folded(`${term}.`, language) ||
        word.forms.some((form) => /^(?:abbreviation|abkürzung)$/iu.test(form))),
  );
}

/** Whether a dictionary has the term only as a code, a letter or an abbreviation. */
export function isAbbreviationOnly(word: LookupWord, term: string) {
  return folded(word.lemma, word.language) === folded(term, word.language)
    ? word.meanings
        .filter(({ tags }) => tags !== "ipa")
        .every((meaning) =>
          meaningTags(meaning).some((tag) =>
            /^(?:abbv|letter|symbol)$/u.test(tag),
          ),
        )
    : word.forms.length > 0 &&
        word.forms.some((form) => /^(?:abbreviation|abkürzung)$/iu.test(form));
}
