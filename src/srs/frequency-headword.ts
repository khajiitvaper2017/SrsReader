import { folded, normalize } from "@/languages/text";
import { isPhoneticReading } from "@/dictionaries/pronunciation";

export const isFrequencyWord = (term: string) => /\p{L}/u.test(term);

export function importedFrequencyCoverage(
  words: readonly { lemma: string; reading: string; language: string }[],
) {
  const plain = new Set<string>();
  const phonetic = new Set<string>();
  const key = (word: { lemma: string; language: string }) =>
    JSON.stringify([word.language, normalize(word.lemma)]);
  for (const word of words) {
    if (!word.reading.trim()) plain.add(key(word));
    else if (isPhoneticReading(word.reading.trim())) phonetic.add(key(word));
  }
  return (word: { lemma: string; reading: string; language: string }) =>
    !word.reading.trim()
      ? phonetic.has(key(word))
      : isPhoneticReading(word.reading.trim()) && plain.has(key(word));
}

export function frequencyHeadwordRank(
  term: string,
  lemma: string,
  language: string,
) {
  if (!isFrequencyWord(lemma)) return;
  if (normalize(lemma) === normalize(term)) return 0;
  if (folded(lemma, language) !== folded(term, language)) return;
  // Some frequency lists fold nouns. The articles also have unrelated cased headwords.
  if (
    language === "de" &&
    /^(?:der|die|das|den|dem|des|ein|eine|einen|einem|einer|eines)$/u.test(term)
  )
    return;
  return 1;
}
