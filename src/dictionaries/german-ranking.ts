import {
  isProperNameMeaning,
  type Meaning,
  type LookupWord,
} from "@/dictionaries/model";
import { dictionaryTagValues } from "@/dictionaries/grammar-tags";
import type { Occurrence } from "@/languages/analysis";
import { folded, normalize } from "@/languages/text";

// A plural-only headword such as "Leute" ranks above its parsed singular.
function preferPluralHeadword(words: LookupWord[], surface: string) {
  const index = words.findIndex(
    (word) =>
      word.language === "de" &&
      normalize(word.lemma) === normalize(surface) &&
      dictionaryTagValues(word.meanings, "Number").includes("Plur") &&
      dictionaryTagValues(word.meanings, "UPOS").includes("NOUN"),
  );
  if (index > 0) words.unshift(...words.splice(index, 1));
  return words;
}

/**
 * Ranks the dictionary's own lemmas for a surface form first when the
 * parser's lemma is not among them: UDPipe guesses lemmas for forms it does
 * not know ("reingekommen" -> "reinnehmen"), while a dictionary that lists
 * the form names its real lemma ("reinkommen").
 */
function preferAttestedLemmas(
  words: LookupWord[],
  parserLemma: string | undefined,
  surfaceWords: LookupWord[],
) {
  if (!parserLemma || !surfaceWords.length || !words.length) return words;
  const language = words[0]!.language;
  const lemma = folded(parserLemma, language);
  if (surfaceWords.some((word) => folded(word.lemma, language) === lemma))
    return words;
  const attested = new Set(surfaceWords.map((word) => word.id));
  return [
    ...words.filter((word) => attested.has(word.id)),
    ...words.filter((word) => !attested.has(word.id)),
  ];
}

// Keep the scanner and the popup in agreement. German dictionaries can
// index "Spiele" only as a noun even in "Spiele ich morgen gegen dich?".
export function rankGermanWords(
  words: LookupWord[],
  surface: string,
  surfaceWords: LookupWord[],
  {
    parserLemma,
    verb,
    local,
  }: { parserLemma?: string; verb?: boolean; local?: Occurrence["local"] },
) {
  const localLemma = local?.senseGender ? undefined : local?.lemma;
  const isVerb = (word: LookupWord) =>
    dictionaryTagValues(word.meanings, "UPOS").includes("VERB");
  // Let the dictionary correct an invented verb, but don't override
  // a known verb if the capitalized spelling only yields nouns.
  const preferVerb =
    verb &&
    parserLemma &&
    /^\p{Lu}/u.test(surface) &&
    !surfaceWords.some((word) => word.lemma !== parserLemma && isVerb(word));
  if (localLemma || preferVerb) {
    const index = words.findIndex((word) =>
      localLemma
        ? word.lemma === localLemma
        : word.lemma === parserLemma && isVerb(word),
    );
    if (index > 0) words.unshift(...words.splice(index, 1));
    if (index >= 0) return words;
  }
  return preferPluralHeadword(
    preferAttestedLemmas(words, parserLemma, surfaceWords),
    surface,
  );
}

export function nounSenseGenders(meaning: Meaning) {
  if (
    isProperNameMeaning(meaning) ||
    !dictionaryTagValues([meaning], "UPOS").includes("NOUN")
  )
    return [];
  return dictionaryTagValues([meaning], "Gender");
}

// Reorder only noun senses within each source. Dictionary priorities,
// custom definitions, pronunciation entries and all alternatives survive.
export function preferGermanSense(meanings: Meaning[], gender: string) {
  const result = [...meanings];
  const groups = new Map<string, number[]>();
  const preferred = new Set<number>();
  for (const [i, meaning] of meanings.entries()) {
    if (
      meaning.dictionaryId === "personal" ||
      meaning.customDefinitions !== undefined
    )
      continue;
    const genders = nounSenseGenders(meaning);
    if (!genders.length) continue;
    const indices = groups.get(meaning.dictionaryId) ?? [];
    indices.push(i);
    groups.set(meaning.dictionaryId, indices);
    if (genders.includes(gender)) preferred.add(i);
  }
  for (const indices of groups.values()) {
    const ordered = [...indices].sort(
      (a, b) => Number(preferred.has(b)) - Number(preferred.has(a)),
    );
    indices.forEach((index, i) => {
      result[index] = meanings[ordered[i]!]!;
    });
  }
  return result;
}
