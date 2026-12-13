import {
  isProperNameMeaning,
  meaningTags,
  type Meaning,
  type LookupWord,
} from "@/dictionaries/model";
import { dictionaryTagValues, obsoleteOnly } from "@/dictionaries/grammar-tags";
import type { Occurrence } from "@/languages/analysis";
import { folded, germanCapitals, normalize } from "@/languages/text";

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
    partsOfSpeech,
    local,
  }: {
    parserLemma?: string;
    partsOfSpeech?: string[];
    local?: Occurrence["local"];
  },
) {
  if (words.length < 2) return words;
  const localLemma = local?.senseGender ? undefined : local?.lemma;
  // Exact-case dictionary hits can be unrelated nouns or abbreviations
  // ("Die", "In"). Keep a verified parser lemma when only it fits the POS.
  let preferred = localLemma;
  if (!preferred && germanCapitals.test(surface) && partsOfSpeech?.length) {
    const noun = partsOfSpeech.some((pos) => pos === "NOUN" || pos === "PROPN");
    const fits = words.filter((word) =>
      dictionaryTagValues(word.meanings, "UPOS").some(
        (pos) => partsOfSpeech.includes(pos) || (noun && pos === "NOUN"),
      ),
    );
    const direct = fits.find(
      (word) => folded(word.lemma, "de") === folded(surface, "de"),
    );
    const singular =
      noun &&
      direct?.meanings.some(
        (m) =>
          meaningTags(m).includes("pl") && !meaningTags(m).includes("pl-only"),
      ) &&
      fits.find((word) => word.forms.some((form) => /\bplural\b/iu.test(form)));
    preferred = (singular || direct || fits[0])?.lemma;
  }
  if (!preferred && parserLemma && partsOfSpeech && /^\p{Lu}/u.test(surface)) {
    const pos = partsOfSpeech.find((tag) =>
      ["VERB", "ADP", "DET", "PRON", "CCONJ", "SCONJ"].includes(tag),
    );
    if (pos) {
      const fits = (word: LookupWord) =>
        dictionaryTagValues(word.meanings, "UPOS").includes(pos);
      if (
        !surfaceWords.some(
          (word) => word.lemma !== parserLemma && fits(word),
        ) &&
        words.some(
          (word) =>
            word.lemma === parserLemma && fits(word) && !obsoleteOnly(word),
        )
      )
        preferred = parserLemma;
    }
    // "Jahre" links to Jahr as a plural, but "Leute" is plural-only.
    if (
      partsOfSpeech.includes("NOUN") &&
      parserLemma !== surface &&
      surfaceWords.some(
        (word) =>
          word.lemma === parserLemma &&
          word.forms.some((form) => /\bplural\b/iu.test(form)) &&
          dictionaryTagValues(word.meanings, "UPOS").includes("NOUN"),
      ) &&
      !surfaceWords.some(
        (word) =>
          word.lemma === surface &&
          word.meanings.some((meaning) =>
            meaningTags(meaning).includes("pl-only"),
          ),
      )
    )
      preferred = parserLemma;
  }
  // Parsers keep a present participle as its own lemma ("reichend"); when
  // no dictionary lists it, it is a form of its verb (reichen).
  if (
    !preferred &&
    parserLemma?.endsWith("end") &&
    !words.some((word) => word.lemma === parserLemma) &&
    words.some(
      (word) =>
        word.lemma === parserLemma.slice(0, -1) &&
        dictionaryTagValues(word.meanings, "UPOS").includes("VERB"),
    )
  )
    preferred = parserLemma.slice(0, -1);
  if (preferred) {
    const index = words.findIndex((word) => word.lemma === preferred);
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
