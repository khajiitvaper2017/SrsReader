import type { LookupWord } from "@/dictionaries/model";
import { folded } from "@/languages/text";

/**
 * Whether the period after a word ends its sentence: nothing but closing
 * quotes or brackets follows it, or a capitalized word does.
 */
export function periodEndsSentence(text: string, period: number) {
  return /^(?:$|[”»“"’)]*(?:\s*$|\s+\p{Lu}))/u.test(text.slice(period + 1));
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
        word.forms.some((form) => /plural|singular|participle/u.test(form)),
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
